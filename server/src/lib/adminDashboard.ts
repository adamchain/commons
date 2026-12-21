// Founder admin metrics. Seed/demo accounts are left out of every rate so the
// glance reflects people who signed up through Verify. External systems we
// don't record (App Store downloads, the Google Form waitlist, Sentry) are
// returned as unavailable rather than filled in.

import twilio from "twilio";
import { isMongoConnected } from "./db.js";
import { planPoint } from "./geo.js";
import { planEndTimestamp, planHasEnded, planStartTimestamp, weekdayHourInPlanZone } from "./planTime.js";
import { LogModel } from "../models/index.js";
import { store, type AdminDashboardView, type PlanRecord, type UserRecord } from "../store.js";
import { AGE_RANGE_LABELS, type AgeRange } from "../types/shared.js";
import { findUserById, listAllUsers } from "../userRepo.js";

const TZ = "America/New_York";
/** Launch day. Dashboard counts ignore anything earlier than this New York date. */
export const ADMIN_DATA_START = "2026-10-01";

export type { AdminDashboardView };

export interface ResolvedDashboardView {
  from: string;
  to: string;
  communityId: string | null;
  neighborhoodId: string | null;
  includeSeed: boolean;
  preset: AdminDashboardView["preset"];
  rangeDays: string[];
  prevDays: string[];
  compareLabel: string;
  today: string;
}
const BETA_FORM =
  "https://docs.google.com/forms/u/0/d/e/1FAIpQLSfiQUov1e2K9wUlgvIR26Qxnm9MPhQ88MHgophxKS4AClZwZQ/viewform";
const WAITLIST_FORM = "https://forms.gle/GxVDLYj74rvXtGYb9";

export interface DashboardDelta {
  value: number | null;
  previous: number | null;
  delta: number | null;
  spark: number[];
}

export interface AdminDashboard {
  generatedAt: string;
  updatedLabel: string;
  seedExcluded: number;
  view: {
    dataStart: string;
    today: string;
    from: string;
    to: string;
    communityId: string | null;
    neighborhoodId: string | null;
    includeSeed: boolean;
    preset: "since_launch" | "last_7" | "last_30" | "custom";
    rangeLabel: string;
    compareLabel: string;
    saved: AdminDashboardView | null;
    options: {
      communities: { id: string; name: string }[];
      neighborhoods: { id: string; name: string }[];
    };
  };
  viewer: { firstName: string; lastName: string; neighborhoodName: string | null };
  overview: {
    rangeLabel: string;
    weekNumber: number | null;
    sinceLabel: string | null;
    plansCompleted: DashboardDelta;
    happened: { yes: number; no: number; rescheduled: number; unanswered: number };
    happenedPlans: { id: string; title: string; date: string; peopleAdded: number }[];
    networkAfterPlan: {
      people: number;
      adds: number;
      added: number;
      rows: { planId: string | null; planTitle: string | null; date: string; people: number }[];
    };
    avgPeople: DashboardDelta;
    zeroJoins: DashboardDelta;
    wau: DashboardDelta;
    funnel: {
      posted: number;
      joined: number;
      completed: number;
      postedToJoinedPct: number | null;
      joinedToCompletedPct: number | null;
      happenedPct: number | null;
      zeroJoins: number;
      shortNoticeZeroJoins: number;
    };
    alerts: { communityId: string; name: string; daysInactive: number }[];
    dau: {
      days: { date: string; count: number }[];
      yesterday: number;
      latestLabel: string;
      deltaPct: number | null;
      firstSignupDate: string | null;
    };
    activeCommunities: { id: string; name: string; initials: string; members: number; plans: number }[];
  };
  health: {
    repeatPosting: { ratePct: number | null; converted: number; eligible: number };
    retention: { weekStart: string; signups: number; retained: number; ratePct: number | null }[];
    communities: {
      activeCount: number;
      inactiveCount: number;
      rows: {
        id: string;
        name: string;
        initials: string;
        active: boolean;
        daysInactive: number | null;
        lastActivityAt: string | null;
      }[];
    };
    crossPollination: {
      multiCommunityPct: number | null;
      multiCommunityUsers: number;
      communityMembers: number;
      outsiderJoinPct: number | null;
      outsiderJoinUsers: number;
      communityPlanJoiners: number;
    };
    interestedToIn: { ratePct: number | null; interested: number; converted: number; windowDays: number };
    onboarding: { step: string; count: number; pct: number | null }[];
    notificationOpens: {
      sent: number;
      opened: number;
      openPct: number | null;
      byKind: { kind: string; sent: number; opened: number; openPct: number | null }[];
    };
  };
  acquisition: {
    codes: {
      kind: "creator" | "group_chat" | "community";
      label: string;
      code: string;
      ownerName: string;
      downloads: null;
      signups: number;
      activeAfter7d: number;
      conversionPct: number | null;
    }[];
    byType: { kind: "creator" | "group_chat" | "community"; label: string; signups: number }[];
    downloadsTracked: false;
    age: { label: string; count: number }[];
    neighborhoods: { name: string; count: number }[];
    signupCount: number;
    sources: { label: string; count: number }[];
    joined: { web: number; app: number; webThenApp: number; unknown: number };
    pixels: { meta: boolean; google: boolean; tiktok: boolean; capi: boolean };
    heardAbout: { label: string; count: number }[];
    waitlist: { available: false; reason: string; formUrl: string };
  };
  communities: {
    rows: {
      id: string;
      name: string;
      initials: string;
      isFounding: boolean;
      hidden: boolean;
      members: number;
      /** New members in the dashboard week. */
      joins: number;
      plans: number;
      slug: string | null;
      accessCode: string | null;
      bulletinPosts: number;
      activeMembers: number;
      lastActivityAt: string | null;
    }[];
  };
  operations: {
    feedback: {
      formUrl: string;
      trackedInApp: false;
      hostNotes: { id: string; thumb: "up" | "down"; note: string; createdAt: string; planTitle: string }[];
    };
    users: {
      id: string;
      firstName: string;
      lastName: string;
      phoneTail: string;
      neighborhoodName: string | null;
      seed: boolean;
      onboardingComplete: boolean;
      createdAt: string;
    }[];
    system: {
      dashboardMs: number;
      apiLatencyTracked: false;
      appLoadTracked: false;
      sentry: { connected: false; reason: string };
      twilio: {
        connected: boolean;
        messages: number | null;
        priceUsd: number | null;
        windowDays: number;
        error: string | null;
      };
      railway: { connected: boolean; environment: string | null; service: string | null };
      anthropic: { connected: boolean };
    };
  };
}

function dayKey(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function dayKeyFromIso(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  return dayKey(new Date(t));
}

function addDays(iso: string, n: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, (m ?? 1) - 1, (d ?? 1) + n));
  return dt.toISOString().slice(0, 10);
}

function daysBetween(start: string, end: string): string[] {
  const out: string[] = [];
  for (let d = start; d <= end; d = addDays(d, 1)) out.push(d);
  return out;
}

function mondayOf(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, (m ?? 1) - 1, d ?? 1));
  const dow = dt.getUTCDay();
  const delta = dow === 0 ? -6 : 1 - dow;
  return addDays(iso, delta);
}

function inRange(day: string | null, start: string, end: string): boolean {
  return Boolean(day && day >= start && day <= end);
}

function pct(num: number, den: number): number | null {
  if (!den) return null;
  return Math.round((1000 * num) / den) / 10;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function isSeed(user: { accountSource?: string } | undefined): boolean {
  return user?.accountSource === "seed";
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "•";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase();
}

function prettyDay(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, (m ?? 1) - 1, d ?? 1));
  return dt.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

function prettyRange(start: string, end: string): string {
  if (start.slice(0, 7) === end.slice(0, 7)) {
    return `${prettyDay(start)} – ${Number(end.slice(8))}`;
  }
  return `${prettyDay(start)} – ${prettyDay(end)}`;
}

