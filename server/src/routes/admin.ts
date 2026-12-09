import { Router } from "express";
import type { Request, Response, NextFunction } from "express";
import { sessionVersionMatches, verifySessionToken } from "../lib/jwt.js";
import { isAdminPhone } from "../lib/adminPhones.js";
import { isGcsConfigured, listDefaultCatalog, parseDataUrl, uploadCoverImage } from "../lib/gcs.js";
import { store, type PlanRecord, type UserRecord } from "../store.js";
import { listAllUsers, findUserById } from "../userRepo.js";
import { runBehaviorAgent, analyzeUserBehavior, type BehaviorReport } from "../lib/behaviorAgent.js";
import { communityCategoriesOf, normalizeCommunityCategory } from "../types/shared.js";
import { buildCoverCatalog, invalidateCoverCatalogCache } from "../lib/coverCatalog.js";

const adminRouter = Router();

function adminApiToken(): string | undefined {
  const t = process.env.ADMIN_API_TOKEN?.trim();
  return t || undefined;
}

function tokenFromRequest(req: Request): string | undefined {
  const bearer = req.headers.authorization?.replace(/^Bearer\s+/i, "").trim();
  const header = (req.headers["x-admin-token"] as string | undefined)?.trim();
  return bearer || header || undefined;
}

async function requireAdmin(req: Request, res: Response, next: NextFunction): Promise<void> {
  const expected = adminApiToken();
  const got = tokenFromRequest(req);
  if (expected && got === expected) {
    next();
    return;
  }

  const sessionCookie = req.cookies?.session as string | undefined;
  if (!sessionCookie) {
    res.status(401).json({ error: "Sign in with an admin phone (Twilio Verify), or provide ADMIN_API_TOKEN." });
    return;
  }
  try {
    const payload = verifySessionToken(sessionCookie);
    const user = await findUserById(payload.sub);
    if (!user) {
      res.status(401).json({ error: "Session invalid" });
      return;
    }
    if (!sessionVersionMatches(user.sessionVersion, payload.sv)) {
      res.status(401).json({ error: "Session invalid" });
      return;
    }
    if (!isAdminPhone(user.phoneNumber)) {
      res.status(403).json({ error: "This account is not authorized for admin." });
      return;
    }
    req.userId = user.id;
    next();
  } catch {
    res.status(401).json({ error: "Session invalid" });
  }
}

adminRouter.use(requireAdmin);

