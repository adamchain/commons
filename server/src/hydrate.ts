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
const HYDRATE_MAX_MS = 45_000;
const HYDRATE_QUERY_MS = 60_000;
const IMAGE_BATCH = 25;

function withTimeout<T>(label: string, ms: number, promise: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${ms}ms`));
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

async function timedFind<T>(label: string, run: () => Promise<T[]>): Promise<T[]> {
  const started = Date.now();
  console.log(`[hydrate] ${label}…`);
  try {
    const rows = await withTimeout(label, HYDRATE_QUERY_MS, run());
    console.log(`[hydrate] ${label} ${rows.length} in ${Date.now() - started}ms`);
    return rows;
  } catch (err) {
    console.error(`[hydrate] ${label} failed in ${Date.now() - started}ms`, err);
    throw err;
  }
}

export async function hydrateSnapshotFromMongo(): Promise<boolean> {
  if (!isMongoConnected()) {
    console.log("[hydrate] Mongo not connected — skipping (snapshot stays as-is from data.json).");
    return true;
  }
  try {
    const started = Date.now();
    // Photo / flyer data URLs are ~200MB together. Loading them with every
    // other collection stalls the Mongo socket until boot never finishes.
    // Pull slim records one collection at a time so 27 parallel finds cannot
    // starve messages/communities, then attach images in a later pass.
    const users = await timedFind("users", () =>
      UserModel.find({})
        .select("-avatarPhotoDataUrl -profilePhotos")
        .maxTimeMS(HYDRATE_MAX_MS)
        .lean(),
    );
    const neighborhoods = await timedFind("neighborhoods", () =>
      NeighborhoodModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
    );
    const plans = await timedFind("plans", () =>
      PlanModel.find({})
        .select("-flyerDataUrl -flyerAttachmentDataUrl")
        .maxTimeMS(HYDRATE_MAX_MS)
        .lean(),
    );
    const participations = await timedFind("participations", () =>
      ParticipationModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
    );
    const conversations = await timedFind("conversations", () =>
      ConversationModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
    );
    const messages = await timedFind("messages", () =>
      MessageModel.find({})
        .sort({ createdAt: -1 })
        .limit(HYDRATE_MESSAGE_LIMIT)
        .maxTimeMS(HYDRATE_MAX_MS)
        .lean(),
    );
    const planSuggestions = await timedFind("planSuggestions", () =>
      PlanSuggestionModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
    );
    const feedback = await timedFind("feedback", () =>
      FeedbackModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
    );
    const declines = await timedFind("declines", () =>
      DeclineModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
    );
    const dropouts = await timedFind("dropouts", () =>
      DropoutModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
    );
    const logs = await timedFind("logs", () =>
      LogModel.find({}).sort({ createdAt: -1 }).limit(500).maxTimeMS(HYDRATE_MAX_MS).lean(),
    );
    const notifications = await timedFind("notifications", () =>
      NotificationModel.find({}).sort({ createdAt: -1 }).limit(2000).maxTimeMS(HYDRATE_MAX_MS).lean(),
    );
    const relationships = await timedFind("relationships", () =>
      RelationshipModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
    );
    const inviteCodes = await timedFind("inviteCodes", () =>
      InviteCodeModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
    );
    const cardImages = await timedFind("cardImages", () =>
      CardImageModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
    );
    const communities = await timedFind("communities", () =>
      CommunityModel.find({}).select("-coverImage").maxTimeMS(HYDRATE_MAX_MS).lean(),
    );
    const communityMembers = await timedFind("communityMembers", () =>
      CommunityMemberModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
    );
    const communityPosts = await timedFind("communityPosts", () =>
      CommunityPostModel.find({}).select("-image").maxTimeMS(HYDRATE_MAX_MS).lean(),
    );
    const communityPostLikes = await timedFind("communityPostLikes", () =>
      CommunityPostLikeModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
    );
    const devices = await timedFind("devices", () =>
      DeviceModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
    );
    const interestForums = await timedFind("interestForums", () =>
      InterestForumModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
    );
    const forumMemberships = await timedFind("forumMemberships", () =>
      ForumMembershipModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
    );
    const forumPosts = await timedFind("forumPosts", () =>
      ForumPostModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
    );
    const forumReplies = await timedFind("forumReplies", () =>
      ForumReplyModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
    );
    const forumPostLikes = await timedFind("forumPostLikes", () =>
      ForumPostLikeModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
    );
    const reports = await timedFind("reports", () =>
      ReportModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
    );
    const helpTickets = await timedFind("helpTickets", () =>
      HelpTicketModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(),
    );

    if (
      process.env.NODE_ENV === "production" &&
      (users.length === 0 || neighborhoods.length === 0 || plans.length === 0 || communities.length === 0)
    ) {
      throw new Error(
        `[hydrate] refusing empty core snapshot: ${users.length} users, ${neighborhoods.length} hoods, ${plans.length} plans, ${communities.length} communities`,
      );
    }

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

    const msgNote =
      messages.length >= HYDRATE_MESSAGE_LIMIT
        ? ` (capped at ${HYDRATE_MESSAGE_LIMIT} most recent)`
        : "";
    console.log(
      `[hydrate] loaded from Mongo in ${Date.now() - started}ms: ${users.length} users, ${neighborhoods.length} hoods, ${plans.length} plans, ${participations.length} rsvps, ${conversations.length} convos, ${messages.length} msgs${msgNote}, ${interestForums.length} forums, ${forumPosts.length} forumPosts`,
    );
    return true;
  } catch (err) {
    console.error("[hydrate] failed to load from Mongo — snapshot left unchanged", err);
    return false;
  }
}

async function loadBatches<T extends { id: string }>(
  label: string,
  ids: string[],
  fetchBatch: (batch: string[]) => Promise<T[]>,
  apply: (rows: T[]) => void,
): Promise<number> {
  let loaded = 0;
  for (let i = 0; i < ids.length; i += IMAGE_BATCH) {
    const batch = ids.slice(i, i + IMAGE_BATCH);
    const started = Date.now();
    try {
      const rows = await withTimeout(
        `${label} ${i + 1}-${i + batch.length}`,
        HYDRATE_QUERY_MS,
        fetchBatch(batch),
      );
      apply(rows);
      loaded += rows.length;
    } catch (err) {
      console.error(`[hydrate] ${label} batch ${i + 1}-${i + batch.length} failed in ${Date.now() - started}ms`, err);
    }
  }
  console.log(`[hydrate] ${label} attached ${loaded}/${ids.length}`);
  return loaded;
}

/** Second pass: attach photo / flyer bytes after the slim snapshot is in memory. */
export async function hydrateImagesFromMongo(): Promise<void> {
  if (!isMongoConnected()) return;
  const started = Date.now();
  console.log("[hydrate] loading images…");

  const userIds = store.listUsers().map((u) => u.id);
  await loadBatches(
    "user images",
    userIds,
    (batch) =>
      UserModel.find({ id: { $in: batch } })
        .select("id avatarPhotoDataUrl profilePhotos")
        .maxTimeMS(HYDRATE_MAX_MS)
        .lean(),
    (rows) => store.attachHydratedUserImages(rows),
  );

  const planIds = store.listPlans().map((p) => p.id);
  await loadBatches(
    "plan images",
    planIds,
    (batch) =>
      PlanModel.find({ id: { $in: batch } })
        .select("id flyerDataUrl flyerAttachmentDataUrl")
        .maxTimeMS(HYDRATE_MAX_MS)
        .lean(),
    (rows) => store.attachHydratedPlanImages(rows),
  );

  const communityIds = store.listCommunities().map((c) => c.id);
  await loadBatches(
    "community covers",
    communityIds,
    (batch) =>
      CommunityModel.find({ id: { $in: batch } })
        .select("id coverImage")
        .maxTimeMS(HYDRATE_MAX_MS)
        .lean(),
    (rows) => store.attachHydratedCommunityCovers(rows),
  );

  const postIds = store.listCommunityPostsForHydrate().map((p) => p.id);
  await loadBatches(
    "community post images",
    postIds,
    (batch) =>
      CommunityPostModel.find({ id: { $in: batch } })
        .select("id image")
        .maxTimeMS(HYDRATE_MAX_MS)
        .lean(),
    (rows) => store.attachHydratedCommunityPostImages(rows),
  );

  console.log(`[hydrate] images loaded in ${Date.now() - started}ms`);
}

/**
 * Host "yes / no / rescheduled" answers were written to the plan log, but the
 * plan document dropped the field until it was on the schema. Copy the latest
 * answer back onto the plan so the admin count keeps every plan, not just the
 * one answered since the last restart.
 */
export async function restoreHappenedOutcomes(): Promise<number> {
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
