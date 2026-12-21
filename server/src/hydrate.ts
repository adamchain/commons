// Pull every collection out of Mongo into the in-memory snapshot so the sync
// `store` reads see prod data after a cold start. Called once after Mongo
// connects in index.ts. If Mongo isn't connected, this is a no-op and the
// snapshot keeps whatever it loaded from data.json (local dev).

import { isMongoConnected } from "./lib/db.js";
import {
  CardImageModel,
  CommunityMemberModel,
  CommunityModel,
  CommunityPostLikeModel,
  CommunityPostModel,
  ConversationModel,
  DeclineModel,
  DropoutModel,
  FeedbackModel,
  ForumMembershipModel,
  ForumPostLikeModel,
  ForumPostModel,
  ForumReplyModel,
  InterestForumModel,
  LogModel,
  MessageModel,
  NeighborhoodModel,
  ParticipationModel,
  PlanModel,
  HelpTicketModel,
  PlanSuggestionModel,
  ReportModel,
} from "./models/index.js";
import { DeviceModel } from "./models/Device.js";
import { InviteCodeModel } from "./models/InviteCode.js";
import { NotificationModel } from "./models/Notification.js";
import { RelationshipModel } from "./models/Relationship.js";
import { UserModel } from "./models/User.js";
import { store } from "./store.js";

/** Cap huge chat history so cold starts don't load the whole messages collection into RAM. */
const HYDRATE_MESSAGE_LIMIT = Math.min(
  50_000,
  Math.max(5_000, Number(process.env.HYDRATE_MESSAGE_LIMIT ?? 20_000) || 20_000),
);
const HYDRATE_MAX_MS = 120_000;

export async function hydrateSnapshotFromMongo(): Promise<void> {
  if (!isMongoConnected()) {
    console.log("[hydrate] Mongo not connected — skipping (snapshot stays as-is from data.json).");
    return;
  }
  try {
    const started = Date.now();
    const [
      users,
      neighborhoods,
      plans,
      participations,
      conversations,
      messages,
      planSuggestions,
      feedback,
      declines,
      dropouts,
      logs,
      notifications,
      relationships,
      inviteCodes,
      cardImages,
      communities,
      communityMembers,
      communityPosts,
      communityPostLikes,
      devices,
      interestForums,
      forumMemberships,
      forumPosts,
      forumReplies,
      forumPostLikes,
      reports,
      helpTickets,
    ] = await Promise.all([
      UserModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
      NeighborhoodModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
      PlanModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
      ParticipationModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
      ConversationModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
      MessageModel.find({})
        .sort({ createdAt: -1 })
        .limit(HYDRATE_MESSAGE_LIMIT)
        .maxTimeMS(HYDRATE_MAX_MS)
        .lean(),
      PlanSuggestionModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
      FeedbackModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
      DeclineModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
      DropoutModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
      LogModel.find({}).sort({ createdAt: -1 }).limit(500).maxTimeMS(HYDRATE_MAX_MS).lean(),
      NotificationModel.find({}).sort({ createdAt: -1 }).limit(2000).maxTimeMS(HYDRATE_MAX_MS).lean(),
      RelationshipModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
      InviteCodeModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
      CardImageModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
      CommunityModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
      CommunityMemberModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
      CommunityPostModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
      CommunityPostLikeModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
      DeviceModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
      InterestForumModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
      ForumMembershipModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
      ForumPostModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
      ForumReplyModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
      ForumPostLikeModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
      ReportModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
      HelpTicketModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
    ]);

    // `reset` replaces the snapshot wholesale. We bypass mirror here — Mongo
    // already has the data; mirroring again would be a no-op writeback storm.
    store.resetLocalOnly({
      users,
      neighborhoods,
      plans,
      participations,
      conversations,
      messages,
      planSuggestions,
      feedback,
      declines,
      dropouts,
      smsCodes: [],
      logs,
      notifications,
      relationships,
      inviteCodes,
      cardImages,
      communities,
      communityMembers,
      communityPosts,
      communityPostLikes,
      devices,
      interestForums,
      forumMemberships,
      forumPosts,
      forumReplies,
      forumPostLikes,
      reports,
      helpTickets,
    });

    // Ensure one forum row per InterestTag even if Mongo was empty / partial.
    store.ensureForumsForInterests();

    // Unify legacy 8-option community categories with InterestTag *before*
    // any other community writes (promote/update upserts must pass the new enum).
    const categoryMigrated = store.migrateCommunityCategories();
    const happenedRestored = await restoreHappenedOutcomes();

    const msgNote =
      messages.length >= HYDRATE_MESSAGE_LIMIT
        ? ` (capped at ${HYDRATE_MESSAGE_LIMIT} most recent)`
        : "";
    console.log(
      `[hydrate] loaded from Mongo in ${Date.now() - started}ms: ${users.length} users, ${neighborhoods.length} hoods, ${plans.length} plans, ${participations.length} rsvps, ${conversations.length} convos, ${messages.length} msgs${msgNote}, ${interestForums.length} forums, ${forumPosts.length} forumPosts` +
        (categoryMigrated ? `, migrated ${categoryMigrated} community categories` : "") +
        (happenedRestored ? `, restored ${happenedRestored} plan outcomes` : ""),
    );
  } catch (err) {
    console.error("[hydrate] failed to load from Mongo — running with stale snapshot", err);
  }
}

/**
 * Host "yes / no / rescheduled" answers were written to the plan log, but the
 * plan document dropped the field until it was on the schema. Copy the latest
 * answer back onto the plan so the admin count keeps every plan, not just the
 * one answered since the last restart.
 */
async function restoreHappenedOutcomes(): Promise<number> {
  const rows = await LogModel.find({ event: "plan_happened_outcome" })
    .select({ payload: 1, createdAt: 1, _id: 0 })
    .sort({ createdAt: -1 })
    .limit(5_000)
    .maxTimeMS(HYDRATE_MAX_MS)
    .lean();
  const latest = new Map<string, { outcome: "yes" | "no" | "rescheduled"; at: string }>();
  for (const row of rows) {
    const payload = row.payload as { planId?: unknown; outcome?: unknown } | null;
    const planId = typeof payload?.planId === "string" ? payload.planId : "";
    const outcome = payload?.outcome;
    if (!planId || (outcome !== "yes" && outcome !== "no" && outcome !== "rescheduled")) continue;
    const prev = latest.get(planId);
    if (!prev || row.createdAt >= prev.at) latest.set(planId, { outcome, at: row.createdAt });
  }
  let restored = 0;
  for (const [planId, row] of latest) {
    const plan = store.findPlanById(planId);
    if (!plan || plan.happenedOutcome) continue;
    store.updatePlan(planId, { happenedOutcome: row.outcome, happenedAt: row.at });
    restored += 1;
  }
  return restored;
}