function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function addDays(iso: string, delta: number): string {
  const d = new Date(`${iso}T12:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return isoDay(d);
}

function emptyHeatmap(): number[][] {
  return Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0));
}

function bumpHeatmap(matrix: number[][], iso: string): void {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return;
  const day = d.getUTCDay();
  const hr = d.getUTCHours();
  matrix[day][hr] += 1;
}

function seriesLastNDays(n: number): Map<string, number> {
  const today = isoDay(new Date());
  const map = new Map<string, number>();
  for (let i = n - 1; i >= 0; i--) {
    map.set(addDays(today, -i), 0);
  }
  return map;
}

const BEHAVIOR_CACHE_MS = 30_000;
let behaviorCache: { at: number; report: BehaviorReport } | null = null;

function hoodNameMap(): Map<string, string> {
  return new Map(store.listNeighborhoods().map((n) => [n.id, n.name]));
}

/** One pass over plans and RSVPs. The user table is not part of the overview payload. */
function userDirectory(users: UserRecord[], plans: PlanRecord[]) {
  const hoodName = hoodNameMap();
  const hostedByUser = new Map<string, number>();
  for (const p of plans) hostedByUser.set(p.creatorId, (hostedByUser.get(p.creatorId) ?? 0) + 1);
  const rsvpsByUser = new Map<string, number>();
  for (const pa of store.listAllParticipations()) {
    rsvpsByUser.set(pa.userId, (rsvpsByUser.get(pa.userId) ?? 0) + 1);
  }
  const neighborhoodOf = (u: UserRecord) => u.neighborhoodIds?.[0] ?? u.neighborhoodId ?? null;
  return {
    recentUsers: users.slice(0, 30).map((u) => {
      const neighborhoodId = neighborhoodOf(u);
      return {
        id: u.id,
        firstName: u.firstName || "—",
        phoneNumber: u.phoneNumber,
        neighborhoodId,
        neighborhoodName: hoodName.get(neighborhoodId ?? "") ?? null,
        onboardingComplete: u.onboardingComplete,
        accountSource: u.accountSource ?? "verify",
        interestsCount: (u.interests ?? []).length,
        networkSize: u.networkIds?.length ?? 0,
        createdAt: u.createdAt,
      };
    }),
    userTable: users.map((u) => {
      const neighborhoodId = neighborhoodOf(u);
      return {
        id: u.id,
        firstName: u.firstName || "",
        phoneNumber: u.phoneNumber,
        neighborhoodId,
        neighborhoodName: hoodName.get(neighborhoodId ?? "") ?? null,
        onboardingComplete: u.onboardingComplete,
        accountSource: u.accountSource ?? "verify",
        interests: u.interests ?? [],
        createdAt: u.createdAt,
        plansHosted: hostedByUser.get(u.id) ?? 0,
        rsvps: rsvpsByUser.get(u.id) ?? 0,
      };
    }),
  };
}

function usersById(): Map<string, UserRecord> {
  return new Map(store.listUsers().map((u) => [u.id, u]));
}

adminRouter.get("/summary", async (_req, res) => {
  const users = await listAllUsers();
  const plans = store.listPlans();
  const parts = store.listAllParticipations();
  const messages = store.listAllMessages();
  const convs = store.listAllConversations();
  const feedback = store.listAllFeedback();
  const suggestions = store.listAllPlanSuggestions();
  const declines = store.listAllDeclines();
  const logs = store.listLogsRecent(100);
  const neighborhoods = store.listNeighborhoods();
  const hoodName = new Map(neighborhoods.map((n) => [n.id, n.name]));

  const today = isoDay(new Date());
  const d7 = addDays(today, -6);
  const d14 = addDays(today, -13);
  const d30 = addDays(today, -29);

  const signupsByDay = seriesLastNDays(14);
  const plansByDay = seriesLastNDays(14);

  const heatmap = emptyHeatmap();
  const since7 = addDays(today, -6) + "T00:00:00.000Z";
  const activeUserIds = new Set<string>();
  const engagedUsers = new Set<string>();
  let userMessageCount = 0;
  let messages7d = 0;
  let going = 0;
  let interested = 0;

  for (const u of users) {
    bumpHeatmap(heatmap, u.createdAt);
    const day = u.createdAt.slice(0, 10);
    if (signupsByDay.has(day)) signupsByDay.set(day, (signupsByDay.get(day) ?? 0) + 1);
  }
  for (const p of plans) {
    bumpHeatmap(heatmap, p.createdAt);
    const day = p.createdAt.slice(0, 10);
    if (plansByDay.has(day)) plansByDay.set(day, (plansByDay.get(day) ?? 0) + 1);
    if (p.createdAt >= since7) activeUserIds.add(p.creatorId);
  }
  for (const m of messages) {
    bumpHeatmap(heatmap, m.createdAt);
    if (m.createdAt >= since7) messages7d++;
    if (m.kind === "user") {
      userMessageCount++;
      if (m.createdAt >= since7) activeUserIds.add(m.senderId);
    }
  }
  for (const pa of parts) {
    bumpHeatmap(heatmap, pa.updatedAt);
    if (pa.state === "going") going++;
    else if (pa.state === "interested") interested++;
    if (pa.state === "going" || pa.state === "interested") engagedUsers.add(pa.userId);
    if (pa.updatedAt >= since7) activeUserIds.add(pa.userId);
  }

  const maxHeat = Math.max(1, ...heatmap.flat());

  const usersInRange = (since: string) => users.filter((u) => u.createdAt >= since).length;
  const plansInRange = (since: string) => plans.filter((p) => p.createdAt >= since).length;

  let onboarded = 0;
  let seedUsers = 0;
  let usersWithRsvp = 0;
  for (const u of users) {
    if (u.onboardingComplete) onboarded++;
    if (u.accountSource === "seed") seedUsers++;
    if (engagedUsers.has(u.id)) usersWithRsvp++;
  }

  const uniqueCreators = new Set(plans.map((p) => p.creatorId));
  const dms = convs.filter((c) => c.type === "dm").length;
  const groups = convs.filter((c) => c.type === "group").length;

  const hoodCounts = new Map<string, number>();
  for (const u of users) {
    const hid = u.neighborhoodIds?.[0] ?? u.neighborhoodId;
    if (hid) hoodCounts.set(hid, (hoodCounts.get(hid) ?? 0) + 1);
  }
  const neighborhoodsTop = [...hoodCounts.entries()]
    .map(([id, count]) => ({ id, name: hoodName.get(id) ?? id, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 12);

  const interestMix = new Map<string, number>();
  for (const u of users) {
    for (const t of u.interests ?? []) {
      interestMix.set(t, (interestMix.get(t) ?? 0) + 1);
    }
  }
  const topInterests = [...interestMix.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);

  const thumbUp = feedback.filter((f) => f.thumb === "up").length;
  const thumbDown = feedback.filter((f) => f.thumb === "down").length;

  res.json({
    generatedAt: new Date().toISOString(),
    kpis: {
      totalUsers: users.length,
      onboardedUsers: onboarded,
      onboardingRatePct: users.length ? Math.round((1000 * onboarded) / users.length) / 10 : 0,
      seedUsers,
      totalPlans: plans.length,
      uniqueHosts: uniqueCreators.size,
      avgPlansPerHost:
        uniqueCreators.size > 0 ? Math.round((100 * plans.length) / uniqueCreators.size) / 100 : 0,
      goingRsvps: going,
      interestedRsvps: interested,
      totalMessages: messages.length,
      userMessages: userMessageCount,
      groupChats: groups,
      dms: dms,
      planSuggestions: suggestions.length,
      feedbackUp: thumbUp,
      feedbackDown: thumbDown,
      declines7d: declines.filter((d) => d.createdAt >= since7).length,
      wauProxy: activeUserIds.size,
      usersWithRsvp,
    },
    ranges: {
      signups7d: usersInRange(d7),
      signups14d: usersInRange(d14),
      signups30d: usersInRange(d30),
      plans7d: plansInRange(d7),
      messages7d,
    },
    series14d: {
      signups: [...signupsByDay.entries()].map(([date, count]) => ({ date, count })),
      plans: [...plansByDay.entries()].map(([date, count]) => ({ date, count })),
    },
    heatmap: { matrix: heatmap, max: maxHeat, label: "UTC — signups, plans, messages, RSVPs" },
    neighborhoodsTop,
    topInterests,
    recentLogs: logs.map((l) => ({ id: l.id, event: l.event, createdAt: l.createdAt })),
  });
});

adminRouter.get("/directory", async (_req, res) => {
  const users = await listAllUsers();
  res.json(userDirectory(users, store.listPlans()));
});

// ---- Single user: full profile + activity (admin drill-down) ----
adminRouter.get("/users/:id", async (req, res) => {
  const id = String(req.params.id);
  const u = await findUserById(id);
  if (!u) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  const hoodName = new Map(store.listNeighborhoods().map((n) => [n.id, n.name]));
  const hoodIds = u.neighborhoodIds?.length
    ? u.neighborhoodIds
    : u.neighborhoodId
      ? [u.neighborhoodId]
      : [];

  const allPlans = store.listPlans();
  const planById = new Map(allPlans.map((p) => [p.id, p]));
  const goingByPlan = new Map<string, number>();
  for (const pa of store.listAllParticipations()) {
    if (pa.state === "going") goingByPlan.set(pa.planId, (goingByPlan.get(pa.planId) ?? 0) + 1);
  }
  const hosted = allPlans
    .filter((p) => p.creatorId === id)
    .sort((a, b) => (a.date < b.date ? 1 : -1))
    .map((p) => ({
      id: p.id,
      title: p.title,
      date: p.date,
      cancelled: Boolean(p.cancelledAt),
      goingCount: goingByPlan.get(p.id) ?? 0,
    }));

  const parts = store.listParticipationsForUser(id);
  const participations: { planId: string; title: string; date: string; state: string }[] = [];
  for (const pa of parts) {
    const plan = planById.get(pa.planId);
    if (!plan || plan.creatorId === id) continue; // hosting shown separately
    participations.push({ planId: plan.id, title: plan.title, date: plan.date, state: pa.state });
  }
  participations.sort((a, b) => (a.date < b.date ? 1 : -1));

  let messagesCount = 0;
  for (const m of store.listAllMessages()) {
    if (m.senderId === id && m.kind === "user") messagesCount++;
  }

  res.json({
    user: {
      id: u.id,
      firstName: u.firstName || "",
      lastName: u.lastName ?? null,
      phoneNumber: u.phoneNumber,
      neighborhoodIds: hoodIds,
      neighborhoodNames: hoodIds.map((h) => hoodName.get(h) ?? h),
      interests: u.interests ?? [],
      accountSource: u.accountSource ?? "verify",
      onboardingComplete: u.onboardingComplete,
      createdAt: u.createdAt,
      networkSize: u.networkIds?.length ?? 0,
      guidelinesAcknowledgedAt: u.guidelinesAcknowledgedAt ?? null,
      socialLinks: u.socialLinks ?? null,
    },
    activity: {
      hostedCount: hosted.length,
      rsvpCount: parts.length,
      goingCount: parts.filter((p) => p.state === "going").length,
      interestedCount: parts.filter((p) => p.state === "interested").length,
      messagesCount,
      hosted,
      participations,
    },
    behavior: analyzeUserBehavior(u),
  });
});

adminRouter.get("/behavior", async (req, res) => {
  try {
    const fresh = req.query.fresh === "1";
    if (!fresh && behaviorCache && Date.now() - behaviorCache.at < BEHAVIOR_CACHE_MS) {
      res.json(behaviorCache.report);
      return;
    }
    const users = await listAllUsers();
    const report = runBehaviorAgent(users, { fresh });
    behaviorCache = { at: Date.now(), report };
    res.json(report);
  } catch (err) {
    console.error("[admin] behavior agent failed", err);
    res.status(500).json({ error: "Behavior agent failed to run." });
  }
});

// ---- Event-card image library ----
// Admins curate the cover images used on event cards without a code deploy.
// File uploads go to Google Cloud Storage (when GCS_BUCKET is set); we store
// the resulting public URL. External URLs are stored as-is. When GCS isn't
// configured (local dev), uploads fall back to inline data URLs.

const MAX_CARD_IMAGE_BYTES = 1_500_000; // ~1.5MB — fallback inline cap.

/** Last-resort stand-ins, used only when GCS isn't configured (local dev). The
 *  real standard library lives in the bucket's defaults folder (see GCS_DEFAULTS_PREFIX). */
const DEFAULT_CARD_IMAGES: { url: string; label: string }[] = [
  { url: "https://images.unsplash.com/photo-1530103862676-de8c9debad1d?auto=format&fit=crop&w=800&q=60", label: "Celebration" },
  { url: "https://images.unsplash.com/photo-1414235077428-338989a2e8c0?auto=format&fit=crop&w=800&q=60", label: "Dinner" },
  { url: "https://images.unsplash.com/photo-1492684223066-81342ee5ff30?auto=format&fit=crop&w=800&q=60", label: "Party" },
  { url: "https://images.unsplash.com/photo-1517457373958-b7bdd4587205?auto=format&fit=crop&w=800&q=60", label: "Gathering" },
];

function parseCategory(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const v = raw.trim().slice(0, 40);
  return v || undefined;
}

adminRouter.get("/card-images", async (_req, res) => {
  let catalog: Awaited<ReturnType<typeof buildCoverCatalog>> = [];
  try {
    catalog = await buildCoverCatalog();
  } catch (err) {
    console.error("[admin] cover catalog failed", err);
  }
  res.json({
    catalog,
    gcsConfigured: isGcsConfigured(),
  });
});

// Add by external URL (stored as-is — already hosted elsewhere).
adminRouter.post("/card-images", (req, res) => {
  const body = (req.body ?? {}) as { url?: unknown; label?: unknown; category?: unknown };
  const url = typeof body.url === "string" ? body.url.trim() : "";
  const label = typeof body.label === "string" ? body.label.trim() : undefined;
  const category = parseCategory(body.category);

  const isHttp = /^https?:\/\/\S+$/i.test(url);
  const isDataImage = /^data:image\/(png|jpe?g|gif|webp|avif);base64,/i.test(url);
  if (!isHttp && !isDataImage) {
    res.status(400).json({ error: "Provide an http(s) image URL or an uploaded image." });
    return;
  }
  if (isDataImage && url.length > MAX_CARD_IMAGE_BYTES) {
    res.status(413).json({ error: "Image is too large — keep uploads under ~1MB." });
    return;
  }

  const row = store.addCardImage({ url, label, category });
  invalidateCoverCatalogCache();
  res.status(201).json({ image: row });
});

// Upload a file: bytes arrive as a data URL, get pushed to GCS, and we store
// the public URL. Falls back to inline storage when GCS isn't configured.
adminRouter.post("/card-images/upload", async (req, res) => {
  const body = (req.body ?? {}) as { dataUrl?: unknown; label?: unknown; category?: unknown };
  const dataUrl = typeof body.dataUrl === "string" ? body.dataUrl : "";
  const label = typeof body.label === "string" ? body.label.trim() || undefined : undefined;
  const category = parseCategory(body.category) ?? "Other";

  const parsed = parseDataUrl(dataUrl);
  if (!parsed) {
    res.status(400).json({ error: "Expected a base64 image data URL (png/jpeg/gif/webp/avif)." });
    return;
  }

  if (isGcsConfigured()) {
    try {
      const publicUrl = await uploadCoverImage(parsed.buffer, parsed.contentType, category);
      const row = store.addCardImage({ url: publicUrl, label, category });
      invalidateCoverCatalogCache();
      res.status(201).json({ image: row });
    } catch (err) {
      console.error("[admin] card image GCS upload failed", err);
      res.status(502).json({ error: "Upload to storage failed — check GCS config / permissions." });
    }
    return;
  }

  // No GCS — store inline, but enforce the snapshot-size cap.
  if (dataUrl.length > MAX_CARD_IMAGE_BYTES) {
    res.status(413).json({ error: "GCS isn't configured, so uploads are stored inline — keep this under ~1MB." });
    return;
  }
  const row = store.addCardImage({ url: dataUrl, label, category });
  invalidateCoverCatalogCache();
  res.status(201).json({ image: row });
});

adminRouter.patch("/card-images/:id", (req, res) => {
  const body = (req.body ?? {}) as { label?: unknown; category?: unknown };
  const patch: { label?: string | null; category?: string | null } = {};
  if (body.label !== undefined) {
    patch.label = typeof body.label === "string" ? body.label : null;
  }
  if (body.category !== undefined) {
    patch.category = parseCategory(body.category) ?? null;
  }
  const row = store.updateCardImage(String(req.params.id), patch);
  if (!row) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  invalidateCoverCatalogCache();
  res.json({ image: row });
});

// One-click: seed the standard placeholder library. When GCS is configured, the
// defaults come from the bucket's defaults folder (GCS_DEFAULTS_PREFIX) so admins
// can curate them without a deploy; otherwise we fall back to the built-in
// stand-ins. Idempotent — skips images already present by URL.
adminRouter.post("/card-images/seed-defaults", async (_req, res) => {
  let defaults: { url: string; label: string; category?: string }[] = DEFAULT_CARD_IMAGES;
  if (isGcsConfigured()) {
    try {
      const fromBucket = await listDefaultCatalog();
      if (fromBucket.length > 0) {
        defaults = fromBucket.flatMap((c) =>
          c.images.map((img) => ({ url: img.url, label: img.label, category: img.category })),
        );
      }
    } catch (err) {
      console.error("[admin] listing default card images from GCS failed", err);
      res.status(502).json({ error: "Could not read the defaults folder from storage — check GCS config / permissions." });
      return;
    }
  }

  const existing = new Set(store.listCardImages().map((c) => c.url));
  const added = [];
  for (const def of defaults) {
    if (existing.has(def.url)) continue;
    added.push(store.addCardImage(def));
  }
  invalidateCoverCatalogCache();
  res.json({ added: added.length });
});

adminRouter.delete("/card-images/:id", (req, res) => {
  const ok = store.removeCardImage(req.params.id);
  if (!ok) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  invalidateCoverCatalogCache();
  res.json({ ok: true });
});

// ---- Communities review ----

// GET /api/admin/communities?status=pending — review queue (default pending).
adminRouter.get("/communities", async (req, res) => {
  const status = String(req.query.status ?? "pending");
  const all = store.listCommunities();
  const filtered =
    status === "all" ? all : all.filter((c) => c.creationStatus === status);
  filtered.sort((a, b) => a.submittedAt.localeCompare(b.submittedAt));
  const byUser = usersById();
  const rows = filtered.map((c) => {
      const organizer = byUser.get(c.organizerId);
      return {
        id: c.id,
        name: c.name,
        description: c.description,
        category: communityCategoriesOf(c)[0]!,
        categories: communityCategoriesOf(c),
        organizer: organizer
          ? { id: organizer.id, firstName: organizer.firstName, lastName: organizer.lastName ?? "" }
          : { id: c.organizerId, firstName: "Unknown", lastName: "" },
        memberCount: c.memberCount,
        isFounding: c.isFounding,
        submittedAt: c.submittedAt,
        creationStatus: c.creationStatus,
      };
    });
  res.json({ communities: rows });
});

// POST /api/admin/communities/:id/approve — goes live immediately.
adminRouter.post("/communities/:id/approve", (req, res) => {
  const community = store.findCommunityById(String(req.params.id));
  if (!community) {
    res.status(404).json({ error: "Community not found" });
    return;
  }
  const updated = store.updateCommunity(community.id, {
    creationStatus: "approved",
    rejectionNote: null,
    reviewedAt: new Date().toISOString(),
    reviewedBy: req.userId ?? "admin",
  });
  store.log("community_approved", { communityId: community.id });
  res.json({ ok: true, community: updated });
});

// POST /api/admin/communities/:id/reject { note? } — takes offline; organizer edit republishes.
adminRouter.post("/communities/:id/reject", (req, res) => {
  const community = store.findCommunityById(String(req.params.id));
  if (!community) {
    res.status(404).json({ error: "Community not found" });
    return;
  }
  const note =
    typeof req.body?.note === "string" && req.body.note.trim()
      ? req.body.note.trim().slice(0, 500)
      : null;
  const updated = store.updateCommunity(community.id, {
    creationStatus: "rejected",
    rejectionNote: note,
    reviewedAt: new Date().toISOString(),
    reviewedBy: req.userId ?? "admin",
  });
  store.log("community_rejected", { communityId: community.id });
  res.json({ ok: true, community: updated });
});

// POST /api/admin/communities/founding — create-and-approve a Founding Community,
// assigning the organizer by user lookup (phone or id).
adminRouter.post("/communities/founding", async (req, res) => {
  const name = String(req.body?.name ?? "").trim().slice(0, 80);
  const description = String(req.body?.description ?? "").trim().slice(0, 2000);
  const category = normalizeCommunityCategory(String(req.body?.category ?? ""));
  const organizerLookup = String(req.body?.organizer ?? "").trim();
  if (!name || !description || !organizerLookup) {
    res.status(400).json({ error: "name, description, and organizer are required" });
    return;
  }
  // Resolve organizer by user id first, then by phone.
  let organizer = await findUserById(organizerLookup);
  if (!organizer) {
    const users = await listAllUsers();
    organizer = users.find(
      (u) => u.phoneNumber === organizerLookup || u.phoneNumber === `+${organizerLookup.replace(/\D/g, "")}`,
    );
  }
  if (!organizer) {
    res.status(404).json({ error: "Organizer user not found (pass a user id or E.164 phone)" });
    return;
  }
  const community = store.createCommunity({
    name,
    description,
    category,
    organizerId: organizer.id,
    isFounding: true,
    creationStatus: "approved",
    reviewedBy: req.userId ?? "admin",
    coverImage: typeof req.body?.coverImage === "string" ? req.body.coverImage.slice(0, 2048) : null,
  });
  store.log("community_founding_created", { communityId: community.id, organizerId: organizer.id });
  res.status(201).json({ ok: true, community });
});

// ---- Interest Forums review ----

// GET /api/admin/forums/pending-posts — sponsored posts awaiting approval.
adminRouter.get("/forums/pending-posts", (_req, res) => {
  const pending = store.listPendingForumPosts();
  const rows = pending.map((p) => ({
    id: p.id,
    interestTag: p.interestTag,
    content: p.content,
    imageUrl: p.imageUrl ?? null,
    sponsorName: p.sponsorName ?? null,
    createdAt: p.createdAt,
  }));
  res.json({ posts: rows });
});

// POST /api/admin/forums/posts/:id/approve
adminRouter.post("/forums/posts/:id/approve", (req, res) => {
  const post = store.setForumPostApprovalStatus(String(req.params.id), "approved");
  if (!post) {
    res.status(404).json({ error: "Post not found" });
    return;
  }
  store.log("forum_post_approved", { postId: post.id });
  res.json({ ok: true, post });
});

// POST /api/admin/forums/posts/:id/reject
adminRouter.post("/forums/posts/:id/reject", (req, res) => {
  const post = store.setForumPostApprovalStatus(String(req.params.id), "rejected");
  if (!post) {
    res.status(404).json({ error: "Post not found" });
    return;
  }
  store.log("forum_post_rejected", { postId: post.id });
  res.json({ ok: true, post });
});

const REPORT_REASON_LABELS: Record<string, string> = {
  harassment: "Harassment or bullying",
  spam: "Spam or scam",
  inappropriate: "Inappropriate content",
  safety: "Safety concern",
  other: "Other",
};

adminRouter.get("/reports", async (_req, res) => {
  const rows = store.listReports();
  const byUser = usersById();
  const reports = rows.map((r) => {
      const reporter = byUser.get(r.reporterId);
      const target = byUser.get(r.targetUserId);
      const plan = r.planId ? store.findPlanById(r.planId) : undefined;
      return {
        id: r.id,
        reason: r.reason,
        reasonLabel: REPORT_REASON_LABELS[r.reason] ?? r.reason,
        details: r.details ?? "",
        status: r.status,
        createdAt: r.createdAt,
        reviewedAt: r.reviewedAt ?? null,
        reporter: reporter
          ? { id: reporter.id, firstName: reporter.firstName, lastName: reporter.lastName ?? "" }
          : { id: r.reporterId, firstName: "Unknown", lastName: "" },
        target: target
          ? { id: target.id, firstName: target.firstName, lastName: target.lastName ?? "" }
          : { id: r.targetUserId, firstName: "Unknown", lastName: "" },
        plan: plan ? { id: plan.id, title: plan.title } : null,
        source: r.source ?? "report",
        contentKind: r.contentKind ?? null,
      };
    });
  res.json({ reports });
});

adminRouter.post("/reports/:id/review", (req, res) => {
  const updated = store.updateReportStatus(String(req.params.id), "reviewed");
  if (!updated) {
    res.status(404).json({ error: "Report not found" });
    return;
  }
  store.log("report_reviewed", { reportId: updated.id });
  res.json({ ok: true, report: updated });
});

adminRouter.post("/reports/:id/eject", (req, res) => {
  const report = store.findReportById(String(req.params.id));
  if (!report) {
    res.status(404).json({ error: "Report not found" });
    return;
  }
  if (report.planId) {
    const plan = store.findPlanById(report.planId);
    if (plan && !plan.cancelledAt) {
      store.updatePlan(report.planId, { cancelledAt: new Date().toISOString() });
    }
  }
  if (report.contentKind === "forum_post" && report.contentId) {
    store.setForumPostApprovalStatus(report.contentId, "rejected");
  }
  if (report.contentKind === "community_post" && report.contentId) {
    store.setCommunityPostApprovalStatus(report.contentId, "rejected");
  }
  const ejected = store.ejectUser(report.targetUserId);
  if (!ejected) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  const updated = store.updateReportStatus(report.id, "reviewed");
  store.log("report_ejected", {
    reportId: report.id,
    targetUserId: report.targetUserId,
  });
  console.warn("[safety] ejected_user", {
    reportId: report.id,
    targetUserId: report.targetUserId,
  });
  res.json({ ok: true, report: updated, ejected: true });
});

export { adminRouter };
