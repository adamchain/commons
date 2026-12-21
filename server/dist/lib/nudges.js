import { calendarDayFromIso, calendarDayInPlanZone, datedPlanIsPast, planHasEnded, planStartTimestamp, thisWeekEndDay, weekdayHourInPlanZone, } from "./planTime.js";
import { demoPlanHiddenFrom } from "./feedScope.js";
import { store } from "../store.js";
import { emit } from "./notify.js";
import { evictInterestedFromClosedPlans } from "./planFull.js";
const REMINDER_SENT = new Set();
let lastWeekendNudgeDay = null;
let lastMondayRoundupDay = null;
function upcomingNearbyPlans(horizonDays) {
    const today = calendarDayInPlanZone();
    const horizonDay = addCalendarDays(today, horizonDays);
    return store
        .listPlans()
        .filter((p) => {
        const day = p.date.slice(0, 10);
        return (day >= today &&
            day <= horizonDay &&
            !planHasEnded(p) &&
            !demoPlanHiddenFrom(p, null));
    })
        .slice(0, 4);
}
async function sendNearbyDigest(opts) {
    const upcoming = upcomingNearbyPlans(opts.horizonDays);
    if (upcoming.length === 0)
        return true;
    const lines = upcoming.map((p) => `• ${p.title}`).join("\n");
    const seen = new Set();
    for (const u of store.listUsers()) {
        if (seen.has(u.id))
            continue;
        const hoods = u.neighborhoodIds?.length ? u.neighborhoodIds : u.neighborhoodId ? [u.neighborhoodId] : [];
        if (hoods.length === 0)
            continue;
        const set = new Set(hoods);
        const near = upcoming.some((p) => set.has(p.neighborhoodId));
        if (!near)
            continue;
        seen.add(u.id);
        store.log(opts.logEvent, { userId: u.id });
        await emit({
            userId: u.id,
            kind: "weeklyFridayDigest",
            body: `${opts.headline}\n${lines}`,
            planIds: upcoming.map((p) => p.id),
            dedupKey: `${opts.dedupPrefix}:${opts.dayKey}:${u.id}`,
        });
        if (seen.size >= 80)
            break;
    }
    return true;
}
/** Thursday / Friday: highlight a few upcoming plans in the user’s hoods (best-effort). */
export async function runWeekendNudgeIfWeekendEve() {
    const when = weekdayHourInPlanZone(new Date().toISOString());
    if (!when || (when.weekday !== 4 && when.weekday !== 5))
        return;
    const dayKey = calendarDayInPlanZone();
    if (lastWeekendNudgeDay === dayKey)
        return;
    await sendNearbyDigest({
        dayKey,
        headline: "This week in Philly",
        logEvent: "nudge_weekend_sent",
        dedupPrefix: "weeklyFridayDigest",
        horizonDays: 4,
    });
    lastWeekendNudgeDay = dayKey;
}
/** Monday: a roundup of plans coming up this week. */
export async function runMondayRoundupIfMonday() {
    const when = weekdayHourInPlanZone(new Date().toISOString());
    if (!when || when.weekday !== 1)
        return;
    const dayKey = calendarDayInPlanZone();
    if (lastMondayRoundupDay === dayKey)
        return;
    await sendNearbyDigest({
        dayKey,
        headline: "Monday roundup",
        logEvent: "nudge_monday_roundup_sent",
        dedupPrefix: "mondayRoundup",
        horizonDays: 7,
    });
    lastMondayRoundupDay = dayKey;
}
/** ~2 hours before start — one in-app reminder per user per plan. */
export async function runPlanReminders() {
    const now = Date.now();
    const windowStart = now + 115 * 60 * 1000;
    const windowEnd = now + 125 * 60 * 1000;
    for (const plan of store.listPlans()) {
        if (plan.isFlexibleTime && !plan.time)
            continue;
        const start = planStartTimestamp(plan);
        if (start < windowStart || start > windowEnd)
            continue;
        if (planHasEnded(plan))
            continue;
        const going = store
            .listParticipationsForPlan(plan.id)
            .filter((p) => p.state === "going")
            .map((p) => p.userId);
        const userIds = Array.from(new Set([...going, plan.creatorId]));
        for (const uid of userIds) {
            const key = `${plan.id}:${uid}`;
            if (REMINDER_SENT.has(key))
                continue;
            REMINDER_SENT.add(key);
            await emit({
                userId: uid,
                kind: "planInTwoHours",
                body: `"${plan.title}" starts in ~2 hours at ${plan.location.name}`,
                planId: plan.id,
                dedupKey: `planInTwoHours:${plan.id}:${uid}`,
            });
        }
    }
}
/** ~24 hours before start — in-app notification only (SMS noise too high for tomorrow). */
const TOMORROW_NOTIFIED = new Set();
export async function runPlanTomorrowReminders() {
    const now = Date.now();
    const windowStart = now + 23.5 * 60 * 60 * 1000;
    const windowEnd = now + 24.5 * 60 * 60 * 1000;
    for (const plan of store.listPlans()) {
        if (plan.isFlexibleTime && !plan.time)
            continue;
        const start = planStartTimestamp(plan);
        if (start < windowStart || start > windowEnd)
            continue;
        if (planHasEnded(plan))
            continue;
        const going = store
            .listParticipationsForPlan(plan.id)
            .filter((p) => p.state === "going")
            .map((p) => p.userId);
        const userIds = Array.from(new Set([...going, plan.creatorId]));
        for (const uid of userIds) {
            const key = `${plan.id}:${uid}`;
            if (TOMORROW_NOTIFIED.has(key))
                continue;
            const created = await emit({
                userId: uid,
                kind: "planTomorrow",
                body: `"${plan.title}" is tomorrow at ${plan.location.name}`,
                planId: plan.id,
                dedupKey: `planTomorrow:${plan.id}:${uid}`,
            });
            if (created)
                TOMORROW_NOTIFIED.add(key);
        }
    }
}
/**
 * Day-of reminder — about 3 hours before the real start. Everyone Going + host.
 * An 8am ping used to fire for evening plans and read like the plan was soon.
 */
