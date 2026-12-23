// Pull every collection out of Mongo into the in-memory snapshot so the sync
// `store` reads see prod data after a cold start. Called once after Mongo
// connects in index.ts. If Mongo isn't connected, this is a no-op and the
// snapshot keeps whatever it loaded from data.json (local dev).
import { isMongoConnected } from "./lib/db.js";
import { CardImageModel, CommunityMemberModel, CommunityModel, CommunityPostLikeModel, CommunityPostModel, ConversationModel, DeclineModel, DropoutModel, FeedbackModel, ForumMembershipModel, ForumPostLikeModel, ForumPostModel, ForumReplyModel, InterestForumModel, LogModel, MessageModel, NeighborhoodModel, ParticipationModel, PlanModel, HelpTicketModel, PlanSuggestionModel, ReportModel, } from "./models/index.js";
import { DeviceModel } from "./models/Device.js";
import { InviteCodeModel } from "./models/InviteCode.js";
import { NotificationModel } from "./models/Notification.js";
import { RelationshipModel } from "./models/Relationship.js";
import { UserModel } from "./models/User.js";
import { store } from "./store.js";
/** Cap huge chat history so cold starts don't load the whole messages collection into RAM. */
const HYDRATE_MESSAGE_LIMIT = Math.min(50_000, Math.max(5_000, Number(process.env.HYDRATE_MESSAGE_LIMIT ?? 20_000) || 20_000));
const HYDRATE_MAX_MS = 45_000;
const HYDRATE_QUERY_MS = 300_000; // 5 min — allow MongoDB to recover from load spikes
const IMAGE_BATCH = 200;
function withTimeout(label, ms, promise) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            reject(new Error(`${label} timed out after ${ms}ms`));
        }, ms);
        promise.then((value) => {
            clearTimeout(timer);
            resolve(value);
        }, (err) => {
            clearTimeout(timer);
            reject(err);
        });
    });
}
// critical=true → rethrow so the outer catch returns false and triggers a retry.
// critical=false → log and return [] so a slow secondary collection never blocks boot.
async function timedFind(label, run, critical = false) {
    const started = Date.now();
    console.log(`[hydrate] ${label}…`);
    try {
        const rows = await withTimeout(label, HYDRATE_QUERY_MS, run());
        console.log(`[hydrate] ${label} ${rows.length} in ${Date.now() - started}ms`);
        return rows;
    }
    catch (err) {
        console.error(`[hydrate] ${label} failed in ${Date.now() - started}ms`, err);
        if (critical)
            throw err;
        return [];
    }
}
export async function hydrateSnapshotFromMongo() {
    if (!isMongoConnected()) {
        console.log("[hydrate] Mongo not connected — skipping (snapshot stays as-is from data.json).");
        return true;
    }
    try {
        const started = Date.now();
        // Run all slim-record queries in parallel. critical=true collections rethrow
        // on failure so the outer catch returns false and index.ts retries the whole
        // hydrate. Non-critical collections return [] on failure so a single slow
        // secondary collection never blocks boot. Image fields are now GCS URLs
        // (small strings) so they are included here — no second-pass hydrate needed.
        // messages sorts by _id (always indexed) instead of createdAt (string field,
        // no standalone index) so the sort is O(log n) rather than a full scan.
        const [users, neighborhoods, plans, participations, conversations, messages, planSuggestions, feedback, declines, dropouts, logs, notifications, relationships, inviteCodes, cardImages, communities, communityMembers, communityPosts, communityPostLikes, devices, interestForums, forumMemberships, forumPosts, forumReplies, forumPostLikes, reports, helpTickets,] = await Promise.all([
            timedFind("users", () => UserModel.find({}).select("-avatarPhotoDataUrl -profilePhotos").maxTimeMS(HYDRATE_MAX_MS).lean(), true),
            timedFind("neighborhoods", () => NeighborhoodModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(), true),
            timedFind("plans", () => PlanModel.find({}).select("-flyerDataUrl -flyerAttachmentDataUrl").maxTimeMS(HYDRATE_MAX_MS).lean(), true),
            timedFind("participations", () => ParticipationModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean()),
            timedFind("conversations", () => ConversationModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean()),
            timedFind("messages", () => MessageModel.find({}).sort({ _id: -1 }).limit(HYDRATE_MESSAGE_LIMIT).maxTimeMS(HYDRATE_MAX_MS).lean()),
            timedFind("planSuggestions", () => PlanSuggestionModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean()),
            timedFind("feedback", () => FeedbackModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean()),
            timedFind("declines", () => DeclineModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean()),
            timedFind("dropouts", () => DropoutModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean()),
            timedFind("logs", () => LogModel.find({}).sort({ _id: -1 }).limit(500).maxTimeMS(HYDRATE_MAX_MS).lean()),
            timedFind("notifications", () => NotificationModel.find({}).sort({ _id: -1 }).limit(2000).maxTimeMS(HYDRATE_MAX_MS).lean()),
            timedFind("relationships", () => RelationshipModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean()),
            timedFind("inviteCodes", () => InviteCodeModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean()),
            timedFind("cardImages", () => CardImageModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean()),
            timedFind("communities", () => CommunityModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean(), true),
            timedFind("communityMembers", () => CommunityMemberModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean()),
            timedFind("communityPosts", () => CommunityPostModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean()),
            timedFind("communityPostLikes", () => CommunityPostLikeModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean()),
            timedFind("devices", () => DeviceModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean()),
            timedFind("interestForums", () => InterestForumModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean()),
            timedFind("forumMemberships", () => ForumMembershipModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean()),
            timedFind("forumPosts", () => ForumPostModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean()),
            timedFind("forumReplies", () => ForumReplyModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean()),
            timedFind("forumPostLikes", () => ForumPostLikeModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean()),
            timedFind("reports", () => ReportModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean()),
            timedFind("helpTickets", () => HelpTicketModel.find({}).maxTimeMS(HYDRATE_MAX_MS).lean()),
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
        const msgNote = messages.length >= HYDRATE_MESSAGE_LIMIT
            ? ` (capped at ${HYDRATE_MESSAGE_LIMIT} most recent)`
            : "";
        console.log(`[hydrate] loaded from Mongo in ${Date.now() - started}ms: ${users.length} users, ${neighborhoods.length} hoods, ${plans.length} plans, ${participations.length} rsvps, ${conversations.length} convos, ${messages.length} msgs${msgNote}, ${interestForums.length} forums, ${forumPosts.length} forumPosts`);
        return true;
    }
    catch (err) {
        console.error("[hydrate] failed to load from Mongo — snapshot left unchanged", err);
        return false;
    }
}
async function loadBatches(label, ids, fetchBatch, apply) {
    const batches = [];
    for (let i = 0; i < ids.length; i += IMAGE_BATCH)
        batches.push(ids.slice(i, i + IMAGE_BATCH));
    // Fetch all batches concurrently — each batch touches different IDs so the
    // apply() callbacks are safe to run without locking.
    const results = await Promise.all(batches.map(async (batch, idx) => {
        const started = Date.now();
        try {
            const rows = await withTimeout(`${label} ${idx + 1}/${batches.length}`, HYDRATE_QUERY_MS, fetchBatch(batch));
            apply(rows);
            return rows.length;
        }
        catch (err) {
            console.error(`[hydrate] ${label} batch ${idx + 1}/${batches.length} failed in ${Date.now() - started}ms`, err);
            return 0;
        }
    }));
    const loaded = results.reduce((a, b) => a + b, 0);
    console.log(`[hydrate] ${label} attached ${loaded}/${ids.length}`);
    return loaded;
}
/** Second pass: attach photo / flyer bytes after the slim snapshot is in memory. */
export async function hydrateImagesFromMongo() {
    if (!isMongoConnected())
        return;
    const started = Date.now();
    console.log("[hydrate] loading images…");
    // Single unbatched queries with no maxTimeMS — same approach as the original
    // hydrate that worked before the slim/image split. The base64 payloads are
    // large (~200MB) so these queries run long; no timeout lets them finish.
    // All four run in parallel since they touch independent collections.
    await Promise.all([
        UserModel.find({}).select("id avatarPhotoDataUrl profilePhotos").lean()
            .then((rows) => { store.attachHydratedUserImages(rows); console.log(`[hydrate] user images attached ${rows.length}`); })
            .catch((err) => console.error("[hydrate] user images failed", err)),
        PlanModel.find({}).select("id flyerDataUrl flyerAttachmentDataUrl").lean()
            .then((rows) => { store.attachHydratedPlanImages(rows); console.log(`[hydrate] plan images attached ${rows.length}`); })
            .catch((err) => console.error("[hydrate] plan images failed", err)),
        CommunityModel.find({}).select("id coverImage").lean()
            .then((rows) => { store.attachHydratedCommunityCovers(rows); console.log(`[hydrate] community covers attached ${rows.length}`); })
            .catch((err) => console.error("[hydrate] community covers failed", err)),
        CommunityPostModel.find({}).select("id image").lean()
            .then((rows) => { store.attachHydratedCommunityPostImages(rows); console.log(`[hydrate] community post images attached ${rows.length}`); })
            .catch((err) => console.error("[hydrate] community post images failed", err)),
    ]);
    console.log(`[hydrate] images loaded in ${Date.now() - started}ms`);
}
/**
 * Host "yes / no / rescheduled" answers were written to the plan log, but the
 * plan document dropped the field until it was on the schema. Copy the latest
 * answer back onto the plan so the admin count keeps every plan, not just the
 * one answered since the last restart.
 */
export async function restoreHappenedOutcomes() {
    const rows = await LogModel.find({ event: "plan_happened_outcome" })
        .select({ payload: 1, createdAt: 1, _id: 0 })
        .sort({ createdAt: -1 })
        .limit(5_000)
        .maxTimeMS(HYDRATE_MAX_MS)
        .lean();
    const latest = new Map();
    for (const row of rows) {
        const payload = row.payload;
        const planId = typeof payload?.planId === "string" ? payload.planId : "";
        const outcome = payload?.outcome;
        if (!planId || (outcome !== "yes" && outcome !== "no" && outcome !== "rescheduled"))
            continue;
        const prev = latest.get(planId);
        if (!prev || row.createdAt >= prev.at)
            latest.set(planId, { outcome, at: row.createdAt });
    }
    let restored = 0;
    for (const [planId, row] of latest) {
        const plan = store.findPlanById(planId);
        if (!plan || plan.happenedOutcome)
            continue;
        store.updatePlan(planId, { happenedOutcome: row.outcome, happenedAt: row.at });
        restored += 1;
    }
    return restored;
}