function isDay(value: string | null | undefined): value is string {
  return !!value && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

export function defaultAdminDashboardView(): AdminDashboardView {
  return {
    from: ADMIN_DATA_START,
    to: "today",
    preset: "since_launch",
    communityId: null,
    neighborhoodId: null,
    includeSeed: false,
  };
}

export function resolveAdminDashboardView(
  input: Partial<AdminDashboardView> | null | undefined,
  today: string,
): ResolvedDashboardView {
  const base = { ...defaultAdminDashboardView(), ...(input ?? {}) };
  const preset = input?.preset ?? (input?.from || input?.to ? "custom" : base.preset);
  let from = isDay(base.from) ? base.from : ADMIN_DATA_START;
  let to = base.to === "today" || !isDay(base.to) ? today : base.to;
  if (preset === "since_launch") {
    from = ADMIN_DATA_START;
    to = today;
  } else if (preset === "last_7") {
    from = addDays(today, -6);
    to = today;
  } else if (preset === "last_30") {
    from = addDays(today, -29);
    to = today;
  }
  if (from < ADMIN_DATA_START) from = ADMIN_DATA_START;
  if (to < ADMIN_DATA_START) to = ADMIN_DATA_START;
  if (to > today) to = today;
  if (from > to) from = to;
  const rangeDays = daysBetween(from, to);
  const span = rangeDays.length;
  const prevEnd = addDays(from, -1);
  const prevStartRaw = addDays(from, -span);
  const prevStart = prevStartRaw < ADMIN_DATA_START ? ADMIN_DATA_START : prevStartRaw;
  const prevDays = prevEnd >= ADMIN_DATA_START && prevStart <= prevEnd ? daysBetween(prevStart, prevEnd) : [];
  const compareLabel = prevDays.length === 0
    ? "before Oct 1 isn't included"
    : prevDays.length === 7 && span === 7
      ? "vs prior week"
      : `vs prior ${prevDays.length} day${prevDays.length === 1 ? "" : "s"}`;
  return {
    from,
    to,
    communityId: base.communityId || null,
    neighborhoodId: base.neighborhoodId || null,
    includeSeed: Boolean(base.includeSeed),
    preset,
    rangeDays,
    prevDays,
    compareLabel,
    today,
  };
}

export function sanitizeAdminDashboardView(body: unknown, today: string): AdminDashboardView {
  const raw = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const communityId = typeof raw.communityId === "string" ? raw.communityId : null;
  const neighborhoodId = typeof raw.neighborhoodId === "string" ? raw.neighborhoodId : null;
  const preset = raw.preset === "since_launch" || raw.preset === "last_7" || raw.preset === "last_30" || raw.preset === "custom"
    ? raw.preset
    : "custom";
  const resolved = resolveAdminDashboardView(
    {
      from: typeof raw.from === "string" ? raw.from : ADMIN_DATA_START,
      to: typeof raw.to === "string" ? raw.to : "today",
      preset,
      communityId,
      neighborhoodId,
      includeSeed: raw.includeSeed === true || raw.includeSeed === "1" || raw.includeSeed === "true",
    },
    today,
  );
  return {
    from: resolved.from,
    to: preset === "custom" ? resolved.to : "today",
    preset,
    communityId: resolved.communityId,
    neighborhoodId: resolved.neighborhoodId,
    includeSeed: resolved.includeSeed,
  };
}

function userInNeighborhood(user: UserRecord, neighborhoodId: string): boolean {
  if (user.neighborhoodId === neighborhoodId) return true;
  return (user.neighborhoodIds ?? []).includes(neighborhoodId);
}

function deltaOf(value: number | null, previous: number | null, spark: number[]): DashboardDelta {
  return {
    value,
    previous,
    delta: value === null || previous === null ? null : round1(value - previous),
    spark,
  };
}

interface Activity {
  /** day → user ids with any real action that day */
  byDay: Map<string, Set<string>>;
}

function touch(
  activity: Activity,
  iso: string | null | undefined,
  userId: string | null | undefined,
  seedIds: Set<string>,
  minDay = ADMIN_DATA_START,
  maxDay = "9999-99-99",
): void {
  if (!userId || seedIds.has(userId)) return;
  const day = dayKeyFromIso(iso);
  if (!day || day < minDay || day > maxDay) return;
  let set = activity.byDay.get(day);
  if (!set) {
    set = new Set();
    activity.byDay.set(day, set);
  }
  set.add(userId);
}

function usersOnDays(activity: Activity, days: string[]): Set<string> {
  const ids = new Set<string>();
  for (const day of days) {
    const set = activity.byDay.get(day);
    if (!set) continue;
    for (const id of set) ids.add(id);
  }
  return ids;
}

type PlanRsvp = { userId: string; state: string };

function goingCount(plan: PlanRecord, hostCounts: boolean, byPlan: Map<string, PlanRsvp[]>): number {
  const rows = (byPlan.get(plan.id) ?? []).filter((p) => p.state === "going");
  const ids = new Set(rows.map((p) => p.userId));
  if (hostCounts && !ids.has(plan.creatorId)) ids.add(plan.creatorId);
  return ids.size;
}

function hasJoin(plan: PlanRecord, seedIds: Set<string>, byPlan: Map<string, PlanRsvp[]>): boolean {
  return (byPlan.get(plan.id) ?? []).some(
    (p) =>
      p.userId !== plan.creatorId &&
      !seedIds.has(p.userId) &&
      (p.state === "going" || p.state === "interested"),
  );
}

function payloadField(payload: unknown, key: string): string | null {
  if (!payload || typeof payload !== "object") return null;
  const value = (payload as Record<string, unknown>)[key];
  return typeof value === "string" && value ? value : null;
}

type DashLog = { event: string; payload: unknown; createdAt: string };

/**
 * Activity only needs these events. plan_viewed is one row per plan open, so it is
 * aggregated to unique New York day + user instead of shipped to the server in full.
 * `untilIso` bounds the high-volume events; happened outcomes stay through now because
 * a host can answer after the selected range ends.
 */
async function loadLogs(sinceIso: string, untilIso: string): Promise<DashLog[]> {
  if (isMongoConnected()) {
    try {
      const outcomeSince = addDays(ADMIN_DATA_START, -1) + "T00:00:00.000Z";
      const [rows, views] = await Promise.all([
        LogModel.find({
          $or: [
            { event: "plan_happened_outcome", createdAt: { $gte: outcomeSince } },
            {
              event: { $in: ["participation_changed", "plan_approved"] },
              createdAt: { $gte: sinceIso, $lte: untilIso },
            },
          ],
        })
          .select({ event: 1, payload: 1, createdAt: 1, _id: 0 })
          .lean()
          .maxTimeMS(8000),
        LogModel.aggregate<{ _id: { day: string; userId: string } }>([
          { $match: { event: "plan_viewed", createdAt: { $gte: sinceIso, $lte: untilIso } } },
          {
            $group: {
              _id: {
                day: {
                  $dateToString: {
                    format: "%Y-%m-%d",
                    date: { $toDate: "$createdAt" },
                    timezone: TZ,
                  },
                },
                userId: "$payload.userId",
              },
            },
          },
        ]).option({ maxTimeMS: 8000 }),
      ]);
      const viewLogs: DashLog[] = [];
      for (const row of views) {
        const day = row._id?.day;
        const userId = row._id?.userId;
        if (!day || typeof userId !== "string" || !userId) continue;
        // 17:00 UTC is afternoon in New York year-round, so dayKey stays on `day`.
        viewLogs.push({ event: "plan_viewed", payload: { userId }, createdAt: `${day}T17:00:00.000Z` });
      }
      return [
        ...rows.map((r) => ({ event: r.event, payload: r.payload, createdAt: r.createdAt })),
        ...viewLogs,
      ];
    } catch (err) {
      console.error("[adminDashboard] log read failed", err);
    }
  }
  return store.listLogsRecent(2000).filter((r) => r.createdAt >= sinceIso && r.createdAt <= untilIso);
}

type LogSnapshot = {
  ready: boolean;
  events: DashLog[];
  views: Map<string, Set<string>>;
};

let logSnapshot: LogSnapshot = { ready: false, events: [], views: new Map() };
let logRefresh: Promise<void> | null = null;
let logIndexEnsured = false;

function rememberLog(entry: { event: string; payload: unknown; createdAt: string }): void {
  if (!logSnapshot.ready) return;
  if (entry.event === "plan_viewed") {
    const day = dayKeyFromIso(entry.createdAt);
    const userId = payloadField(entry.payload, "userId");
    if (!day || !userId) return;
    let users = logSnapshot.views.get(day);
    if (!users) {
      users = new Set();
      logSnapshot.views.set(day, users);
    }
    users.add(userId);
    return;
  }
  if (
    entry.event === "plan_happened_outcome" ||
    entry.event === "participation_changed" ||
    entry.event === "plan_approved"
  ) {
    logSnapshot.events.push({ event: entry.event, payload: entry.payload, createdAt: entry.createdAt });
  }
}

store.onLog(rememberLog);

async function refreshLogSnapshot(): Promise<void> {
  if (!isMongoConnected()) return;
  if (!logIndexEnsured) {
    logIndexEnsured = true;
    try {
      await LogModel.collection.createIndex({ event: 1, createdAt: 1 });
    } catch (err) {
      logIndexEnsured = false;
      console.error("[adminDashboard] log index failed", err);
    }
  }
  const started = Date.now();
  const sinceIso = addDays(ADMIN_DATA_START, -1) + "T00:00:00.000Z";
  const untilIso = new Date(Date.now() + 2 * 3600 * 1000).toISOString();
  const loaded = await loadLogs(sinceIso, untilIso);
  const views = new Map<string, Set<string>>();
  const events: DashLog[] = [];
  for (const log of loaded) {
    if (log.event === "plan_viewed") {
      const day = dayKeyFromIso(log.createdAt);
      const userId = payloadField(log.payload, "userId");
      if (!day || !userId) continue;
      let users = views.get(day);
      if (!users) {
        users = new Set();
        views.set(day, users);
      }
      users.add(userId);
    } else {
      events.push(log);
    }
  }
  logSnapshot = { ready: true, events, views };
  console.log(`[adminDashboard] cached ${events.length} log events and ${views.size} view-days in ${Date.now() - started}ms`);
}

function scheduleLogRefresh(): void {
  if (logRefresh) return;
  logRefresh = refreshLogSnapshot().finally(() => {
    logRefresh = null;
  });
}

/** Start the Mongo log scan at boot so the first dashboard open does not wait on it. */
export function warmAdminDashboardLogs(): void {
  scheduleLogRefresh();
  const timer = setInterval(() => scheduleLogRefresh(), 3 * 60 * 1000);
  timer.unref?.();
}

const DASH_CACHE_MS = 20_000;
const dashCache = new Map<string, { at: number; data: AdminDashboard }>();

function freshDashboard(data: AdminDashboard, started: number, now: Date): AdminDashboard {
  return {
    ...data,
    generatedAt: now.toISOString(),
    updatedLabel: `Updated today, ${now.toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" })}`,
    operations: {
      ...data.operations,
      system: { ...data.operations.system, dashboardMs: Date.now() - started },
    },
  };
}

type TwilioUsage = AdminDashboard["operations"]["system"]["twilio"];

const TWILIO_CACHE_MS = 10 * 60 * 1000;
let twilioCache: { key: number; at: number; value: TwilioUsage } | null = null;
let twilioFlight: { key: number; promise: Promise<TwilioUsage> } | null = null;

function twilioPlaceholder(windowDays: number): TwilioUsage {
  const sid = process.env.TWILIO_ACCOUNT_SID?.trim();
  const token = process.env.TWILIO_AUTH_TOKEN?.trim();
  return {
    connected: Boolean(sid && token),
    messages: null,
    priceUsd: null,
    windowDays,
    error: sid && token ? "Twilio usage is still loading" : null,
  };
}

async function twilioSms(windowDays: number): Promise<TwilioUsage> {
  const sid = process.env.TWILIO_ACCOUNT_SID?.trim();
  const token = process.env.TWILIO_AUTH_TOKEN?.trim();
  if (!sid || !token) {
    return { connected: false, messages: null, priceUsd: null, windowDays, error: null };
  }
  try {
    const client = twilio(sid, token);
    const end = new Date();
    const start = new Date(end.getTime() - windowDays * 86400000);
    const records = await client.usage.records.list({
      category: "sms-outbound",
      startDate: start,
      endDate: end,
      limit: 200,
    });
    let messages = 0;
    let price = 0;
    for (const row of records) {
      messages += Number(row.count) || 0;
      price += Number(row.price) || 0;
    }
    return { connected: true, messages, priceUsd: Math.round(price * 100) / 100, windowDays, error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Twilio usage request failed";
    return { connected: true, messages: null, priceUsd: null, windowDays, error: message };
  }
}

function startTwilio(windowDays: number): Promise<TwilioUsage> {
  if (twilioCache && twilioCache.key === windowDays && Date.now() - twilioCache.at < TWILIO_CACHE_MS) {
    return Promise.resolve(twilioCache.value);
  }
  if (twilioFlight?.key === windowDays) return twilioFlight.promise;
  const promise = twilioSms(windowDays).then((value) => {
    twilioCache = { key: windowDays, at: Date.now(), value };
    return value;
  });
  twilioFlight = { key: windowDays, promise };
  void promise.finally(() => {
    if (twilioFlight?.promise === promise) twilioFlight = null;
  });
  return promise;
}

function twilioNow(windowDays: number): TwilioUsage {
  void startTwilio(windowDays);
  if (twilioCache && twilioCache.key === windowDays && Date.now() - twilioCache.at < TWILIO_CACHE_MS) {
    return twilioCache.value;
  }
  return twilioPlaceholder(windowDays);
}

export async function buildAdminDashboard(
  viewerId?: string,
  requested?: Partial<AdminDashboardView> | null,
  saved: AdminDashboardView | null = null,
): Promise<AdminDashboard> {
  const started = Date.now();
  const now = new Date();
  const today = dayKey(now);
  const scope = resolveAdminDashboardView(requested, today);
  const dashKey = JSON.stringify({
    viewerId: viewerId ?? "",
    from: scope.from,
    to: scope.to,
    communityId: scope.communityId,
    neighborhoodId: scope.neighborhoodId,
    includeSeed: scope.includeSeed,
    preset: scope.preset,
    saved,
  });
  const cachedDash = dashCache.get(dashKey);
  if (logSnapshot.ready && cachedDash && Date.now() - cachedDash.at < DASH_CACHE_MS) {
    return freshDashboard(cachedDash.data, started, now);
  }
  const weekStart = scope.from;
  const weekEnd = scope.to;
  const weekDays = scope.rangeDays;
  const prevDays = scope.prevDays;
  const dauDays = scope.rangeDays;

  const users = await listAllUsers();
  const participationsByPlan = new Map<string, PlanRsvp[]>();
  for (const pa of store.listAllParticipations()) {
    const list = participationsByPlan.get(pa.planId);
    if (list) list.push(pa);
    else participationsByPlan.set(pa.planId, [pa]);
  }
  const membersByCommunity = new Map<string, { userId: string; status: string; joinedAt: string }[]>();
  for (const member of store.listAllCommunityMembers()) {
    const list = membersByCommunity.get(member.communityId);
    const row = { userId: member.userId, status: member.status, joinedAt: member.joinedAt };
    if (list) list.push(row);
    else membersByCommunity.set(member.communityId, [row]);
  }
  const allSeedIds = new Set(users.filter((u) => isSeed(u)).map((u) => u.id));
  const seedIds = scope.includeSeed ? new Set<string>() : allSeedIds;
  const userById = new Map(users.map((u) => [u.id, u]));
  const neighborhoods = store.listNeighborhoods();
  const hoodName = new Map(neighborhoods.map((n) => [n.id, n.name]));
  const communities = store.listCommunities();
  if (scope.communityId && !communities.some((c) => c.id === scope.communityId)) scope.communityId = null;
  if (scope.neighborhoodId && !neighborhoods.some((n) => n.id === scope.neighborhoodId)) scope.neighborhoodId = null;

  const population = users.filter((u) => scope.includeSeed || !isSeed(u));
  const memberIds = scope.communityId
    ? new Set(
        store.listCommunityMembers(scope.communityId)
          .filter((member) => {
            if (member.status !== "active") return false;
            const day = dayKeyFromIso(member.joinedAt);
            return !!day && day >= ADMIN_DATA_START && day <= scope.to;
          })
          .map((member) => member.userId),
      )
    : null;

  function inCohort(user: UserRecord): boolean {
    const day = dayKeyFromIso(user.createdAt);
    if (!day || day < scope.from || day > scope.to) return false;
    if (scope.neighborhoodId && !userInNeighborhood(user, scope.neighborhoodId)) return false;
    if (memberIds && !memberIds.has(user.id)) return false;
    return true;
  }
  const realUsers = population.filter(inCohort);

  function actorOk(userId: string | null | undefined): boolean {
    if (!userId || seedIds.has(userId)) return false;
    if (!scope.neighborhoodId) return true;
    const user = userById.get(userId);
    return !!user && userInNeighborhood(user, scope.neighborhoodId);
  }
  function note(iso: string | null | undefined, userId: string | null | undefined): void {
    if (!actorOk(userId)) return;
    touch(activity, iso, userId, seedIds, ADMIN_DATA_START, scope.to);
  }
  function eventDayOk(iso: string | null | undefined, minDay = ADMIN_DATA_START): boolean {
    const day = dayKeyFromIso(iso);
    return !!day && day >= minDay && day <= scope.to;
  }

  const allPlans = store.listPlans();
  const planById = new Map(allPlans.map((plan) => [plan.id, plan]));
  const plans = allPlans.filter((plan) => {
    if (!scope.includeSeed && allSeedIds.has(plan.creatorId)) return false;
    if (scope.communityId && plan.communityId !== scope.communityId) return false;
    if (scope.neighborhoodId && plan.neighborhoodId !== scope.neighborhoodId) return false;
    const created = dayKeyFromIso(plan.createdAt);
    const dated = plan.date?.slice(0, 10) ?? null;
    const createdOk = !!created && created >= ADMIN_DATA_START && created <= scope.to;
    const datedOk = !!dated && dated >= ADMIN_DATA_START && dated <= scope.to;
    return createdOk || datedOk;
  });
  const livePlans = plans.filter((p) => !p.cancelledAt);
  const planIds = new Set(plans.map((p) => p.id));
  const conversations = store.listAllConversations().filter((convo) => {
    if (!scope.communityId) return true;
    return convo.communityId === scope.communityId;
  });
  const convoIds = new Set(conversations.map((c) => c.id));
  const messages = store.listAllMessages().filter((message) => {
    if (scope.communityId && !convoIds.has(message.conversationId)) return false;
    return eventDayOk(message.createdAt);
  });
  const posts = store.listAllCommunityPosts().filter((post) => {
    if (scope.communityId && post.communityId !== scope.communityId) return false;
    return eventDayOk(post.createdAt);
  });
  const forumPosts = scope.communityId
    ? []
    : store.listAllForumPosts().filter((post) => eventDayOk(post.createdAt));
  const forumReplies = scope.communityId
    ? []
    : store.listAllForumReplies().filter((reply) => eventDayOk(reply.createdAt));
  const feedback = store.listAllFeedback().filter((row) => {
    if (!eventDayOk(row.createdAt)) return false;
    if (!scope.communityId && !scope.neighborhoodId) return true;
    const plan = planById.get(row.planId);
    if (!plan) return false;
    if (scope.communityId && plan.communityId !== scope.communityId) return false;
    if (scope.neighborhoodId && plan.neighborhoodId !== scope.neighborhoodId) return false;
    return true;
  });

  const activity: Activity = { byDay: new Map() };
  for (const plan of plans) note(plan.createdAt, plan.creatorId);
  for (const part of store.listAllParticipations()) {
    if (!planIds.has(part.planId)) continue;
    note(part.updatedAt, part.userId);
    note(part.createdAt, part.userId);
  }
  for (const message of messages) {
    if (message.kind === "system") continue;
    note(message.createdAt, message.senderId);
  }
  for (const post of posts) note(post.createdAt, post.authorId);
  for (const post of forumPosts) note(post.createdAt, post.authorId);
  for (const reply of forumReplies) note(reply.createdAt, reply.authorId);
  for (const row of feedback) note(row.createdAt, row.fromUserId);

  const logSinceDay = prevDays[0] ?? scope.from;
  const logSince = addDays(logSinceDay, -1) + "T00:00:00.000Z";
  // End of the selected New York day, in UTC, for both EST and EDT.
  const logUntil = addDays(scope.to, 1) + "T06:00:00.000Z";
  const twilioDays = Math.max(1, weekDays.length);
  // The plan-view scan takes seconds. It runs at boot and every few minutes;
  // this request uses the copy already in memory.
  scheduleLogRefresh();
  if (logSnapshot.ready) {
    for (const [day, users] of logSnapshot.views) {
      if (day < logSinceDay || day > scope.to) continue;
      const iso = `${day}T17:00:00.000Z`;
      for (const userId of users) note(iso, userId);
    }
  }
  const logs = (logSnapshot.ready ? logSnapshot.events : store.listLogsRecent(2000)).filter((row) => {
    if (row.event === "plan_happened_outcome") return true;
    return row.createdAt >= logSince && row.createdAt <= logUntil;
  });
  const interestPairs = new Set<string>();
  const convertedPairs = new Set<string>();
  const happenedLog = new Map<string, { outcome: "yes" | "no" | "rescheduled"; at: string }>();
  for (const log of logs) {
    if (log.event === "plan_happened_outcome") {
      const planId = payloadField(log.payload, "planId");
      const outcome = payloadField(log.payload, "outcome");
      if (planId && (outcome === "yes" || outcome === "no" || outcome === "rescheduled")) {
        const prev = happenedLog.get(planId);
        if (!prev || log.createdAt >= prev.at) happenedLog.set(planId, { outcome, at: log.createdAt });
      }
    }
    const day = dayKeyFromIso(log.createdAt);
    if (!day || day < ADMIN_DATA_START || day > scope.to) continue;
    const inSelected = day >= scope.from;
    if (log.event === "plan_viewed") {
      note(log.createdAt, payloadField(log.payload, "userId"));
    } else if (log.event === "participation_changed") {
      const userId = payloadField(log.payload, "userId");
      const planId = payloadField(log.payload, "planId");
      note(log.createdAt, userId);
      if (!inSelected || !userId || !planId || !actorOk(userId)) continue;
      if ((scope.communityId || scope.neighborhoodId) && !planIds.has(planId)) continue;
      const toState = payloadField(log.payload, "to");
      const fromState = payloadField(log.payload, "from");
      const key = `${planId}:${userId}`;
      if (toState === "interested") interestPairs.add(key);
      if (fromState === "interested" && toState === "going") convertedPairs.add(key);
    } else if (log.event === "plan_approved") {
      const userId = payloadField(log.payload, "userId");
      const planId = payloadField(log.payload, "planId");
      if (!inSelected || !userId || !planId || !actorOk(userId)) continue;
      if ((scope.communityId || scope.neighborhoodId) && !planIds.has(planId)) continue;
      convertedPairs.add(`${planId}:${userId}`);
    }
  }

  function postedOn(days: string[]): PlanRecord[] {
    if (days.length === 0) return [];
    const start = days[0]!;
    const end = days[days.length - 1]!;
    return livePlans.filter((p) => inRange(dayKeyFromIso(p.createdAt), start, end));
  }
  function outcomeOf(plan: PlanRecord): "yes" | "no" | "rescheduled" | null {
    const stored =
      plan.happenedOutcome === "yes" || plan.happenedOutcome === "no" || plan.happenedOutcome === "rescheduled"
        ? plan.happenedOutcome
        : null;
    const logged = happenedLog.get(plan.id);
    if (stored && logged) {
      if (plan.happenedAt && plan.happenedAt < logged.at) return logged.outcome;
      return stored;
    }
    return stored ?? logged?.outcome ?? null;
  }
  function completedOn(days: string[]): PlanRecord[] {
    if (days.length === 0) return [];
    const start = days[0]!;
    const end = days[days.length - 1]!;
    return livePlans.filter((p) => outcomeOf(p) === "yes" && inRange(p.date.slice(0, 10), start, end));
  }
  function zeroJoinCount(rows: PlanRecord[]): number {
    return rows.filter((p) => !hasJoin(p, seedIds, participationsByPlan)).length;
  }
  function meanPeople(rows: PlanRecord[]): number | null {
    if (rows.length === 0) return null;
    const total = rows.reduce((sum, plan) => sum + goingCount(plan, true, participationsByPlan), 0);
    return round1(total / rows.length);
  }

  const hasPrev = prevDays.length > 0;
  const posted = postedOn(weekDays);
  const prevPosted = postedOn(prevDays);
  const completed = completedOn(weekDays);
  const prevCompleted = completedOn(prevDays);
  const endedInRange = livePlans.filter((plan) => {
    if (plan.isFlexibleDate || plan.isThisWeek) return false;
    if (plan.date.startsWith("2099")) return false;
    if (!inRange(plan.date.slice(0, 10), weekStart, weekEnd)) return false;
    return planHasEnded(plan, now);
  });
  const happened = {
    yes: completed.length,
    no: endedInRange.filter((plan) => outcomeOf(plan) === "no").length,
    rescheduled: endedInRange.filter((plan) => outcomeOf(plan) === "rescheduled").length,
    unanswered: endedInRange.filter((plan) => !outcomeOf(plan)).length,
  };
  const networkAdds = store.listAllRelationships().filter((row) => {
    if (row.kind !== "network" || row.source !== "post_plan_modal") return false;
    if (!actorOk(row.userId)) return false;
    if (memberIds && !memberIds.has(row.userId)) return false;
    return inRange(dayKeyFromIso(row.createdAt), weekStart, weekEnd);
  });
  const goingOn = new Map<string, Set<string>>();
  for (const plan of livePlans) {
    const ids = new Set<string>([plan.creatorId]);
    for (const part of participationsByPlan.get(plan.id) ?? []) {
      if (part.state === "going") ids.add(part.userId);
    }
    goingOn.set(plan.id, ids);
  }
  function attributedPlan(row: { planId?: string | null; userId: string; targetId: string; createdAt: string }): PlanRecord | null {
    if (row.planId) return store.findPlanById(row.planId) ?? null;
    const created = Date.parse(row.createdAt);
    let best: PlanRecord | null = null;
    let bestEnd = -Infinity;
    for (const plan of livePlans) {
      const members = goingOn.get(plan.id);
      if (!members?.has(row.userId) || !members.has(row.targetId)) continue;
      const end = planEndTimestamp(plan);
      if (!Number.isFinite(end) || end > created + 60 * 60 * 1000) continue;
      if (end >= bestEnd) {
        best = plan;
        bestEnd = end;
      }
    }
    return best;
  }
  const addedTargets = new Set<string>();
  const addsByPlan = new Map<string, { planId: string | null; planTitle: string | null; date: string; targets: Set<string> }>();
  for (const row of networkAdds) {
    addedTargets.add(row.targetId);
    const plan = attributedPlan(row);
    const date = plan?.date.slice(0, 10) || dayKeyFromIso(row.createdAt) || "";
    const key = plan?.id ?? `day:${date}`;
    let bucket = addsByPlan.get(key);
    if (!bucket) {
      bucket = { planId: plan?.id ?? null, planTitle: plan?.title ?? null, date, targets: new Set() };
      addsByPlan.set(key, bucket);
    }
    bucket.targets.add(row.targetId);
  }
  const networkRows = [...addsByPlan.values()]
    .map((bucket) => ({
      planId: bucket.planId,
      planTitle: bucket.planTitle,
      date: bucket.date,
      people: bucket.targets.size,
    }))
    .filter((row) => isDay(row.date))
    .sort((a, b) => b.date.localeCompare(a.date) || (a.planTitle ?? "").localeCompare(b.planTitle ?? ""));
  const networkAfterPlan = {
    people: new Set(networkAdds.map((row) => row.userId)).size,
    adds: networkAdds.length,
    added: addedTargets.size,
    rows: networkRows,
  };
  const happenedPlans = [...completed]
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt))
    .map((plan) => ({
      id: plan.id,
      title: plan.title,
      date: plan.date.slice(0, 10),
      peopleAdded: addsByPlan.get(plan.id)?.targets.size ?? 0,
    }));
  const joined = posted.filter((p) => hasJoin(p, seedIds, participationsByPlan));
  const completedPosted = posted.filter((p) => outcomeOf(p) === "yes");
  const zeroJoins = zeroJoinCount(posted);
  let shortNotice = 0;
  for (const plan of posted) {
    if (hasJoin(plan, seedIds, participationsByPlan) || plan.isFlexibleDate) continue;
    const startAt = planStartTimestamp(plan);
    const created = Date.parse(plan.createdAt);
    if (Number.isFinite(startAt) && Number.isFinite(created) && startAt - created < 24 * 3600 * 1000 && startAt >= created) {
      shortNotice += 1;
    }
  }

  const wau = usersOnDays(activity, weekDays).size;
  const prevWau = hasPrev ? usersOnDays(activity, prevDays).size : null;
  const peopleSpark = weekDays.map((day) => meanPeople(completedOn([day])) ?? 0);
  const completedSpark = weekDays.map((day) => completedOn([day]).length);
  const zeroSpark = weekDays.map((day) => zeroJoinCount(postedOn([day])));
  const wauSpark = weekDays.map((day) => activity.byDay.get(day)?.size ?? 0);

  const dauSeries = dauDays.map((date) => ({ date, count: activity.byDay.get(date)?.size ?? 0 }));
  const yesterday = dauSeries[dauSeries.length - 1]?.count ?? 0;
  const dayBefore = dauSeries[dauSeries.length - 2]?.count ?? 0;

  const firstSignup = population
    .filter((user) => {
      const day = dayKeyFromIso(user.createdAt);
      if (!day || day < ADMIN_DATA_START) return false;
      if (scope.neighborhoodId && !userInNeighborhood(user, scope.neighborhoodId)) return false;
      if (memberIds && !memberIds.has(user.id)) return false;
      return true;
    })
    .map((user) => dayKeyFromIso(user.createdAt))
    .filter((day): day is string => Boolean(day))
    .sort()[0] ?? null;

  function membersJoined(communityId: string): number {
    let count = 0;
    for (const member of membersByCommunity.get(communityId) ?? []) {
      if (member.status !== "active") continue;
      const day = dayKeyFromIso(member.joinedAt);
      if (!day || day < scope.from || day > scope.to) continue;
      const user = userById.get(member.userId);
      if (!user || !actorOk(member.userId)) continue;
      count += 1;
    }
    return count;
  }

  const communityActivity = communityActivityIndex(
    communities.map((c) => c.id),
    posts,
    livePlans,
    conversations,
    messages,
    { minDay: ADMIN_DATA_START, maxDay: scope.to, userOk: actorOk },
  );
  const quietSinceLaunch = daysBetween(ADMIN_DATA_START, scope.to).length;
  const alerts = communities
    .filter((c) => c.isFounding && c.creationStatus === "approved" && !c.hiddenAt)
    .filter((c) => !scope.communityId || c.id === scope.communityId)
    .map((c) => {
      const lastDay = dayKeyFromIso(communityActivity.lastAt.get(c.id));
      const daysInactive = lastDay && lastDay >= ADMIN_DATA_START && lastDay <= scope.to
        ? daysBetween(lastDay, scope.to).length - 1
        : quietSinceLaunch;
      return { communityId: c.id, name: c.name, daysInactive };
    })
    .filter((c) => c.daysInactive >= 7)
    .sort((a, b) => b.daysInactive - a.daysInactive);

  const activeCommunities = communities
    .filter((c) => c.creationStatus === "approved" && !c.hiddenAt)
    .filter((c) => !scope.communityId || c.id === scope.communityId)
    .map((c) => ({
      id: c.id,
      name: c.name,
      initials: initials(c.name),
      members: membersJoined(c.id),
      plans: livePlans.filter(
        (p) => p.communityId === c.id && inRange(dayKeyFromIso(p.createdAt), weekStart, weekEnd),
      ).length,
    }))
    .sort((a, b) => b.plans - a.plans || b.members - a.members)
    .slice(0, 6);

  const rangePlans = livePlans.filter((p) => inRange(dayKeyFromIso(p.createdAt), weekStart, weekEnd));
  const rangePosts = posts.filter((p) => inRange(dayKeyFromIso(p.createdAt), weekStart, weekEnd));
  const health = buildHealth({
    realUsers,
    livePlans: rangePlans,
    activity,
    today: scope.to,
    clockDay: today,
    communities,
    communityActivity,
    now,
    interestPairs,
    convertedPairs,
    seedIds,
    from: scope.from,
    to: scope.to,
    communityId: scope.communityId,
    neighborhoodId: scope.neighborhoodId,
    userOk: actorOk,
    windowDays: weekDays.length,
  });

  const acquisition = buildAcquisition({ realUsers, hoodName, activity, userById, from: scope.from, to: scope.to });
  const communityRows = buildCommunityRows(
    weekStart,
    weekEnd,
    rangePlans,
    rangePosts,
    communityActivity,
    scope.communityId,
    membersJoined,
    scope.includeSeed,
  );
  const twilioUsage = twilioNow(twilioDays);

  const viewer = viewerId ? await findUserById(viewerId) : null;
  const viewerHood = viewer?.neighborhoodId ? hoodName.get(viewer.neighborhoodId) ?? null : null;

  const data: AdminDashboard = {
    generatedAt: now.toISOString(),
    updatedLabel: `Updated today, ${now.toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" })}`,
    seedExcluded: scope.includeSeed ? 0 : allSeedIds.size,
    view: {
      dataStart: ADMIN_DATA_START,
      today,
      from: scope.from,
      to: scope.to,
      communityId: scope.communityId,
      neighborhoodId: scope.neighborhoodId,
      includeSeed: scope.includeSeed,
      preset: scope.preset,
      rangeLabel: prettyRange(scope.from, scope.to),
      compareLabel: scope.compareLabel,
      saved,
      options: {
        communities: [...communities]
          .map((c) => ({ id: c.id, name: c.name }))
          .sort((a, b) => a.name.localeCompare(b.name)),
        neighborhoods: [...neighborhoods]
          .map((n) => ({ id: n.id, name: n.name }))
          .sort((a, b) => a.name.localeCompare(b.name)),
      },
    },
    viewer: {
      firstName: viewer?.firstName || "Admin",
      lastName: viewer?.lastName || "",
      neighborhoodName: viewerHood,
    },
    overview: {
      rangeLabel: prettyRange(weekStart, weekEnd),
      weekNumber: firstSignup ? Math.max(1, Math.floor((Date.parse(weekEnd) - Date.parse(firstSignup)) / (7 * 86400000)) + 1) : null,
      sinceLabel: firstSignup ? `since first signup ${prettyDay(firstSignup)}` : null,
      plansCompleted: deltaOf(completed.length, hasPrev ? prevCompleted.length : null, completedSpark),
      happened,
      happenedPlans,
      networkAfterPlan,
      avgPeople: deltaOf(meanPeople(completed), hasPrev ? meanPeople(prevCompleted) : null, peopleSpark),
      zeroJoins: deltaOf(zeroJoins, hasPrev ? zeroJoinCount(prevPosted) : null, zeroSpark),
      wau: deltaOf(wau, prevWau, wauSpark),
      funnel: {
        posted: posted.length,
        joined: joined.length,
        completed: completedPosted.length,
        postedToJoinedPct: pct(joined.length, posted.length),
        joinedToCompletedPct: pct(completedPosted.length, joined.length),
        happenedPct: pct(completedPosted.length, posted.length),
        zeroJoins,
        shortNoticeZeroJoins: shortNotice,
      },
      alerts,
      dau: {
        days: dauSeries,
        yesterday,
        latestLabel: prettyDay(dauDays[dauDays.length - 1] ?? scope.to),
        deltaPct: dayBefore > 0 ? pct(yesterday - dayBefore, dayBefore) : null,
        firstSignupDate: firstSignup,
      },
      activeCommunities,
    },
    health,
    acquisition,
    communities: { rows: communityRows },
    operations: {
      feedback: {
        formUrl: BETA_FORM,
        trackedInApp: false,
        hostNotes: feedback
          .filter((f) => f.note?.trim() && inRange(dayKeyFromIso(f.createdAt), scope.from, scope.to))
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .slice(0, 20)
          .map((f) => ({
            id: f.id,
            thumb: f.thumb,
            note: f.note!.trim(),
            createdAt: f.createdAt,
            planTitle: planById.get(f.planId)?.title || "Removed plan",
          })),
      },
      users: realUsers
        .map((u) => ({
          id: u.id,
          firstName: u.firstName || "—",
          lastName: u.lastName || "",
          phoneTail: u.phoneNumber.replace(/\D/g, "").slice(-4),
          neighborhoodName: (u.neighborhoodId && hoodName.get(u.neighborhoodId)) || null,
          seed: isSeed(u),
          onboardingComplete: u.onboardingComplete,
          createdAt: u.createdAt,
        }))
        .sort((a, b) => a.firstName.localeCompare(b.firstName)),
      system: {
        dashboardMs: Date.now() - started,
        apiLatencyTracked: false,
        appLoadTracked: false,
        sentry: {
          connected: false,
          reason: process.env.SENTRY_DSN?.trim() || process.env.VITE_SENTRY_DSN?.trim()
            ? "A Sentry DSN is set, but this server doesn't query Sentry for an error rate."
            : "Sentry isn't connected.",
        },
        twilio: twilioUsage,
        railway: {
          connected: Boolean(process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID),
          environment: process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_ENVIRONMENT || null,
          service: process.env.RAILWAY_SERVICE_NAME || null,
        },
        anthropic: { connected: Boolean(process.env.ANTHROPIC_API_KEY?.trim()) },
      },
    },
  };
  if (logSnapshot.ready) {
    dashCache.set(dashKey, { at: Date.now(), data });
    if (dashCache.size > 12) {
      const oldest = [...dashCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (oldest) dashCache.delete(oldest[0]);
    }
  }
  return data;
}

function communityActivityIndex(
  communityIds: string[],
  posts: { communityId: string; createdAt: string; authorId: string }[],
  plans: PlanRecord[],
  conversations: { id: string; communityId?: string | null; lastMessageAt: string }[],
  messages: { conversationId: string; senderId: string; createdAt: string; kind?: string }[],
  bounds?: { minDay: string; maxDay: string; userOk?: (userId: string) => boolean },
): { lastAt: Map<string, string>; actors: Map<string, { at: string; userId: string }[]> } {
  const lastAt = new Map<string, string>();
  const actors = new Map<string, { at: string; userId: string }[]>();
  const bump = (communityId: string, at: string, userId?: string) => {
    if (bounds) {
      const day = dayKeyFromIso(at);
      if (!day || day < bounds.minDay || day > bounds.maxDay) return;
    }
    if (userId && bounds?.userOk && !bounds.userOk(userId)) return;
    const prev = lastAt.get(communityId);
    if (!prev || at > prev) lastAt.set(communityId, at);
    if (!userId) return;
    const list = actors.get(communityId) ?? [];
    list.push({ at, userId });
    actors.set(communityId, list);
  };
  for (const id of communityIds) actors.set(id, []);
  for (const post of posts) bump(post.communityId, post.createdAt, post.authorId);
  for (const plan of plans) {
    if (plan.communityId) bump(plan.communityId, plan.createdAt, plan.creatorId);
  }
  const convoByCommunity = new Map<string, string>();
  for (const convo of conversations) {
    if (!convo.communityId) continue;
    convoByCommunity.set(convo.id, convo.communityId);
    bump(convo.communityId, convo.lastMessageAt);
  }
  for (const message of messages) {
    if (message.kind === "system") continue;
    const communityId = convoByCommunity.get(message.conversationId);
    if (communityId) bump(communityId, message.createdAt, message.senderId);
  }
  const membersByCommunity = new Map<string, ReturnType<typeof store.listAllCommunityMembers>>();
  for (const member of store.listAllCommunityMembers()) {
    const list = membersByCommunity.get(member.communityId);
    if (list) list.push(member);
    else membersByCommunity.set(member.communityId, [member]);
  }
  for (const community of store.listCommunities()) {
    for (const member of membersByCommunity.get(community.id) ?? []) {
      if (bounds?.userOk && !bounds.userOk(member.userId)) continue;
      bump(community.id, member.joinedAt, member.userId);
    }
  }
  return { lastAt, actors };
}

function buildHealth(input: {
  realUsers: UserRecord[];
  livePlans: PlanRecord[];
  activity: Activity;
  today: string;
  clockDay: string;
  communities: ReturnType<typeof store.listCommunities>;
  communityActivity: ReturnType<typeof communityActivityIndex>;
  now: Date;
  interestPairs: Set<string>;
  convertedPairs: Set<string>;
  seedIds: Set<string>;
  from: string;
  to: string;
  communityId: string | null;
  neighborhoodId: string | null;
  userOk: (userId: string) => boolean;
  windowDays: number;
}): AdminDashboard["health"] {
  const plansByUser = new Map<string, string[]>();
  for (const plan of input.livePlans) {
    const list = plansByUser.get(plan.creatorId) ?? [];
    list.push(plan.createdAt);
    plansByUser.set(plan.creatorId, list);
  }
  let eligible = 0;
  let converted = 0;
  const asOf = Date.parse(`${input.today}T12:00:00Z`);
  const cutoff = asOf - 30 * 86400000;
  for (const times of plansByUser.values()) {
    times.sort();
    const first = Date.parse(times[0] ?? "");
    if (!Number.isFinite(first) || first > cutoff) continue;
    eligible += 1;
    const second = times.slice(1).some((t) => Date.parse(t) - first <= 30 * 86400000);
    if (second) converted += 1;
  }

  const cohorts = new Map<string, string[]>();
  for (const user of input.realUsers) {
    const day = dayKeyFromIso(user.createdAt);
    if (!day) continue;
    const week = mondayOf(day);
    const list = cohorts.get(week) ?? [];
    list.push(user.id);
    cohorts.set(week, list);
  }
  const retention = [...cohorts.entries()]
    .map(([weekStart, ids]) => {
      const windowStart = addDays(weekStart, 28);
      const windowEnd = addDays(windowStart, 6);
      if (windowEnd > input.today) return null;
      if (windowEnd === input.today && input.today === input.clockDay) return null;
      const days = daysBetween(windowStart, windowEnd);
      const active = usersOnDays(input.activity, days);
      const retained = ids.filter((id) => active.has(id)).length;
      return { weekStart, signups: ids.length, retained, ratePct: pct(retained, ids.length) };
    })
    .filter((row): row is NonNullable<typeof row> => Boolean(row))
    .sort((a, b) => b.weekStart.localeCompare(a.weekStart))
    .slice(0, 6);

  const approved = input.communities.filter(
    (c) => c.creationStatus === "approved" && !c.hiddenAt && (!input.communityId || c.id === input.communityId),
  );
  const communityRows = approved
    .map((c) => {
      const last = input.communityActivity.lastAt.get(c.id) ?? null;
      const lastDay = dayKeyFromIso(last);
      const daysInactive = lastDay && lastDay <= input.today ? daysBetween(lastDay, input.today).length - 1 : null;
      const active = daysInactive !== null && daysInactive < 7;
      return {
        id: c.id,
        name: c.name,
        initials: initials(c.name),
        active,
        daysInactive,
        lastActivityAt: last,
      };
    })
    .sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));

  const memberships = new Map<string, { communityId: string; joinedAt: string }[]>();
  let communityMembers = 0;
  let multi = 0;
  const membersByCommunity = new Map<string, ReturnType<typeof store.listAllCommunityMembers>>();
  for (const member of store.listAllCommunityMembers()) {
    const list = membersByCommunity.get(member.communityId);
    if (list) list.push(member);
    else membersByCommunity.set(member.communityId, [member]);
  }
  for (const community of approved) {
    for (const member of membersByCommunity.get(community.id) ?? []) {
      if (member.status !== "active" || !input.userOk(member.userId)) continue;
      const joinedDay = dayKeyFromIso(member.joinedAt);
      if (!joinedDay || joinedDay < input.from || joinedDay > input.today) continue;
      const list = memberships.get(member.userId) ?? [];
      list.push({ communityId: member.communityId, joinedAt: member.joinedAt });
      memberships.set(member.userId, list);
    }
  }
  for (const list of memberships.values()) {
    communityMembers += 1;
    if (list.length > 1) multi += 1;
  }

  const joiners = new Set<string>();
  const outsiders = new Set<string>();
  const planById = new Map(store.listPlans().map((plan) => [plan.id, plan]));
  for (const part of store.listAllParticipations()) {
    if (!input.userOk(part.userId)) continue;
    if (part.state !== "going" && part.state !== "interested") continue;
    const when = part.createdAt ?? part.updatedAt;
    const whenDay = dayKeyFromIso(when);
    if (!whenDay || whenDay < input.from || whenDay > input.today) continue;
    const plan = planById.get(part.planId);
    if (!plan?.communityId || plan.cancelledAt) continue;
    if (input.communityId && plan.communityId !== input.communityId) continue;
    if (input.neighborhoodId && plan.neighborhoodId !== input.neighborhoodId) continue;
    joiners.add(part.userId);
    const joined = (memberships.get(part.userId) ?? []).find((m) => m.communityId === plan.communityId);
    if (!joined || joined.joinedAt > when) outsiders.add(part.userId);
  }

  const steps = onboardingSteps(input.realUsers);
  const interested = input.interestPairs.size;
  let convertedInterest = 0;
  for (const key of input.interestPairs) {
    if (input.convertedPairs.has(key)) convertedInterest += 1;
  }

  return {
    repeatPosting: { ratePct: pct(converted, eligible), converted, eligible },
    retention,
    communities: {
      activeCount: communityRows.filter((c) => c.active).length,
      inactiveCount: communityRows.filter((c) => !c.active).length,
      rows: communityRows,
    },
    crossPollination: {
      multiCommunityPct: pct(multi, communityMembers),
      multiCommunityUsers: multi,
      communityMembers,
      outsiderJoinPct: pct(outsiders.size, joiners.size),
      outsiderJoinUsers: outsiders.size,
      communityPlanJoiners: joiners.size,
    },
    interestedToIn: {
      ratePct: pct(convertedInterest, interested),
      interested,
      converted: convertedInterest,
      windowDays: input.windowDays,
    },
    onboarding: steps,
    notificationOpens: notificationOpenCounts(input.from, input.to, input.seedIds, input.userOk),
  };
}