const DAY_OF_SENT = new Set();
export async function runDayOfReminders() {
    const now = Date.now();
    for (const plan of store.listPlans()) {
        if (plan.cancelledAt)
            continue;
        if (plan.isFlexibleTime && !plan.time)
            continue;
        if (planHasEnded(plan))
            continue;
        const start = planStartTimestamp(plan);
        const hoursUntil = (start - now) / (60 * 60 * 1000);
        if (hoursUntil < 2.85 || hoursUntil > 3.15)
            continue;
        const going = store
            .listParticipationsForPlan(plan.id)
            .filter((p) => p.state === "going")
            .map((p) => p.userId);
        const userIds = Array.from(new Set([...going, plan.creatorId]));
        // +1 so the count reads as "everyone going" (participants + host) rather
        // than excluding the host from their own headcount.
        const goingCount = new Set([...going, plan.creatorId]).size;
        const timeLabel = plan.time?.trim() ? plan.time : "flexible time";
        const venue = plan.location?.name?.trim();
        const whenWhere = venue ? `${plan.title}, ${timeLabel} at ${venue}` : `${plan.title}, ${timeLabel}`;
        const body = `Today's the day — ${whenWhere}. ${goingCount} going!`;
        for (const uid of userIds) {
            const key = `dayof:${plan.id}:${uid}`;
            if (DAY_OF_SENT.has(key))
                continue;
            const created = await emit({
                userId: uid,
                kind: "planDayOf",
                body,
                planId: plan.id,
                dedupKey: `planDayOf:${plan.id}:${uid}`,
            });
            if (created)
                DAY_OF_SENT.add(key);
        }
    }
}
/**
 * Day before, for people who tapped Interested. Fires once the plan is about
 * 24 hours out, and still catches it if the server was down for that exact
 * hour. One ping per person per plan. The morning-of note is separate.
 */
