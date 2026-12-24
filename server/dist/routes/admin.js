import { Router } from "express";
import { sessionVersionMatches, verifySessionToken } from "../lib/jwt.js";
import { isAdminPhone } from "../lib/adminPhones.js";
import { isGcsConfigured, listDefaultCatalog, maybeUploadToGcs, parseDataUrl, uploadCoverImage } from "../lib/gcs.js";
import { HELP_TICKET_SECTION_LABELS, store } from "../store.js";
import { emit } from "../lib/notify.js";
import { sendPushToUser } from "../lib/apns.js";
import { listAllUsers, findUserById, findUsersByIds, deleteUser, updateUser } from "../userRepo.js";
import { runBehaviorAgent, analyzeUserBehavior } from "../lib/behaviorAgent.js";
import { communityCategoriesOf, normalizeCommunityCategory } from "../types/shared.js";
import { buildAdminDashboard, buildCommunityDetail, buildGodView, sanitizeAdminDashboardView, } from "../lib/adminDashboard.js";
import { buildCoverCatalog, invalidateCoverCatalogCache } from "../lib/coverCatalog.js";
import { limitPlanTitle, MAX_PLAN_DESCRIPTION_LEN } from "../lib/planTitle.js";
import { calendarDayFromIso, calendarDayInPlanZone, weekdayHourInPlanZone, zonedTimestamp } from "../lib/planTime.js";
import { CommunityModel, CommunityPostModel, PlanModel } from "../models/index.js";
import { UserModel } from "../models/User.js";
const adminRouter = Router();
function adminApiToken() {
    const t = process.env.ADMIN_API_TOKEN?.trim();
    return t || undefined;
}
function tokenFromRequest(req) {
    const bearer = req.headers.authorization?.replace(/^Bearer\s+/i, "").trim();
    const header = req.headers["x-admin-token"]?.trim();
    return bearer || header || undefined;
}
async function userFromSessionToken(token) {
    if (!token)
        return null;
    try {
        const payload = verifySessionToken(token);
        const user = await findUserById(payload.sub);
        if (!user || !sessionVersionMatches(user.sessionVersion, payload.sv))
            return null;
        return user;
    }
    catch {
        return null;
    }
}
async function requireAdmin(req, res, next) {
    const expected = adminApiToken();
    const got = tokenFromRequest(req);
    if (expected && got === expected) {
        next();
        return;
    }
    // Admin sign-in on the web sets `admin_session` only, so it never becomes
    // an app login. A normal app session still works when that phone is an admin.
    const adminUser = await userFromSessionToken(req.cookies?.admin_session);
    const sessionUser = adminUser
        ? null
        : await userFromSessionToken(req.cookies?.session);
    const user = adminUser ?? sessionUser;
    if (!user) {
        res.status(401).json({ error: "Sign in with an admin phone." });
        return;
    }
    if (!isAdminPhone(user.phoneNumber)) {
        res.status(403).json({ error: "This account is not authorized for admin." });
        return;
    }
    req.userId = user.id;
    next();
}
adminRouter.use(requireAdmin);
function addDays(iso, delta) {
    const d = new Date(`${iso}T12:00:00.000Z`);
    d.setUTCDate(d.getUTCDate() + delta);
    return calendarDayInPlanZone(d);
}
function emptyHeatmap() {
    return Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0));
}
function bumpHeatmap(matrix, iso) {
    const slot = weekdayHourInPlanZone(iso);
    if (!slot)
        return;
    matrix[slot.weekday][slot.hour] += 1;
}
function seriesLastNDays(n) {
    const today = calendarDayInPlanZone();
    const map = new Map();
    for (let i = n - 1; i >= 0; i--) {
        map.set(addDays(today, -i), 0);
    }
    return map;
}
function queryValue(value) {
    return typeof value === "string" ? value : undefined;
}
function viewFromQuery(query) {
    const from = queryValue(query.from);
    if (!from)
        return null;
    const preset = queryValue(query.preset);
    return {
        from,
        to: queryValue(query.to) ?? "today",
        preset: preset === "since_launch" || preset === "last_7" || preset === "last_30" || preset === "custom" ? preset : "custom",
        communityId: queryValue(query.communityId) || null,
        neighborhoodId: queryValue(query.neighborhoodId) || null,
        includeSeed: query.includeSeed === "1" || query.includeSeed === "true",
    };
}
function nyToday() {
    return new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/New_York",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
    }).format(new Date());
}
adminRouter.get("/dashboard", async (req, res) => {
    const viewer = req.userId ? await findUserById(req.userId) : null;
    const saved = viewer?.adminDashboardView ?? null;
    const requested = viewFromQuery(req.query) ?? saved;
    const data = await buildAdminDashboard(req.userId, requested, saved);
    res.json(data);
});
adminRouter.put("/dashboard/view", async (req, res) => {
    if (!req.userId) {
        res.status(400).json({ error: "Sign in to save a default view." });
        return;
    }
    const view = sanitizeAdminDashboardView(req.body, nyToday());
    const user = await updateUser(req.userId, { adminDashboardView: view });
    if (!user) {
        res.status(404).json({ error: "Account not found" });
        return;
    }
    res.json({ view });
});
adminRouter.delete("/dashboard/view", async (req, res) => {
    if (!req.userId) {
        res.status(400).json({ error: "Sign in to clear the default view." });
        return;
    }
    await updateUser(req.userId, { adminDashboardView: null });
    res.json({ ok: true });
});
adminRouter.get("/map", (req, res) => {
    res.json(buildGodView(viewFromQuery(req.query)));
});
adminRouter.get("/map/key", (_req, res) => {
    const key = process.env.GOOGLE_MAPS_API_KEY?.trim() || process.env.GOOGLE_PLACES_API_KEY?.trim();
    if (!key) {
        res.status(404).json({ error: "Google Maps is not configured." });
        return;
    }
    res.json({ key });
});
adminRouter.get("/dashboard/communities/:id", async (req, res) => {
    const viewer = req.userId ? await findUserById(req.userId) : null;
    const requested = viewFromQuery(req.query) ?? viewer?.adminDashboardView ?? null;
    const detail = buildCommunityDetail(String(req.params.id), requested);
    if (!detail) {
        res.status(404).json({ error: "Community not found" });
        return;
    }
    res.json(detail);
});
const BEHAVIOR_CACHE_MS = 30_000;
let behaviorCache = null;
function hoodNameMap() {
    return new Map(store.listNeighborhoods().map((n) => [n.id, n.name]));
}
/** One pass over plans and RSVPs. The user table is not part of the overview payload. */
function userDirectory(users, plans) {
    const hoodName = hoodNameMap();
    const hostedByUser = new Map();
    for (const p of plans)
        hostedByUser.set(p.creatorId, (hostedByUser.get(p.creatorId) ?? 0) + 1);
    const rsvpsByUser = new Map();
    for (const pa of store.listAllParticipations()) {
        rsvpsByUser.set(pa.userId, (rsvpsByUser.get(pa.userId) ?? 0) + 1);
    }
    const neighborhoodOf = (u) => u.neighborhoodIds?.[0] ?? u.neighborhoodId ?? null;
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
function usersById() {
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
    const today = calendarDayInPlanZone();
    const d7 = addDays(today, -6);
    const d14 = addDays(today, -13);
    const d30 = addDays(today, -29);
    const signupsByDay = seriesLastNDays(14);
    const plansByDay = seriesLastNDays(14);
    const heatmap = emptyHeatmap();
    const since7 = new Date(zonedTimestamp(d7, "00:00:00")).toISOString();
    const activeUserIds = new Set();
    const engagedUsers = new Set();
    let userMessageCount = 0;
    let messages7d = 0;
    let going = 0;
    let interested = 0;
    for (const u of users) {
        bumpHeatmap(heatmap, u.createdAt);
        const day = calendarDayFromIso(u.createdAt);
        if (day && signupsByDay.has(day))
            signupsByDay.set(day, (signupsByDay.get(day) ?? 0) + 1);
    }
    for (const p of plans) {
        bumpHeatmap(heatmap, p.createdAt);
        const day = calendarDayFromIso(p.createdAt);
        if (day && plansByDay.has(day))
            plansByDay.set(day, (plansByDay.get(day) ?? 0) + 1);
        if (p.createdAt >= since7)
            activeUserIds.add(p.creatorId);
    }
    for (const m of messages) {
        bumpHeatmap(heatmap, m.createdAt);
        if (m.createdAt >= since7)
            messages7d++;
        if (m.kind === "user") {
            userMessageCount++;
            if (m.createdAt >= since7)
                activeUserIds.add(m.senderId);
        }
    }
    for (const pa of parts) {
        bumpHeatmap(heatmap, pa.updatedAt);
        if (pa.state === "going")
            going++;
        else if (pa.state === "interested")
            interested++;
        if (pa.state === "going" || pa.state === "interested")
            engagedUsers.add(pa.userId);
        if (pa.updatedAt >= since7)
            activeUserIds.add(pa.userId);
    }
    const maxHeat = Math.max(1, ...heatmap.flat());
    const usersInRange = (sinceDay) => users.filter((u) => {
        const day = calendarDayFromIso(u.createdAt);
        return !!day && day >= sinceDay;
    }).length;
    const plansInRange = (sinceDay) => plans.filter((p) => {
        const day = calendarDayFromIso(p.createdAt);
        return !!day && day >= sinceDay;
    }).length;
    let onboarded = 0;
    let seedUsers = 0;
    let usersWithRsvp = 0;
    for (const u of users) {
        if (u.onboardingComplete)
            onboarded++;
        if (u.accountSource === "seed")
            seedUsers++;
        if (engagedUsers.has(u.id))
            usersWithRsvp++;
    }
    const uniqueCreators = new Set(plans.map((p) => p.creatorId));
    const dms = convs.filter((c) => c.type === "dm").length;
    const groups = convs.filter((c) => c.type === "group").length;
    const hoodCounts = new Map();
    for (const u of users) {
        const hid = u.neighborhoodIds?.[0] ?? u.neighborhoodId;
        if (hid)
            hoodCounts.set(hid, (hoodCounts.get(hid) ?? 0) + 1);
    }
    const neighborhoodsTop = [...hoodCounts.entries()]
        .map(([id, count]) => ({ id, name: hoodName.get(id) ?? id, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 12);
    const interestMix = new Map();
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
            avgPlansPerHost: uniqueCreators.size > 0 ? Math.round((100 * plans.length) / uniqueCreators.size) / 100 : 0,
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
        heatmap: { matrix: heatmap, max: maxHeat, label: "New York time — signups, plans, messages, RSVPs" },
        neighborhoodsTop,
        topInterests,
        recentLogs: logs.map((l) => ({ id: l.id, event: l.event, createdAt: l.createdAt })),
    });
});
// GET /api/admin/users/search?q= — find accounts by name or phone (max 12).
// Registered before /users/:id so "search" isn't treated as a user id.
adminRouter.get("/users/search", async (req, res) => {
    const q = (queryValue(req.query.q) ?? "").trim().toLowerCase();
    if (q.length < 2) {
        res.json({ users: [] });
        return;
    }
    const digits = q.replace(/\D/g, "");
    const users = await listAllUsers();
    const matched = users
        .filter((u) => {
        const name = fullName(u).toLowerCase();
        const phoneDigits = (u.phoneNumber ?? "").replace(/\D/g, "");
        return (name.includes(q) ||
            u.id.toLowerCase() === q ||
            (digits.length >= 3 && phoneDigits.includes(digits)));
    })
        .slice(0, 12)
        .map((u) => ({ id: u.id, name: fullName(u), phoneNumber: u.phoneNumber ?? null }));
    res.json({ users: matched });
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
    const goingByPlan = new Map();
    for (const pa of store.listAllParticipations()) {
        if (pa.state === "going")
            goingByPlan.set(pa.planId, (goingByPlan.get(pa.planId) ?? 0) + 1);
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
    const participations = [];
    for (const pa of parts) {
        const plan = planById.get(pa.planId);
        if (!plan || plan.creatorId === id)
            continue; // hosting shown separately
        participations.push({ planId: plan.id, title: plan.title, date: plan.date, state: pa.state });
    }
    participations.sort((a, b) => (a.date < b.date ? 1 : -1));
    let messagesCount = 0;
    for (const m of store.listAllMessages()) {
        if (m.senderId === id && m.kind === "user")
            messagesCount++;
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
// ---- Posts (plans) control ----
// Admin oversight over any plan: view the roster, manually add or remove
// attendees (bypassing capacity/approval), edit the core details, and
// force-cancel or restore. Mirrors the host-only controls in routes/plans.ts
// but without the host check, so support can fix up any post.
function planChatOn(plan) {
    return plan.chatEnabled !== false;
}
function fullName(user) {
    if (!user)
        return "Unknown";
    const name = `${user.firstName ?? ""} ${user.lastName ?? ""}`.trim();
    return name || "Unknown";
}
// Resolve a user by id first, then by E.164 phone (with or without the +).
async function resolveUserLookup(lookup) {
    const trimmed = lookup.trim();
    if (!trimmed)
        return null;
    const byId = await findUserById(trimmed);
    if (byId)
        return byId;
    const digits = trimmed.replace(/\D/g, "");
    const users = await listAllUsers();
    return (users.find((u) => u.phoneNumber === trimmed || u.phoneNumber === `+${digits}`) ?? null);
}
// GET /api/admin/plans?q=&includeCancelled= — searchable plan list.
adminRouter.get("/plans", async (req, res) => {
    const q = (queryValue(req.query.q) ?? "").trim().toLowerCase();
    const includeCancelled = req.query.includeCancelled === "1" || req.query.includeCancelled === "true";
    const plans = store.listPlans();
    const creators = await findUsersByIds(Array.from(new Set(plans.map((p) => p.creatorId))));
    const communityName = new Map(store.listCommunities().map((c) => [c.id, c.name]));
    const rsvpCounts = new Map();
    for (const pa of store.listAllParticipations()) {
        const row = rsvpCounts.get(pa.planId) ?? { going: 0, interested: 0 };
        if (pa.state === "going")
            row.going += 1;
        else if (pa.state === "interested")
            row.interested += 1;
        rsvpCounts.set(pa.planId, row);
    }
    let rows = plans.map((p) => {
        const counts = rsvpCounts.get(p.id) ?? { going: 0, interested: 0 };
        return {
            id: p.id,
            title: p.title,
            date: p.date,
            creatorId: p.creatorId,
            creatorName: fullName(creators.get(p.creatorId)),
            goingCount: counts.going,
            interestedCount: counts.interested,
            capacity: p.capacity ?? null,
            cancelled: Boolean(p.cancelledAt),
            feedPinned: Boolean(p.feedPinnedAt),
            communityId: p.communityId ?? null,
            communityName: p.communityId ? communityName.get(p.communityId) ?? null : null,
        };
    });
    if (!includeCancelled)
        rows = rows.filter((r) => !r.cancelled);
    if (q) {
        rows = rows.filter((r) => r.title.toLowerCase().includes(q) || r.creatorName.toLowerCase().includes(q));
    }
    rows.sort((a, b) => {
        if (a.feedPinned !== b.feedPinned)
            return a.feedPinned ? -1 : 1;
        return a.date < b.date ? 1 : -1;
    });
    res.json({ plans: rows.slice(0, 200) });
});
// POST /api/admin/plans/:id/pin { pinned } — keep a plan at the top of the feed.
adminRouter.post("/plans/:id/pin", (req, res) => {
    const plan = store.findPlanById(String(req.params.id));
    if (!plan) {
        res.status(404).json({ error: "Plan not found" });
        return;
    }
    const pinned = req.body?.pinned !== false;
    store.updatePlan(plan.id, { feedPinnedAt: pinned ? new Date().toISOString() : null });
    store.log("plan_feed_pinned", { planId: plan.id, pinned });
    res.json({ ok: true, feedPinned: pinned });
});
// GET /api/admin/plans/:id — plan detail + full participant roster.
adminRouter.get("/plans/:id", async (req, res) => {
    const plan = store.findPlanById(String(req.params.id));
    if (!plan) {
        res.status(404).json({ error: "Plan not found" });
        return;
    }
    const parts = store.listParticipationsForPlan(plan.id);
    const coHostIds = plan.coHostIds ?? [];
    const users = await findUsersByIds(Array.from(new Set([plan.creatorId, ...coHostIds, ...parts.map((p) => p.userId)])));
    const participants = parts
        .map((p) => ({
        userId: p.userId,
        name: fullName(users.get(p.userId)),
        phoneNumber: users.get(p.userId)?.phoneNumber ?? null,
        state: p.state,
        isHost: p.userId === plan.creatorId,
        isCoHost: coHostIds.includes(p.userId),
        createdAt: p.createdAt ?? p.updatedAt,
    }))
        .sort((a, b) => {
        if (a.isHost !== b.isHost)
            return a.isHost ? -1 : 1;
        if (a.state !== b.state)
            return a.state === "going" ? -1 : 1;
        return a.name.localeCompare(b.name);
    });
    res.json({
        plan: {
            id: plan.id,
            title: plan.title,
            description: plan.description ?? "",
            date: plan.date,
            time: plan.time,
            locationName: plan.location?.name ?? "",
            creatorId: plan.creatorId,
            creatorName: fullName(users.get(plan.creatorId)),
            capacity: plan.capacity ?? null,
            joinType: plan.joinType ?? "open",
            markedFull: plan.markedFull === true,
            cancelled: Boolean(plan.cancelledAt),
            cancelledAt: plan.cancelledAt ?? null,
            communityId: plan.communityId ?? null,
        },
        participants,
    });
});
// POST /api/admin/plans/:id/participants { user, state? } — manually add a user
// (by id or phone). Bypasses capacity and approval, wires them into the group
// chat, and notifies them.
adminRouter.post("/plans/:id/participants", async (req, res) => {
    const plan = store.findPlanById(String(req.params.id));
    if (!plan) {
        res.status(404).json({ error: "Plan not found" });
        return;
    }
    const lookup = String(req.body?.user ?? "");
    const state = req.body?.state === "interested" ? "interested" : "going";
    if (!lookup.trim()) {
        res.status(400).json({ error: "Provide a user id or phone number." });
        return;
    }
    const user = await resolveUserLookup(lookup);
    if (!user) {
        res.status(404).json({ error: "No user found for that id or phone." });
        return;
    }
    const already = store.findParticipation(plan.id, user.id);
    store.upsertParticipation(plan.id, user.id, state);
    if (state === "going" && planChatOn(plan)) {
        store.ensureGroupConversation(plan.id, [plan.creatorId, user.id]);
    }
    const shouldNotify = user.id !== plan.creatorId && !plan.cancelledAt;
    if (shouldNotify) {
        await emit({
            userId: user.id,
            kind: "planInvite",
            body: `You were added to "${plan.title}"`,
            planId: plan.id,
            dedupKey: `adminAdd:${plan.id}:${user.id}:${new Date().toISOString()}`,
        });
    }
    store.log("admin_plan_participant_added", {
        planId: plan.id,
        userId: user.id,
        state,
        by: req.userId ?? "admin",
        wasPresent: Boolean(already),
    });
    res.json({ ok: true, userId: user.id, name: fullName(user), state, notified: shouldNotify });
});
// DELETE /api/admin/plans/:id/participants/:userId — remove a participant.
adminRouter.delete("/plans/:id/participants/:userId", (req, res) => {
    const plan = store.findPlanById(String(req.params.id));
    if (!plan) {
        res.status(404).json({ error: "Plan not found" });
        return;
    }
    const userId = String(req.params.userId);
    if (userId === plan.creatorId) {
        res.status(400).json({ error: "Can't remove the host — cancel the plan instead." });
        return;
    }
    if (!store.findParticipation(plan.id, userId)) {
        res.status(404).json({ error: "That user isn't on this plan." });
        return;
    }
    store.deleteParticipation(plan.id, userId);
    store.log("admin_plan_participant_removed", {
        planId: plan.id,
        userId,
        by: req.userId ?? "admin",
    });
    res.json({ ok: true });
});
// PATCH /api/admin/plans/:id — edit the core details.
adminRouter.patch("/plans/:id", (req, res) => {
    const plan = store.findPlanById(String(req.params.id));
    if (!plan) {
        res.status(404).json({ error: "Plan not found" });
        return;
    }
    const body = (req.body ?? {});
    const patch = {};
    if (typeof body.title === "string" && body.title.trim()) {
        const nextDescription = typeof body.description === "string" ? body.description : plan.description;
        const limited = limitPlanTitle(body.title, nextDescription);
        patch.title = limited.title;
        patch.description = limited.description;
    }
    else if (typeof body.description === "string") {
        patch.description = body.description.slice(0, MAX_PLAN_DESCRIPTION_LEN);
    }
    if (typeof body.date === "string" && body.date.trim())
        patch.date = body.date.trim();
    if (typeof body.time === "string" && body.time.trim())
        patch.time = body.time.trim();
    if (typeof body.locationName === "string" && body.locationName.trim()) {
        patch.location = { ...plan.location, name: body.locationName.trim().slice(0, 160) };
    }
    if (body.capacity !== undefined) {
        if (body.capacity === null)
            patch.capacity = null;
        else if (typeof body.capacity === "number" && body.capacity > 0) {
            patch.capacity = Math.floor(body.capacity);
        }
    }
    if (body.joinType === "open" || body.joinType === "approve")
        patch.joinType = body.joinType;
    if (typeof body.markedFull === "boolean")
        patch.markedFull = body.markedFull;
    if (Object.keys(patch).length === 0) {
        res.status(400).json({ error: "Nothing to update." });
        return;
    }
    const updated = store.updatePlan(plan.id, patch);
    store.log("admin_plan_edited", {
        planId: plan.id,
        fields: Object.keys(patch),
        by: req.userId ?? "admin",
    });
    res.json({ ok: true, plan: updated });
});
// POST /api/admin/plans/:id/cancel — force-cancel and notify guests.
adminRouter.post("/plans/:id/cancel", async (req, res) => {
    const plan = store.findPlanById(String(req.params.id));
    if (!plan) {
        res.status(404).json({ error: "Plan not found" });
        return;
    }
    if (plan.cancelledAt) {
        res.json({ ok: true, alreadyCancelled: true });
        return;
    }
    const actorId = req.userId ?? "admin";
    store.updatePlan(plan.id, { cancelledAt: new Date().toISOString() });
    const recipientIds = Array.from(new Set(store
        .listParticipationsForPlan(plan.id)
        .filter((p) => p.state === "going" || p.state === "interested")
        .map((p) => p.userId)
        .filter((id) => id !== actorId)));
    for (const uid of recipientIds) {
        await emit({
            userId: uid,
            kind: "planCancellation",
            body: `"${plan.title}" was cancelled`,
            planId: plan.id,
            dedupKey: `planCancellation:${plan.id}:${uid}`,
        });
    }
    store.log("admin_plan_cancelled", { planId: plan.id, by: actorId, notified: recipientIds.length });
    res.json({ ok: true, notified: recipientIds.length });
});
// POST /api/admin/plans/:id/restore — clear a cancellation.
adminRouter.post("/plans/:id/restore", (req, res) => {
    const plan = store.findPlanById(String(req.params.id));
    if (!plan) {
        res.status(404).json({ error: "Plan not found" });
        return;
    }
    store.updatePlan(plan.id, { cancelledAt: null });
    store.log("admin_plan_restored", { planId: plan.id, by: req.userId ?? "admin" });
    res.json({ ok: true });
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
    }
    catch (err) {
        console.error("[admin] behavior agent failed", err);
        res.status(500).json({ error: "Behavior agent failed to run." });
    }
});
function isTestAccount(user) {
    return user.accountSource === "seed";
}
// DELETE /api/admin/users/:id — seed/demo accounts only. Real signups stay.
adminRouter.delete("/users/:id", async (req, res) => {
    const id = String(req.params.id);
    if (req.userId && req.userId === id) {
        res.status(400).json({ error: "You can't delete the account you're signed in with." });
        return;
    }
    const user = await findUserById(id);
    if (!user) {
        res.status(404).json({ error: "User not found" });
        return;
    }
    if (!isTestAccount(user)) {
        res.status(400).json({ error: "Only test accounts can be deleted from here." });
        return;
    }
    const ok = await deleteUser(id);
    if (!ok) {
        res.status(404).json({ error: "User not found" });
        return;
    }
    store.log("test_account_deleted", { userId: id });
    res.json({ ok: true });
});
// POST /api/admin/test-accounts/delete — remove every seed/demo account.
adminRouter.post("/test-accounts/delete", async (req, res) => {
    const users = await listAllUsers();
    const targets = users.filter((u) => isTestAccount(u) && u.id !== req.userId);
    let deleted = 0;
    for (const u of targets) {
        if (await deleteUser(u.id))
            deleted += 1;
    }
    store.log("test_accounts_deleted", { deleted });
    res.json({ deleted });
});
// ---- Event-card image library ----
// Admins curate the cover images used on event cards without a code deploy.
// File uploads go to Google Cloud Storage (when GCS_BUCKET is set); we store
// the resulting public URL. External URLs are stored as-is. When GCS isn't
// configured (local dev), uploads fall back to inline data URLs.
const MAX_CARD_IMAGE_BYTES = 1_500_000; // ~1.5MB — fallback inline cap.
/** Last-resort stand-ins, used only when GCS isn't configured (local dev). The
 *  real standard library lives in the bucket's defaults folder (see GCS_DEFAULTS_PREFIX). */
const DEFAULT_CARD_IMAGES = [
    { url: "https://images.unsplash.com/photo-1530103862676-de8c9debad1d?auto=format&fit=crop&w=800&q=60", label: "Celebration" },
    { url: "https://images.unsplash.com/photo-1414235077428-338989a2e8c0?auto=format&fit=crop&w=800&q=60", label: "Dinner" },
    { url: "https://images.unsplash.com/photo-1492684223066-81342ee5ff30?auto=format&fit=crop&w=800&q=60", label: "Party" },
    { url: "https://images.unsplash.com/photo-1517457373958-b7bdd4587205?auto=format&fit=crop&w=800&q=60", label: "Gathering" },
];
function parseCategory(raw) {
    if (typeof raw !== "string")
        return undefined;
    const v = raw.trim().slice(0, 40);
    return v || undefined;
}
adminRouter.get("/card-images", async (_req, res) => {
    let catalog = [];
    try {
        catalog = await buildCoverCatalog();
    }
    catch (err) {
        console.error("[admin] cover catalog failed", err);
    }
    res.json({
        catalog,
        gcsConfigured: isGcsConfigured(),
    });
});
// Add by external URL (stored as-is — already hosted elsewhere).
adminRouter.post("/card-images", (req, res) => {
    const body = (req.body ?? {});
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
    const body = (req.body ?? {});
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
        }
        catch (err) {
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
    const body = (req.body ?? {});
    const patch = {};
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
    let defaults = DEFAULT_CARD_IMAGES;
    if (isGcsConfigured()) {
        try {
            const fromBucket = await listDefaultCatalog();
            if (fromBucket.length > 0) {
                defaults = fromBucket.flatMap((c) => c.images.map((img) => ({ url: img.url, label: img.label, category: img.category })));
            }
        }
        catch (err) {
            console.error("[admin] listing default card images from GCS failed", err);
            res.status(502).json({ error: "Could not read the defaults folder from storage — check GCS config / permissions." });
            return;
        }
    }
    const existing = new Set(store.listCardImages().map((c) => c.url));
    const added = [];
    for (const def of defaults) {
        if (existing.has(def.url))
            continue;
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
    const filtered = status === "all"
        ? all
        : status === "founding"
            ? all.filter((c) => c.isFounding)
            : all.filter((c) => c.creationStatus === status);
    if (status === "founding") {
        filtered.sort((a, b) => {
            const hiddenRank = (c) => (c.hiddenAt ? 1 : 0);
            const byHidden = hiddenRank(a) - hiddenRank(b);
            if (byHidden !== 0)
                return byHidden;
            return a.name.localeCompare(b.name);
        });
    }
    else {
        filtered.sort((a, b) => a.submittedAt.localeCompare(b.submittedAt));
    }
    const byUser = usersById();
    const rows = filtered.map((c) => {
        const organizer = byUser.get(c.organizerId);
        return {
            id: c.id,
            name: c.name,
            description: c.description,
            category: communityCategoriesOf(c)[0],
            categories: communityCategoriesOf(c),
            organizer: organizer
                ? { id: organizer.id, firstName: organizer.firstName, lastName: organizer.lastName ?? "" }
                : { id: c.organizerId, firstName: "Unknown", lastName: "" },
            memberCount: c.memberCount,
            isFounding: c.isFounding,
            hiddenAt: c.hiddenAt ?? null,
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
    const note = typeof req.body?.note === "string" && req.body.note.trim()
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
function requireCommunity(id, res) {
    const community = store.findCommunityById(id);
    if (!community) {
        res.status(404).json({ error: "Community not found" });
        return;
    }
    return community;
}
// POST /api/admin/communities/:id/hide — take a community off the app. Data stays.
adminRouter.post("/communities/:id/hide", (req, res) => {
    const community = requireCommunity(String(req.params.id), res);
    if (!community)
        return;
    const hiddenAt = new Date().toISOString();
    store.updateCommunity(community.id, { hiddenAt });
    store.log("community_hidden", { communityId: community.id, by: req.userId ?? "admin" });
    res.json({ ok: true, hiddenAt });
});
// POST /api/admin/communities/:id/show — put a hidden community back.
adminRouter.post("/communities/:id/show", (req, res) => {
    const community = requireCommunity(String(req.params.id), res);
    if (!community)
        return;
    store.updateCommunity(community.id, { hiddenAt: null });
    store.log("community_shown", { communityId: community.id, by: req.userId ?? "admin" });
    res.json({ ok: true, hiddenAt: null });
});
// DELETE /api/admin/communities/:id — permanently remove a community.
adminRouter.delete("/communities/:id", async (req, res) => {
    const community = requireCommunity(String(req.params.id), res);
    if (!community)
        return;
    const name = community.name;
    const communityId = community.id;
    const actorId = req.userId ?? "admin";
    const result = store.deleteCommunity(communityId);
    if (!result) {
        res.status(404).json({ error: "Community not found" });
        return;
    }
    for (const planId of result.cancelledPlanIds) {
        const plan = store.findPlanById(planId);
        if (!plan)
            continue;
        const participants = store.listParticipationsForPlan(planId);
        const recipientIds = Array.from(new Set(participants
            .filter((p) => p.state === "going" || p.state === "interested")
            .map((p) => p.userId)
            .filter((id) => id !== actorId)));
        for (const uid of recipientIds) {
            await emit({
                userId: uid,
                kind: "planCancellation",
                body: `"${plan.title}" was cancelled — ${name} was deleted`,
                planId: plan.id,
                dedupKey: `planCancellation:${plan.id}:${uid}`,
            });
        }
    }
    store.log("community_deleted", {
        communityId,
        by: actorId,
        cancelledPlans: result.cancelledPlanIds.length,
        founding: community.isFounding,
    });
    res.json({ ok: true });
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
        organizer = users.find((u) => u.phoneNumber === organizerLookup || u.phoneNumber === `+${organizerLookup.replace(/\D/g, "")}`);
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
        coverImage: typeof req.body?.coverImage === "string" ? await maybeUploadToGcs(req.body.coverImage.slice(0, 2048), "community-covers") : null,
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
const REPORT_REASON_LABELS = {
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
function helpTicketAdminDTO(ticket, user) {
    return {
        id: ticket.id,
        section: ticket.section,
        sectionLabel: HELP_TICKET_SECTION_LABELS[ticket.section],
        body: ticket.body,
        status: ticket.status,
        reply: ticket.reply,
        createdAt: ticket.createdAt,
        repliedAt: ticket.repliedAt,
        user: user
            ? { id: user.id, firstName: user.firstName, lastName: user.lastName ?? "" }
            : { id: ticket.userId, firstName: "Member", lastName: "" },
    };
}
adminRouter.get("/help-tickets", async (_req, res) => {
    const rows = store.listHelpTickets().filter((t) => t.status !== "resolved");
    const tickets = await Promise.all(rows.map(async (ticket) => helpTicketAdminDTO(ticket, await findUserById(ticket.userId))));
    res.json({ tickets });
});
adminRouter.post("/help-tickets/:id/reply", async (req, res) => {
    const reply = typeof req.body?.reply === "string" ? req.body.reply.trim().slice(0, 2000) : "";
    if (!reply) {
        res.status(400).json({ error: "Write a reply" });
        return;
    }
    const ticket = store.replyToHelpTicket(String(req.params.id), reply);
    if (!ticket) {
        res.status(404).json({ error: "That request is already resolved or missing" });
        return;
    }
    await emit({
        userId: ticket.userId,
        kind: "helpReply",
        body: "Commons replied to your help request.",
        dedupKey: `helpReply:${ticket.id}:${ticket.repliedAt ?? ticket.id}`,
    });
    res.json({ ok: true, ticket: helpTicketAdminDTO(ticket, await findUserById(ticket.userId)) });
});
adminRouter.post("/help-tickets/:id/resolve", async (req, res) => {
    const ticket = store.resolveHelpTicket(String(req.params.id));
    if (!ticket) {
        res.status(404).json({ error: "That request is already resolved or missing" });
        return;
    }
    res.json({ ok: true, ticket: helpTicketAdminDTO(ticket, await findUserById(ticket.userId)) });
});
// POST /api/admin/backfill-images — migrate all base64 image fields in the
// in-memory store to GCS. Runs in the background; responds immediately with
// a 202 and streams progress to logs. Safe to call multiple times — GCS URLs
// pass through maybeUploadToGcs unchanged so already-migrated records are skipped.
adminRouter.post("/backfill-images", async (_req, res) => {
    if (!isGcsConfigured()) {
        res.status(503).json({ error: "GCS is not configured — set GCS_BUCKET and credentials." });
        return;
    }
    res.status(202).json({ ok: true, message: "Backfill started — watch server logs for progress." });
    void (async () => {
        const CONCURRENCY = 8;
        async function runPool(items, fn) {
            let next = 0;
            const worker = async () => {
                while (next < items.length) {
                    const item = items[next++];
                    await fn(item);
                }
            };
            await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, () => worker()));
        }
        console.log("[backfill] starting image migration to GCS…");
        let userAvatars = 0, userPhotos = 0, planFlyers = 0, communityCovers = 0, postImages = 0;
        // Query MongoDB directly — the in-memory store was loaded via slim hydrate
        // which excluded all image fields, so store.listUsers() etc. have no images.
        const userDocs = await UserModel.find({}).select("_id avatarPhotoDataUrl profilePhotos").lean();
        const withAvatar = userDocs.filter((u) => u.avatarPhotoDataUrl);
        console.log(`[backfill] user scan: ${userDocs.length} docs, ${withAvatar.length} with avatarPhotoDataUrl, sample="${String(withAvatar[0]?.avatarPhotoDataUrl ?? "").slice(0, 30)}"`);
        await runPool(userDocs, async (u) => {
            const uid = u._id.toString();
            const patch = {};
            if (typeof u.avatarPhotoDataUrl === "string" && u.avatarPhotoDataUrl.startsWith("data:image/")) {
                const url = await maybeUploadToGcs(u.avatarPhotoDataUrl, "avatars");
                if (url !== u.avatarPhotoDataUrl) {
                    patch.avatarPhotoDataUrl = url;
                    userAvatars++;
                }
            }
            if (Array.isArray(u.profilePhotos) && u.profilePhotos.some((p) => p.startsWith("data:image/"))) {
                const migrated = await Promise.all(u.profilePhotos.map((p) => maybeUploadToGcs(p, "profile-photos")));
                patch.profilePhotos = migrated;
                userPhotos += migrated.filter((p, i) => p !== u.profilePhotos[i]).length;
            }
            if (Object.keys(patch).length)
                await updateUser(uid, patch);
        });
        console.log(`[backfill] users done — ${userAvatars} avatars, ${userPhotos} profile photos migrated`);
        const planDocs = await PlanModel.find({}).select("_id flyerDataUrl flyerAttachmentDataUrl").lean();
        await runPool(planDocs, async (p) => {
            const pid = p._id.toString();
            const patch = {};
            if (typeof p.flyerDataUrl === "string" && p.flyerDataUrl.startsWith("data:image/")) {
                const url = await maybeUploadToGcs(p.flyerDataUrl, "plan-flyers");
                if (url !== p.flyerDataUrl) {
                    patch.flyerDataUrl = url;
                    planFlyers++;
                }
            }
            if (typeof p.flyerAttachmentDataUrl === "string" && p.flyerAttachmentDataUrl.startsWith("data:image/")) {
                const url = await maybeUploadToGcs(p.flyerAttachmentDataUrl, "plan-flyers");
                if (url !== p.flyerAttachmentDataUrl) {
                    patch.flyerAttachmentDataUrl = url;
                    planFlyers++;
                }
            }
            if (Object.keys(patch).length)
                store.updatePlan(pid, patch);
        });
        console.log(`[backfill] plans done — ${planFlyers} flyer fields migrated`);
        const communityDocs = await CommunityModel.find({}).select("_id coverImage").lean();
        await runPool(communityDocs, async (c) => {
            if (typeof c.coverImage === "string" && c.coverImage.startsWith("data:image/")) {
                const url = await maybeUploadToGcs(c.coverImage, "community-covers");
                if (url !== c.coverImage) {
                    store.updateCommunity(c._id.toString(), { coverImage: url });
                    communityCovers++;
                }
            }
        });
        console.log(`[backfill] communities done — ${communityCovers} covers migrated`);
        const postDocs = await CommunityPostModel.find({}).select("_id image").lean();
        await runPool(postDocs, async (post) => {
            if (typeof post.image === "string" && post.image.startsWith("data:image/")) {
                const url = await maybeUploadToGcs(post.image, "community-posts");
                if (url !== post.image) {
                    store.updateCommunityPost(post._id.toString(), { image: url });
                    postImages++;
                }
            }
        });
        console.log(`[backfill] posts done — ${postImages} post images migrated`);
        console.log(`[backfill] complete — ${userAvatars + userPhotos + planFlyers + communityCovers + postImages} total images migrated to GCS`);
    })();
});
// POST /api/admin/broadcast — push a custom message to all users who have push enabled.
adminRouter.post("/broadcast", async (req, res) => {
    const body = typeof req.body?.body === "string" ? req.body.body.trim() : "";
    if (!body) {
        res.status(400).json({ error: "body is required" });
        return;
    }
    const users = await listAllUsers();
    const eligible = users.filter((u) => u.notificationPrefs?.pushEnabled !== false);
    res.json({ ok: true, sending: eligible.length });
    for (const user of eligible) {
        void sendPushToUser(user.id, { title: "Commons", body, data: { kind: "adminBroadcast" } }).catch((err) => console.error("[broadcast] push failed for", user.id, err instanceof Error ? err.message : err));
    }
});
export { adminRouter };
