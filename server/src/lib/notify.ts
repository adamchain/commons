// Server-side notification emitter. All in-app notification creation flows
// through `emit` so the pref gate, dedup, and persistence stay in one place.
//
// A notification is gated by two things:
//   1. The user's NotificationPrefs toggle for that kind.
//   2. A dedupKey — same key blocks re-emit so a 10-min scheduler doesn't
//      re-send the same "your plan is tomorrow" every tick.
//
// After a fresh in-app row lands, we also fan out an APNs push (best-effort,
// never blocks/fails the in-app write) so the notification reaches the lock
// screen, not just the in-app feed.
//
// Lock-screen pushes also follow two limits:
//   • Quiet hours, 10pm to 8am America/New_York. The in-app row still lands.
//   • Two plan and activity pushes per person per day. Chat and network
//     requests stay outside that count so a conversation can still ping.

import { sendPushToUser } from "./apns.js";
import { store, type NotificationRecord } from "../store.js";
import { findUserById, updateUser } from "../userRepo.js";
import { calendarDayInPlanZone, weekdayHourInPlanZone } from "./planTime.js";
import { DEFAULT_NOTIFICATION_PREFS, type NotificationPrefs } from "../types/shared.js";

type NotificationKind = NotificationRecord["kind"];

const PREF_KEY: Record<NotificationKind, keyof NotificationPrefs> = {
  someoneJoinedYourPlan: "someoneJoinedYourPlan",
  planTomorrow: "planTomorrow",
  planInTwoHours: "planInTwoHours",
  newGroupChatMessage: "newGroupChatMessage",
  postPlanNetworkNudge: "postPlanNetworkNudge",
  planCancellation: "planCancellation",
  weeklyFridayDigest: "weeklyFridayDigest",
  lookingForRecovery: "lookingForRecovery",
  planTimeProposed: "planCancellation",
  planTimeChanged: "planCancellation",
  planInvite: "planInvite",
  planUpForGrabs: "planCancellation",
  networkRequest: "networkRequests",
  networkAccepted: "networkRequests",
  communityJoinRequest: "communityActivity",
  communityPostPending: "communityActivity",
  communityRequestApproved: "communityActivity",
  communityRequestDeclined: "communityActivity",
  communityPlanPosted: "communityActivity",
  communityBulletinPosted: "communityActivity",
  planDayOf: "planDayOf",
  interestedNudge: "interestedNudge",
  planFullInterested: "interestedNudge",
  didThisHappen: "didThisHappen",
  planSpotReopen: "someoneJoinedYourPlan",
  welcome: "someoneJoinedYourPlan",
  communityReview: "communityActivity",
  helpReply: "someoneJoinedYourPlan",
  appUpdate: "planTomorrow",
  planStillOn: "planStillOn",
  planHandoff: "planStillOn",
  interestMatch: "weeklyFridayDigest",
};

const QUIET_EXEMPT = new Set<NotificationKind>(["appUpdate", "communityReview"]);
const DAILY_CAP_EXEMPT = new Set<NotificationKind>([
  "newGroupChatMessage",
  "networkRequest",
  "networkAccepted",
  "appUpdate",
  "communityReview",
]);
const DAILY_PUSH_LIMIT = 2;

export function resolveNotificationPrefs(raw: Partial<NotificationPrefs> | undefined): NotificationPrefs {
  const prefs: NotificationPrefs = {
    ...DEFAULT_NOTIFICATION_PREFS,
    ...(raw ?? {}),
  };
  // Older accounts only stored the grouped toggles. Keep those offs in force
  // until the person turns the new switch back on.
  if (raw?.planDayOf === undefined && raw?.planTomorrow === false) prefs.planDayOf = false;
  if (raw?.interestedNudge === undefined && raw?.planTomorrow === false) prefs.interestedNudge = false;
  if (raw?.planInvite === undefined && raw?.someoneJoinedYourPlan === false) prefs.planInvite = false;
  if (raw?.didThisHappen === undefined && raw?.postPlanNetworkNudge === false) prefs.didThisHappen = false;
  if (raw?.planStillOn === undefined && raw?.lookingForRecovery === false) prefs.planStillOn = false;
  if (raw?.communityActivity === undefined && raw?.someoneJoinedYourPlan === false) prefs.communityActivity = false;
  return prefs;
}

function inQuietHours(now = new Date()): boolean {
  const hour = weekdayHourInPlanZone(now.toISOString())?.hour;
  if (hour === undefined) return false;
  return hour >= 22 || hour < 8;
}

export async function emit(input: {
  userId: string;
  kind: NotificationKind;
  body: string;
  dedupKey: string;
  planId?: string;
  planIds?: string[];
  conversationId?: string;
  profileUserId?: string;
  communityId?: string;
  groupNames?: string[];
  /** In-app only. Used for the update notice, which fires while the app is open. */
  skipPush?: boolean;
}): Promise<NotificationRecord | null> {
  const user = await findUserById(input.userId);
  if (!user) return null;
  const prefs = resolveNotificationPrefs(user.notificationPrefs);
  // Version notices and admin review alerts are not member preference rows.
  const alwaysDeliver = input.kind === "communityReview" || input.kind === "appUpdate";
  if (!alwaysDeliver && prefs[PREF_KEY[input.kind]] === false) return null;
  // Muted chats stay quiet — the conversation itself still works, it just
  // doesn't ping. Only applies to notifications tied to a specific thread.
  if (input.conversationId && (user.mutedConversationIds ?? []).includes(input.conversationId)) {
    return null;
  }
  const row = store.insertNotificationIfNew({
    userId: input.userId,
    kind: input.kind,
    body: input.body,
    dedupKey: input.dedupKey,
    planId: input.planId,
    planIds: input.planIds,
    conversationId: input.conversationId,
    profileUserId: input.profileUserId,
    communityId: input.communityId,
    ...(input.groupNames?.length ? { groupNames: input.groupNames } : {}),
  });
  if (row && !input.skipPush && prefs.pushEnabled !== false) {
    const quiet = !QUIET_EXEMPT.has(input.kind) && inQuietHours();
    let capped = false;
    if (!quiet && !DAILY_CAP_EXEMPT.has(input.kind)) {
      const day = calendarDayInPlanZone();
      const count = user.pushDay === day ? user.pushCount ?? 0 : 0;
      if (count >= DAILY_PUSH_LIMIT) {
        capped = true;
      } else {
        await updateUser(user.id, { pushDay: day, pushCount: count + 1 });
      }
    }
    if (!quiet && !capped) {
      const data: Record<string, string> = { kind: input.kind };
      if (input.planId) data.planId = input.planId;
      if (input.conversationId) data.conversationId = input.conversationId;
      if (input.communityId) data.communityId = input.communityId;
      if (input.profileUserId) data.profileUserId = input.profileUserId;
      // Fire-and-forget — a push failure should never fail the in-app write.
      void sendPushToUser(input.userId, {
        title: "Commons",
        body: input.body,
        data,
        category: input.kind === "didThisHappen" ? "DID_HAPPEN" : undefined,
      }).catch((err) => {
        console.error("[notify] push send failed", err instanceof Error ? err.message : err);
      });
    }
  }
  return row;
}