const INTERESTED_NUDGE_SENT = new Set();
export async function runInterestedNudges() {
    const now = Date.now();
    for (const plan of store.listPlans()) {
        if (plan.cancelledAt)
            continue;
        if (plan.isFlexibleDate || plan.isThisWeek)
            continue;
        if (plan.isFlexibleTime && !plan.time)
            continue;
        if (planHasEnded(plan))
            continue;
        if (planIsFull(plan))
            continue;
        const start = planStartTimestamp(plan);
        const hoursUntil = (start - now) / (60 * 60 * 1000);
        if (!Number.isFinite(hoursUntil) || hoursUntil < 18 || hoursUntil > 24)
            continue;
        const interested = store
            .listParticipationsForPlan(plan.id)
            .filter((p) => p.state === "interested" && p.userId !== plan.creatorId);
        const venue = plan.location?.name?.trim();
        const body = venue
            ? `Want to join? "${plan.title}" is tomorrow at ${venue}.`
            : `Want to join? "${plan.title}" is tomorrow.`;
        for (const row of interested) {
            const key = `${plan.id}:${row.userId}`;
            if (INTERESTED_NUDGE_SENT.has(key))
                continue;
            const created = await emit({
                userId: row.userId,
                kind: "interestedNudge",
                body,
                planId: plan.id,
                dedupKey: `interestedNudge:${plan.id}:${row.userId}`,
            });
            if (created)
                INTERESTED_NUDGE_SENT.add(key);
        }
    }
}
function hourInPlanZone(now = new Date()) {
    const hour = new Intl.DateTimeFormat("en-US", {
        timeZone: "America/New_York",
        hourCycle: "h23",
        hour: "2-digit",
    }).format(now);
    const n = Number(hour);
    return n === 24 ? 0 : n;
}
/**
 * Day-of, for people who tapped Interested but haven't joined. Asks them
 * whether they want to go. Morning of the plan, or earlier when it starts
 * before the morning window. One ping per person per plan.
 */
export async function runInterestedDayOfNudges() {
    const now = Date.now();
    const today = calendarDayInPlanZone();
    const hour = hourInPlanZone();
    for (const plan of store.listPlans()) {
        if (plan.cancelledAt)
            continue;
        if (plan.isFlexibleDate || plan.isThisWeek)
            continue;
        if (plan.date.slice(0, 10) !== today)
            continue;
        if (planHasEnded(plan))
            continue;
        const start = planStartTimestamp(plan);
        const hoursUntil = (start - now) / (60 * 60 * 1000);
        if (!Number.isFinite(hoursUntil) || hoursUntil <= 0)
            continue;
        const morningOpen = hour >= 9;
        const startingSoon = hoursUntil <= 3;
        if (!morningOpen && !startingSoon)
            continue;
        if (planIsFull(plan))
            continue;
        const interested = store
            .listParticipationsForPlan(plan.id)
            .filter((p) => p.state === "interested" && p.userId !== plan.creatorId);
        const venue = plan.location?.name?.trim();
        const body = venue
            ? `Want to join? "${plan.title}" is today at ${venue}.`
            : `Want to join? "${plan.title}" is today.`;
        for (const row of interested) {
            await emit({
                userId: row.userId,
                kind: "interestedNudge",
                body,
                planId: plan.id,
                dedupKey: `interestedDayOf:${plan.id}:${row.userId}`,
            });
        }
    }
}
/**
 * Host opted in: if the plan is still at capacity, Interested people hear
 * 48h and 24h before start that no spot opened up.
 */