function notificationOpenCounts(
  from: string,
  to: string,
  seedIds: Set<string>,
  userOk: (userId: string) => boolean,
): AdminDashboard["health"]["notificationOpens"] {
  const byKind = new Map<string, { sent: number; opened: number }>();
  let sent = 0;
  let opened = 0;
  for (const row of store.listAllNotifications()) {
    if (seedIds.has(row.userId) || !userOk(row.userId)) continue;
    if (!inRange(dayKeyFromIso(row.createdAt), from, to)) continue;
    sent += 1;
    const wasOpened = Boolean(row.openedAt);
    if (wasOpened) opened += 1;
    const bucket = byKind.get(row.kind) ?? { sent: 0, opened: 0 };
    bucket.sent += 1;
    if (wasOpened) bucket.opened += 1;
    byKind.set(row.kind, bucket);
  }
  return {
    sent,
    opened,
    openPct: pct(opened, sent),
    byKind: [...byKind.entries()]
      .map(([kind, counts]) => ({
        kind,
        sent: counts.sent,
        opened: counts.opened,
        openPct: pct(counts.opened, counts.sent),
      }))
      .sort((a, b) => b.sent - a.sent || a.kind.localeCompare(b.kind)),
  };
}

function onboardingSteps(users: UserRecord[]): { step: string; count: number; pct: number | null }[] {
  const furthest = users.map((user) => {
    if (user.onboardingComplete) return 6;
    if (user.termsAcceptedAt && user.privacyAcceptedAt) return 5;
    if (user.ageRange) return 4;
    if (user.firstName?.trim() && user.avatarPhotoDataUrl?.trim()) return 3;
    if ((user.interests?.length ?? 0) > 0) return 2;
    if (user.neighborhoodId || (user.neighborhoodIds?.length ?? 0) > 0) return 1;
    return 0;
  });
  const labels = [
    "Signed up",
    "Neighborhood",
    "Interests",
    "Profile",
    "Age",
    "Terms & privacy",
    "Finished",
  ];
  return labels.map((step, index) => {
    const count = furthest.filter((n) => n >= index).length;
    return { step, count, pct: pct(count, users.length) };
  });
}

