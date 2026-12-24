import { emit } from "./notify.js";
import { store, type PlanRecord, type UserRecord } from "../store.js";

/** Community plan posts ping members, not only the organizer. Capped so a large club doesn't blast everyone. */
const COMMUNITY_MEMBER_CAP = 40;
/** Interest-matched alerts on a normal post. Reach only — nobody is joined for them. */
const INTEREST_CAP = 30;
/** A member's first plan is shown to more people nearby. Still no auto-join. */
const FIRST_POST_CAP = 80;

function hostName(user: UserRecord): string {
  return user.firstName?.trim() || "Someone";
}

function isSeed(user: UserRecord): boolean {
  return user.accountSource === "seed";
}

function sharesTag(user: UserRecord, plan: PlanRecord): boolean {
  if (plan.tags.length === 0 || user.interests.length === 0) return false;
  const tags = new Set(plan.tags);
  return user.interests.some((tag) => tags.has(tag));
}

function nearPlan(user: UserRecord, plan: PlanRecord): boolean {
  const hoods =
    user.neighborhoodIds && user.neighborhoodIds.length > 0
      ? user.neighborhoodIds
      : user.neighborhoodId
        ? [user.neighborhoodId]
        : [];
  for (const hood of hoods) {
    if (hood === plan.neighborhoodId) return true;
    if (store.neighborhoodScope(hood).includes(plan.neighborhoodId)) return true;
  }
  return false;
}

function eligible(user: UserRecord, plan: PlanRecord, hostId: string): boolean {
  if (user.id === hostId) return false;
  if ((plan.coHostIds ?? []).includes(user.id)) return false;
  if (!user.onboardingComplete) return false;
  if (isSeed(user)) return false;
  if (store.isBlockedEitherWay(hostId, user.id)) return false;
  if (store.isUserEjected(user.id)) return false;
  return true;
}

/**
 * After a plan is posted: tell the community (capped), then people whose
 * interests match. A first plan reaches further. Nobody is added to the plan.
 */
export async function notifyNewPlan(plan: PlanRecord, host: UserRecord): Promise<void> {
  const name = hostName(host);
  const notified = new Set<string>([host.id, ...(plan.coHostIds ?? [])]);

  if (plan.communityId) {
    const community = store.findCommunityById(plan.communityId);
    if (community) {
      const members = store
        .listActiveCommunityMembers(community.id)
        .filter((m) => m.userId !== host.id)
        .sort((a, b) => a.joinedAt.localeCompare(b.joinedAt))
        .slice(0, COMMUNITY_MEMBER_CAP);
      await Promise.all(
        members.map((member) => {
          notified.add(member.userId);
          return emit({
            userId: member.userId,
            kind: "communityPlanPosted",
            body: `${name} posted "${plan.title}" in ${community.name}`,
            planId: plan.id,
            communityId: community.id,
            dedupKey: `communityPlanPosted:${plan.id}:${member.userId}`,
          });
        }),
      );
    }
  }

  if (plan.communityVisibility === "community_only") return;
  if (plan.visibility === "network" && (plan.audienceUserIds?.length ?? 0) > 0) {
    // A hand-picked guest list already got the invite path. Don't widen it.
    return;
  }

  const prior = store
    .listPlans()
    .some((other) => other.id !== plan.id && other.creatorId === host.id && !other.cancelledAt);
  const firstPost = !prior;
  const cap = firstPost ? FIRST_POST_CAP : INTEREST_CAP;
  const networkOnly = plan.visibility === "network";
  const network = new Set(host.networkIds ?? []);

  const matches = store
    .listUsers()
    .filter((user) => {
      if (notified.has(user.id) || !eligible(user, plan, host.id)) return false;
      if (networkOnly && !network.has(user.id)) return false;
      const tagged = sharesTag(user, plan);
      const close = nearPlan(user, plan);
      if (firstPost) return tagged || close;
      return tagged && (close || network.has(user.id));
    })
    .slice(0, cap);

  const hood = plan.neighborhoodId ? store.findNeighborhoodById(plan.neighborhoodId)?.name : null;
  const dayLabel = (() => {
    if (plan.isFlexibleDate || !plan.date || plan.date.startsWith("2099-12-31")) return null;
    try {
      const d = new Date(plan.date + "T12:00:00");
      return d.toLocaleDateString("en-US", { weekday: "long" });
    } catch { return null; }
  })();

  function interestBody(userId: string): string {
    if (firstPost) return `${name} just posted their first plan — "${plan.title}"`;
    let n = 0;
    for (let i = 0; i < (plan.id + userId).length; i++) {
      n = (n + ((plan.id + userId).charCodeAt(i))) % 3;
    }
    const title = plan.title;
    const day = dayLabel ?? "soon";
    const where = hood ?? "your neighborhood";
    if (n === 0) return `Saw this and thought of you / ${title}, ${day}${hood ? ` in ${where}` : ""}. Want in?`;
    if (n === 1) return `This one's very you / ${title}, ${day}. Tap to see who's going.`;
    return `Your kind of plan / ${title}, ${day} in ${where}.`;
  }

  await Promise.all(
    matches.map((user) =>
      emit({
        userId: user.id,
        kind: "interestMatch",
        body: interestBody(user.id),
        planId: plan.id,
        dedupKey: `interestMatch:${plan.id}:${user.id}`,
      }),
    ),
  );
}