const FULL_INTERESTED_BODY = "Unfortunately, no spots opened up for this one! Keep an eye out on the feed for the next plan!";
function planIsFull(plan) {
    const cap = plan.capacity;
    if (cap == null || !Number.isFinite(cap) || cap < 1)
        return false;
    const going = store.listParticipationsForPlan(plan.id).filter((p) => p.state === "going").length;
    return going >= cap;
}
export async function runFullInterestedNotices() {
    const now = Date.now();
    const windows = [
        { label: "48", hours: 48 },
        { label: "24", hours: 24 },
    ];
    for (const plan of store.listPlans()) {
        if (!plan.notifyInterestedWhenFull)
            continue;
        if (plan.cancelledAt)
            continue;
        if (plan.isFlexibleDate || plan.isThisWeek)
            continue;
        if (plan.isFlexibleTime || !plan.time?.trim())
            continue;
        if (planHasEnded(plan))
            continue;
        if (!planIsFull(plan))
            continue;
        const start = planStartTimestamp(plan);
        const hoursUntil = (start - now) / (60 * 60 * 1000);
        const hit = windows.find((w) => hoursUntil >= w.hours - 0.5 && hoursUntil <= w.hours + 0.5);
        if (!hit)
            continue;
        const interested = store
            .listParticipationsForPlan(plan.id)
            .filter((p) => p.state === "interested" && p.userId !== plan.creatorId);
        for (const row of interested) {
            await emit({
                userId: row.userId,
                kind: "planFullInterested",
                body: FULL_INTERESTED_BODY,
                planId: plan.id,
                dedupKey: `planFullInterested:${hit.label}:${plan.id}:${row.userId}`,
            });
        }
    }
}
function addCalendarDays(iso, days) {
    const [y, m, d] = iso.split("-").map(Number);
    const dt = new Date(Date.UTC(y || 1970, (m || 1) - 1, d || 1));
    dt.setUTCDate(dt.getUTCDate() + days);
    return dt.toISOString().slice(0, 10);
}
function daysAfter(fromDay, toDay) {
    const start = Date.parse(`${fromDay}T00:00:00Z`);
    const end = Date.parse(`${toDay}T00:00:00Z`);
    if (!Number.isFinite(start) || !Number.isFinite(end))
        return 0;
    return Math.round((end - start) / (24 * 60 * 60 * 1000));
}
/**
 * Day the "did it happen" question is about.
 * Anytime plans have no event day — a join or a co-host is not one.
 * This-week plans wait until that Saturday, not the day they were posted.
 */
function didHappenAnchorDay(plan) {
    if (plan.isFlexibleDate && !plan.lockedAt)
        return null;
    if (plan.isThisWeek && !plan.lockedAt) {
        const end = thisWeekEndDay(plan);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(end) || end.startsWith("2099"))
            return null;
        return end;
    }
    if (!planHasEnded(plan))
        return null;
    const day = plan.date.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day.startsWith("2099"))
        return null;
    const posted = calendarDayFromIso(plan.createdAt);
    if (posted && day < posted)
        return null;
    return day;
}
/**
 * "Did this happen?" the morning after a real event day.
 * Anytime and this-week plans are not asked while that window is still open.
 * Asks once, and catches plans whose morning was in the last 120 days.
 */