function buildAcquisition(input: {
  realUsers: UserRecord[];
  hoodName: Map<string, string>;
  activity: Activity;
  userById: Map<string, UserRecord>;
  from: string;
  to: string;
}): AdminDashboard["acquisition"] {
  const ageOrder: { id: AgeRange | "unset"; label: string }[] = [
    { id: "18_24", label: AGE_RANGE_LABELS["18_24"] },
    { id: "25_35", label: AGE_RANGE_LABELS["25_35"] },
    { id: "35_50", label: AGE_RANGE_LABELS["35_50"] },
    { id: "50_plus", label: AGE_RANGE_LABELS["50_plus"] },
    { id: "unset", label: "Not set" },
  ];
  const ageCounts = new Map<string, number>(ageOrder.map((a) => [a.id, 0]));
  const hoodCounts = new Map<string, number>();
  const sourceCounts = new Map<string, number>();
  const heardCounts = new Map<string, number>();
  const mobileIds = new Set(
    store
      .listAllDevices()
      .filter((device) => device.platform === "ios" || device.platform === "android")
      .map((device) => device.userId),
  );
  const joined = { web: 0, app: 0, webThenApp: 0, unknown: 0 };
  for (const user of input.realUsers) {
    const age = user.ageRange ?? "unset";
    ageCounts.set(age, (ageCounts.get(age) ?? 0) + 1);
    const hood = (user.neighborhoodId && input.hoodName.get(user.neighborhoodId)) || "Other";
    hoodCounts.set(hood, (hoodCounts.get(hood) ?? 0) + 1);
    const source = user.signupSource?.label?.trim() || "Not tracked yet";
    sourceCounts.set(source, (sourceCounts.get(source) ?? 0) + 1);
    const heard = user.heardAbout?.trim();
    if (heard) heardCounts.set(heard, (heardCounts.get(heard) ?? 0) + 1);
    if (user.signupPlatform === "web") {
      joined.web += 1;
      if (user.mobileOpenedAt || mobileIds.has(user.id)) joined.webThenApp += 1;
    } else if (user.signupPlatform === "ios" || user.signupPlatform === "android") {
      joined.app += 1;
    } else {
      joined.unknown += 1;
    }
  }
  for (const label of ["Facebook", "Landing", "SMS or iMessage"]) {
    if (!sourceCounts.has(label)) sourceCounts.set(label, 0);
  }

  const codes = store.listAllInviteCodes()
    .filter((c) => {
      if (!c.redeemedByUserId || !c.redeemedAt) return false;
      const day = dayKeyFromIso(c.redeemedAt);
      return !!day && day >= input.from && day <= input.to && day >= ADMIN_DATA_START;
    })
    .map((c) => {
      const redeemer = c.redeemedByUserId ? input.userById.get(c.redeemedByUserId) : undefined;
      const redeemDay = dayKeyFromIso(c.redeemedAt);
      let active = false;
      if (redeemer && !isSeed(redeemer) && redeemDay) {
        const after = addDays(redeemDay, 7);
        for (const [day, ids] of input.activity.byDay) {
          if (day >= after && ids.has(redeemer.id)) {
            active = true;
            break;
          }
        }
      }
      const owner = input.userById.get(c.ownerUserId);
      return {
        kind: "creator" as const,
        label: "Creator",
        code: c.code,
        ownerName: owner?.firstName || "Member",
        downloads: null,
        signups: redeemer && !isSeed(redeemer) ? 1 : 0,
        activeAfter7d: active ? 1 : 0,
        conversionPct: null as number | null,
      };
    })
    .filter((c) => c.signups > 0)
    .map((c) => ({ ...c, conversionPct: pct(c.activeAfter7d, c.signups) }))
    .sort((a, b) => b.activeAfter7d - a.activeAfter7d || a.code.localeCompare(b.code));

  return {
    codes,
    byType: [
      { kind: "creator", label: "Creator", signups: codes.length },
      { kind: "group_chat", label: "Group Chat", signups: 0 },
      { kind: "community", label: "Community", signups: 0 },
    ],
    downloadsTracked: false,
    age: ageOrder.map((a) => ({ label: a.label, count: ageCounts.get(a.id) ?? 0 })),
    neighborhoods: [...hoodCounts.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 8),
    signupCount: input.realUsers.length,
    sources: [...sourceCounts.entries()]
      .map(([label, count]) => ({ label, count }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
    joined,
    pixels: {
      meta: /^[0-9]{5,20}$/.test(process.env.META_PIXEL_ID?.trim() || "1549893153826243"),
      google: /^G-[A-Z0-9]+$/i.test(process.env.GA_MEASUREMENT_ID?.trim() ?? ""),
      tiktok: /^[A-Za-z0-9]{10,40}$/.test(process.env.TIKTOK_PIXEL_ID?.trim() ?? ""),
      capi: Boolean(process.env.META_CAPI_ACCESS_TOKEN?.trim()),
    },
    heardAbout: [...heardCounts.entries()]
      .map(([label, count]) => ({ label, count }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
    waitlist: {
      available: false,
      reason: "Waitlist emails live in a Google Form and aren't stored on accounts, so this rate can't be calculated yet.",
      formUrl: WAITLIST_FORM,
    },
  };
}

function buildCommunityRows(
  weekStart: string,
  weekEnd: string,
  plans: PlanRecord[],
  posts: { communityId: string; createdAt: string; authorId: string; parentId?: string | null }[],
  communityActivity: ReturnType<typeof communityActivityIndex>,
  communityId: string | null,
  membersOf: (id: string) => number,
  includeSeed: boolean,
): AdminDashboard["communities"]["rows"] {
  const week = new Set(daysBetween(weekStart, weekEnd));
  return store
    .listCommunities()
    .filter((c) => c.creationStatus === "approved" && (!communityId || c.id === communityId))
    .map((c) => {
      const actors = communityActivity.actors.get(c.id) ?? [];
      const active = new Set<string>();
      for (const actor of actors) {
        const day = dayKeyFromIso(actor.at);
        if (!day || !week.has(day) || !actor.userId) continue;
        if (!includeSeed && store.findUserById(actor.userId)?.accountSource === "seed") continue;
        active.add(actor.userId);
      }
      const joins = store.listCommunityMembers(c.id).filter((member) => {
        const day = dayKeyFromIso(member.joinedAt);
        if (!day || !week.has(day)) return false;
        if (!includeSeed && store.findUserById(member.userId)?.accountSource === "seed") return false;
        return member.role !== "organizer";
      }).length;
      return {
        id: c.id,
        name: c.name,
        initials: initials(c.name),
        isFounding: c.isFounding,
        hidden: Boolean(c.hiddenAt),
        members: membersOf(c.id),
        joins,
        slug: c.slug ?? null,
        accessCode: c.accessCode ?? null,
        plans: plans.filter((p) => p.communityId === c.id).length,
        bulletinPosts: posts.filter((p) => p.communityId === c.id && !p.parentId).length,
        activeMembers: active.size,
        lastActivityAt: communityActivity.lastAt.get(c.id) ?? null,
      };
    })
    .sort((a, b) => {
      if (a.hidden !== b.hidden) return a.hidden ? 1 : -1;
      return b.activeMembers - a.activeMembers || b.plans - a.plans || a.name.localeCompare(b.name);
    });
}

export function buildCommunityDetail(communityId: string, requested?: Partial<AdminDashboardView> | null) {
  const community = store.findCommunityById(communityId);
  if (!community) return null;
  const scope = resolveAdminDashboardView(requested, dayKey(new Date()));
  const posts = store.listAllCommunityPosts().filter((p) => p.communityId === communityId);
  const plans = store.listPlans().filter((p) => p.communityId === communityId && !p.cancelledAt);
  const members = store.listCommunityMembers(communityId);
  const convo = store.listAllConversations().find((c) => c.communityId === communityId);
  const messages = convo
    ? store.listAllMessages().filter((m) => m.conversationId === convo.id && m.kind !== "system")
    : [];

  const weeks = [];
  const startMonday = mondayOf(scope.from);
  const endMonday = mondayOf(scope.to);
  for (let start = startMonday; start <= endMonday; start = addDays(start, 7)) {
    const end = addDays(start, 6);
    const inWeek = (iso: string | null | undefined) => {
      const day = dayKeyFromIso(iso);
      return !!day && day >= start && day <= end && day >= ADMIN_DATA_START && day >= scope.from && day <= scope.to;
    };
    const active = new Set<string>();
    for (const post of posts) if (inWeek(post.createdAt)) active.add(post.authorId);
    for (const plan of plans) if (inWeek(plan.createdAt)) active.add(plan.creatorId);
    for (const message of messages) if (inWeek(message.createdAt)) active.add(message.senderId);
    weeks.push({
      weekStart: start,
      label: prettyDay(start),
      newMembers: members.filter((m) => inWeek(m.joinedAt)).length,
      plans: plans.filter((p) => inWeek(p.createdAt)).length,
      bulletinPosts: posts.filter((p) => !p.parentId && inWeek(p.createdAt)).length,
      activeMembers: active.size,
    });
  }

  return {
    id: community.id,
    name: community.name,
    initials: initials(community.name),
    isFounding: community.isFounding,
    hidden: Boolean(community.hiddenAt),
    members: community.memberCount,
    description: community.description,
    weeks,
  };
}

/** Spread people who only have a neighborhood so they don't stack on one pixel. */
function neighborhoodJitter(id: string): { dLat: number; dLng: number } {
  let h = 0;
  for (const ch of id) h = (h * 33 + ch.charCodeAt(0)) >>> 0;
  const angle = ((h % 360) * Math.PI) / 180;
  const miles = 0.12 + ((h >>> 8) % 100) / 100 * 0.28;
  return {
    dLat: (miles / 69) * Math.cos(angle),
    dLng: (miles / (69 * Math.cos((40 * Math.PI) / 180))) * Math.sin(angle),
  };
}

const PHILLY_BOUNDS = { minLat: 39.88, maxLat: 40.1, minLng: -75.28, maxLng: -74.95 };
const BASEMAP_WIDTH = 640;
const BASEMAP_HEIGHT = 416;

/** Google Static Maps uses Web Mercator. Overlay dots must use the same math. */
function mercatorPixel(lat: number, lng: number, zoom: number): { x: number; y: number } {
  const siny = Math.min(Math.max(Math.sin((lat * Math.PI) / 180), -0.9999), 0.9999);
  const scale = 256 * 2 ** zoom;
  return {
    x: scale * (0.5 + lng / 360),
    y: scale * (0.5 - Math.log((1 + siny) / (1 - siny)) / (4 * Math.PI)),
  };
}

function basemapFrame(bounds: { minLat: number; maxLat: number; minLng: number; maxLng: number }): {
  center: { lat: number; lng: number };
  zoom: number;
  width: number;
  height: number;
} {
  const center = {
    lat: (bounds.minLat + bounds.maxLat) / 2,
    lng: (bounds.minLng + bounds.maxLng) / 2,
  };
  const corners: [number, number][] = [
    [bounds.minLat, bounds.minLng],
    [bounds.minLat, bounds.maxLng],
    [bounds.maxLat, bounds.minLng],
    [bounds.maxLat, bounds.maxLng],
  ];
  let zoom = 11;
  for (let z = 16; z >= 1; z--) {
    const origin = mercatorPixel(center.lat, center.lng, z);
    const fits = corners.every(([lat, lng]) => {
      const p = mercatorPixel(lat, lng, z);
      const x = BASEMAP_WIDTH / 2 + (p.x - origin.x);
      const y = BASEMAP_HEIGHT / 2 + (p.y - origin.y);
      return x >= 16 && x <= BASEMAP_WIDTH - 16 && y >= 16 && y <= BASEMAP_HEIGHT - 16;
    });
    if (fits) {
      zoom = z;
      break;
    }
  }
  return { center, zoom, width: BASEMAP_WIDTH, height: BASEMAP_HEIGHT };
}

export function buildGodView(requested?: Partial<AdminDashboardView> | null) {
  const scope = resolveAdminDashboardView(requested, dayKey(new Date()));
  const hoods = store.listNeighborhoods();
  const hoodById = new Map(hoods.map((h) => [h.id, h]));
  const users = store.listUsers();
  const userById = new Map(users.map((user) => [user.id, user]));
  const plansAll = store.listPlans();
  const planById = new Map(plansAll.map((plan) => [plan.id, plan]));
  const communityMemberIds = scope.communityId
    ? new Set(
        store.listCommunityMembers(scope.communityId)
          .filter((row) => {
            if (row.status !== "active") return false;
            const day = dayKeyFromIso(row.joinedAt);
            return !!day && day >= ADMIN_DATA_START && day <= scope.to;
          })
          .map((row) => row.userId),
      )
    : null;
  const people: {
    id: string;
    name: string;
    lat: number;
    lng: number;
    placed: "precise" | "neighborhood";
    neighborhoodName: string | null;
    seed: boolean;
  }[] = [];

  for (const user of users) {
    if (!scope.includeSeed && user.accountSource === "seed") continue;
    const created = dayKeyFromIso(user.createdAt);
    if (!created || created < scope.from || created > scope.to) continue;
    if (scope.neighborhoodId && !userInNeighborhood(user, scope.neighborhoodId)) continue;
    if (communityMemberIds && !communityMemberIds.has(user.id)) continue;
    const hoodId = user.neighborhoodIds?.[0] ?? user.neighborhoodId;
    const hood = hoodId ? hoodById.get(hoodId) : undefined;
    const precise = typeof user.locationLat === "number" && typeof user.locationLng === "number";
    let lat: number | null = precise ? user.locationLat! : null;
    let lng: number | null = precise ? user.locationLng! : null;
    let placed: "precise" | "neighborhood" = "precise";
    if (!precise) {
      if (!hood || typeof hood.lat !== "number" || typeof hood.lng !== "number") continue;
      const jitter = neighborhoodJitter(user.id);
      lat = hood.lat + jitter.dLat;
      lng = hood.lng + jitter.dLng;
      placed = "neighborhood";
    }
    if (lat === null || lng === null) continue;
    const name = [user.firstName, user.lastName].filter(Boolean).join(" ").trim();
    people.push({
      id: user.id,
      name: name || "Unnamed",
      lat,
      lng,
      placed,
      neighborhoodName: hood?.name ?? null,
      seed: user.accountSource === "seed",
    });
  }

  const today = scope.today;
  const plans = plansAll
    .filter((plan) => {
      if (plan.cancelledAt) return false;
      if (!scope.includeSeed && userById.get(plan.creatorId)?.accountSource === "seed") return false;
      if (scope.communityId && plan.communityId !== scope.communityId) return false;
      if (scope.neighborhoodId && plan.neighborhoodId !== scope.neighborhoodId) return false;
      const created = dayKeyFromIso(plan.createdAt);
      const dated = plan.date?.slice(0, 10) ?? null;
      const createdOk = !!created && created >= scope.from && created <= scope.to;
      const datedOk = !!dated && dated >= scope.from && dated <= scope.to;
      return createdOk || datedOk;
    })
    .map((plan) => {
      const point = planPoint(plan);
      if (!point) return null;
      return {
        id: plan.id,
        title: plan.title,
        lat: point.lat,
        lng: point.lng,
        date: plan.date.slice(0, 10),
        upcoming: plan.date.slice(0, 10) >= today,
      };
    })
    .filter((plan): plan is NonNullable<typeof plan> => plan !== null);

  const matrix = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0));
  const bump = (iso: string | null | undefined) => {
    if (!iso) return;
    const day = dayKeyFromIso(iso);
    if (!day || day < scope.from || day > scope.to) return;
    const slot = weekdayHourInPlanZone(iso);
    if (!slot) return;
    matrix[slot.weekday]![slot.hour]! += 1;
  };
  for (const user of users) {
    if (!scope.includeSeed && user.accountSource === "seed") continue;
    if (scope.neighborhoodId && !userInNeighborhood(user, scope.neighborhoodId)) continue;
    bump(user.createdAt);
  }
  for (const plan of plans) bump(`${plan.date}T16:00:00.000Z`);
  const communityConvoIds = scope.communityId
    ? new Set(store.listAllConversations().filter((c) => c.communityId === scope.communityId).map((c) => c.id))
    : null;
  for (const message of store.listAllMessages()) {
    if (message.kind !== "user") continue;
    if (communityConvoIds && !communityConvoIds.has(message.conversationId)) continue;
    if (!scope.includeSeed && userById.get(message.senderId)?.accountSource === "seed") continue;
    if (scope.neighborhoodId) {
      const sender = userById.get(message.senderId);
      if (!sender || !userInNeighborhood(sender, scope.neighborhoodId)) continue;
    }
    bump(message.createdAt);
  }
  for (const part of store.listAllParticipations()) {
    if (!scope.includeSeed && userById.get(part.userId)?.accountSource === "seed") continue;
    const plan = planById.get(part.planId);
    if (scope.communityId && plan?.communityId !== scope.communityId) continue;
    if (scope.neighborhoodId && plan?.neighborhoodId !== scope.neighborhoodId) continue;
    bump(part.updatedAt);
  }

  const hoodLats = hoods.map((h) => h.lat).filter((n): n is number => typeof n === "number");
  const hoodLngs = hoods.map((h) => h.lng).filter((n): n is number => typeof n === "number");
  const bounds = hoodLats.length > 0 && hoodLngs.length > 0
    ? {
        minLat: Math.min(...hoodLats) - 0.02,
        maxLat: Math.max(...hoodLats) + 0.02,
        minLng: Math.min(...hoodLngs) - 0.025,
        maxLng: Math.max(...hoodLngs) + 0.025,
      }
    : PHILLY_BOUNDS;
  const inside = (lat: number, lng: number) =>
    lat >= bounds.minLat && lat <= bounds.maxLat && lng >= bounds.minLng && lng <= bounds.maxLng;
  const visiblePeople = people.filter((person) => inside(person.lat, person.lng));
  const visiblePlans = plans.filter((plan) => inside(plan.lat, plan.lng));

  return {
    people: visiblePeople,
    plans: visiblePlans,
    outside: {
      people: people.length - visiblePeople.length,
      plans: plans.length - visiblePlans.length,
    },
    neighborhoods: hoods
      .filter((h) => typeof h.lat === "number" && typeof h.lng === "number")
      .map((h) => ({ name: h.name, lat: h.lat as number, lng: h.lng as number })),
    bounds,
    basemap: basemapFrame(bounds),
    heatmap: {
      matrix,
      max: Math.max(1, ...matrix.flat()),
      label: `New York time · ${prettyRange(scope.from, scope.to)}. Activity before Oct 1 is left out.`,
    },
  };
}