export async function runDidThisHappenPrompts() {
    const now = new Date();
    const today = calendarDayInPlanZone(now);
    const hour = weekdayHourInPlanZone(now.toISOString())?.hour ?? 0;
    for (const plan of store.listPlans()) {
        if (plan.cancelledAt || plan.expiredAt || plan.happenedOutcome)
            continue;
        const anchor = didHappenAnchorDay(plan);
        if (!anchor)
            continue;
        const promptDay = addCalendarDays(anchor, 1);
        if (today < promptDay)
            continue;
        if (today === promptDay && hour < 8)
            continue;
        if (daysAfter(promptDay, today) > 120)
            continue;
        await emit({
            userId: plan.creatorId,
            kind: "didThisHappen",
            body: `Did "${plan.title}" happen?`,
            planId: plan.id,
            dedupKey: `didThisHappen:${plan.id}`,
        });
    }
}
function lastActivityMs(plan) {
    const stamps = [plan.createdAt, plan.stillOnAt ?? ""];
    const conv = store.findGroupConversationByPlan(plan.id);
    if (conv?.lastMessageAt)
        stamps.push(conv.lastMessageAt);
    for (const row of store.listParticipationsForPlan(plan.id)) {
        if (row.updatedAt)
            stamps.push(row.updatedAt);
    }
    let max = 0;
    for (const stamp of stamps) {
        const n = Date.parse(stamp);
        if (Number.isFinite(n) && n > max)
            max = n;
    }
    return max;
}
/** Take a quiet plan off the feed and let everyone who was in it post it themselves. */
export async function expirePlanAndHandOff(plan, opts) {
    if (plan.expiredAt)
        return;
    if (plan.feedPinnedAt && !opts?.force)
        return;
    const expiredAt = new Date().toISOString();
    store.updatePlan(plan.id, { expiredAt });
    store.log("plan_expired", { planId: plan.id });
    const people = new Set([plan.creatorId]);
    for (const row of store.listParticipationsForPlan(plan.id)) {
        if (row.state === "going" || row.state === "interested")
            people.add(row.userId);
    }
    await Promise.all([...people].map((userId) => emit({
        userId,
        kind: "planHandoff",
        body: `"${plan.title}" has gone quiet. Post it yourself if you still want to do it.`,
        planId: plan.id,
        dedupKey: `planHandoff:${plan.id}:${userId}`,
    })));
}
const QUIET_ASK_MS = 7 * 24 * 60 * 60 * 1000;
const QUIET_EXPIRE_MS = 21 * 24 * 60 * 60 * 1000;
/**
 * "Still on?" after 7 quiet days. At 21 quiet days the plan leaves the feed
 * and the people in it can post it themselves. A future date is not expired
 * out from under the host. A plan whose date has already passed only gets
 * "Did it happen?" — never "Still on?" as well. Pinned plans stay up.
 */
export async function runQuietPlanLifecycle() {
    const now = Date.now();
    const today = calendarDayInPlanZone(new Date(now));
    for (const plan of store.listPlans()) {
        if (plan.cancelledAt || plan.expiredAt || plan.happenedOutcome || plan.feedPinnedAt)
            continue;
        if (datedPlanIsPast(plan))
            continue;
        const activity = lastActivityMs(plan);
        if (!activity)
            continue;
        const quietFor = now - activity;
        const day = plan.isThisWeek && !plan.lockedAt ? thisWeekEndDay(plan) : plan.date.slice(0, 10);
        const futureDated = !plan.isFlexibleDate &&
            /^\d{4}-\d{2}-\d{2}$/.test(day) &&
            !day.startsWith("2099") &&
            day >= today &&
            !planHasEnded(plan);
        // A copied chat or an old RSVP must not make a new plan look quiet.
        const postedAt = Date.parse(plan.createdAt);
        if (!Number.isFinite(postedAt) || now - postedAt < QUIET_ASK_MS)
            continue;
        if (quietFor >= QUIET_EXPIRE_MS && !futureDated) {
            await expirePlanAndHandOff(plan);
            continue;
        }
        if (futureDated || quietFor < QUIET_ASK_MS)
            continue;
        const stamp = plan.stillOnAt ?? "first";
        await emit({
            userId: plan.creatorId,
            kind: "planStillOn",
            body: `Still on for "${plan.title}"? It's been quiet.`,
            planId: plan.id,
            dedupKey: `planStillOn:${plan.id}:${stamp}`,
        });
    }
}
/**
 * Looking-For recovery is not scheduled. The group and solo nudges kept
 * inserting a second notification for a dedup key Mongo already stored.
 * Left in place so it can be turned back on once that write is idempotent.
 *
 *   • Group case (≥2 RSVPs, not locked 12h after the group formed): nudge
 *     everyone in the thread so someone steps up to lock it in.
 *   • Solo case (0 non-host RSVPs, 24h since the plan was posted): nudge the
 *     creator to share it or tweak the day before it goes stale.
 */
const LOOKING_FOR_RECOVERY_NOTIFIED = new Set();
const LOOKING_FOR_SOLO_NOTIFIED = new Set();
export async function runLookingForRecoveryNudges() {
    const now = Date.now();
    for (const plan of store.listPlans()) {
        if ((plan.planKind ?? "standard") !== "looking_for")
            continue;
        if (plan.lockedAt)
            continue;
        if (plan.cancelledAt)
            continue;
        if (planHasEnded(plan))
            continue;
        const parts = store
            .listParticipationsForPlan(plan.id)
            .filter((p) => p.state === "going" || p.state === "interested");
        const nonHostRsvps = parts.filter((p) => p.userId !== plan.creatorId);
        // Solo path: still zero non-host RSVPs 24h after posting.
        if (nonHostRsvps.length === 0) {
            const createdAt = Date.parse(plan.createdAt);
            if (Number.isFinite(createdAt) && now - createdAt >= 24 * 60 * 60 * 1000) {
                const key = `${plan.id}:${plan.creatorId}`;
                if (!LOOKING_FOR_SOLO_NOTIFIED.has(key)) {
                    const created = await emit({
                        userId: plan.creatorId,
                        kind: "lookingForRecovery",
                        body: `"${plan.title}" has been quiet — want to invite someone or tweak the day?`,
                        planId: plan.id,
                        dedupKey: `lookingForRecoverySolo:${plan.id}:${plan.creatorId}`,
                    });
                    if (created)
                        LOOKING_FOR_SOLO_NOTIFIED.add(key);
                }
            }
            continue;
        }
        // Group path: ≥2 RSVPs (host included), 12h since the group formed.
        if (parts.length < 2)
            continue;
        const sorted = parts
            .map((p) => Date.parse(p.updatedAt))
            .filter((n) => Number.isFinite(n))
            .sort((a, b) => a - b);
        const groupFormedAt = sorted[1];
        if (groupFormedAt === undefined)
            continue;
        if (now - groupFormedAt < 12 * 60 * 60 * 1000)
            continue;
        const recipientIds = Array.from(new Set([plan.creatorId, ...parts.map((p) => p.userId)]));
        for (const uid of recipientIds) {
            const key = `${plan.id}:${uid}`;
            if (LOOKING_FOR_RECOVERY_NOTIFIED.has(key))
                continue;
            const created = await emit({
                userId: uid,
                kind: "lookingForRecovery",
                body: `"${plan.title}" has a group but no plan yet — want to lock it in?`,
                planId: plan.id,
                dedupKey: `lookingForRecovery:${plan.id}:${uid}`,
            });
            if (created)
                LOOKING_FOR_RECOVERY_NOTIFIED.add(key);
        }
    }
}
export function startNudgeSchedulers(opts) {
    const tick = () => {
        void runPlanReminders().catch((e) => console.error(e));
        void runPlanTomorrowReminders().catch((e) => console.error(e));
        void runDayOfReminders().catch((e) => console.error(e));
        void runInterestedNudges().catch((e) => console.error(e));
        void runInterestedDayOfNudges().catch((e) => console.error(e));
        void evictInterestedFromClosedPlans().catch((e) => console.error(e));
        // The old 48h/24h "still full" notes stay off. Fullness removes people immediately.
        void runDidThisHappenPrompts().catch((e) => console.error(e));
        void runQuietPlanLifecycle().catch((e) => console.error(e));
        void runWeekendNudgeIfWeekendEve().catch((e) => console.error(e));
        void runMondayRoundupIfMonday().catch((e) => console.error(e));
        // Looking-for recovery stays off. It retried the same dedup key every tick
        // and Mongo rejected the extra notification row.
    };
    setInterval(tick, 5 * 60 * 1000);
    const deferMs = opts?.deferMs ?? 0;
    if (deferMs > 0) {
        const timer = setTimeout(() => void tick(), deferMs);
        timer.unref?.();
    }
    else {
        void tick();
    }
}
