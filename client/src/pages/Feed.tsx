import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { ChevronRight, Coffee, Dumbbell, SlidersHorizontal, UtensilsCrossed, Wine } from "lucide-react";
import { api } from "../api/http";
import { FilterSheet } from "../components/FilterSheet";
import { InviteSheet } from "../components/InviteSheet";
import { NetworkPromptModal } from "../components/NetworkPromptModal";
import { PlanCard } from "../components/PlanCard";
import { PostSuccessSheet } from "../components/PostSuccessSheet";
import { WeekStrip } from "../components/WeekStrip";
import { EmptyCard } from "../components/ui";
import { useAuth } from "../context/AuthContext";
import { FLEXIBLE_DATE_PLACEHOLDER, isIdeaPlan, planBelongsInPast, planZoneToday } from "../lib/planTime";
import { withoutMarkedDemoPlans } from "../lib/demoPlans";
import { cachedFeedPlans, peekFeedPlans, rememberFeedPlans } from "../lib/feedPrefetch";
import { consumeFeedScroll } from "../lib/navState";
import { FEED_FILTERS_KEY, FEED_FILTERS_RESET_EVENT } from "../lib/feedFilters";
import type { AgeRange, InterestTag, MeDTO, NetworkPromptDTO, PlanDTO } from "../types/shared";

// Feed filters persist across in-app navigation — losing "hide cancelled" every
// time you left the feed was a papercut. They're reset on every app open; see
// lib/feedFilters.ts and the reset hook in App.tsx.
const NEARBY_MILES = 15;

type WhenWindow = "all" | "today" | "tomorrow" | "week" | "month" | "anytime";

const WHEN_PILLS: { id: WhenWindow; label: string }[] = [
  { id: "all", label: "All plans" },
  { id: "today", label: "Today" },
  { id: "tomorrow", label: "Tomorrow" },
  { id: "week", label: "This week" },
  { id: "month", label: "This month" },
  { id: "anytime", label: "Anytime" },
];

function addIsoDays(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y || 1970, (m || 1) - 1, d || 1));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

function planMatchesWhen(plan: PlanDTO, window: WhenWindow, today: string): boolean {
  if (window === "all") return true;
  const anytime = plan.isFlexibleDate || plan.date.startsWith(FLEXIBLE_DATE_PLACEHOLDER);
  if (window === "anytime") return anytime;
  if (anytime) return false;
  const day = plan.date.slice(0, 10);
  if (window === "today") return day === today;
  if (window === "tomorrow") return day === addIsoDays(today, 1);
  if (window === "week") return plan.isThisWeek || (day >= today && day <= addIsoDays(today, 6));
  return day >= today && day <= addIsoDays(today, 30);
}

type PersistedFilters = {
  selectedTag: InterestTag | null;
  nearbyOnly: boolean;
  selectedAgeRange: AgeRange | null;
  hideCancelled: boolean;
  networkOnly: boolean;
};

const PULL_THRESHOLD = 52;
const PULL_MAX = 96;
// Minimum time the refresh spinner stays up, so a fast API response doesn't
// flash the spinner in and out (which read as glitchy).
const PULL_MIN_SPIN_MS = 1250;

function rubberBandPull(dy: number): number {
  return Math.min(dy * 0.5, PULL_MAX);
}

const EMPTY_FILTERS: PersistedFilters = {
  selectedTag: null,
  nearbyOnly: false,
  selectedAgeRange: null,
  hideCancelled: false,
  networkOnly: false,
};

const POST_PLAN_PROMPT_KEY = "commons.postPlanPrompt.v1";

function loadPersistedFilters(): PersistedFilters {
  try {
    const raw = localStorage.getItem(FEED_FILTERS_KEY);
    if (raw) return { ...EMPTY_FILTERS, ...(JSON.parse(raw) as Partial<PersistedFilters>) };
  } catch {
    /* corrupt / unavailable storage — fall back to defaults */
  }
  return EMPTY_FILTERS;
}

export function FeedPage() {
  const [plans, setPlans] = useState<PlanDTO[]>(() => cachedFeedPlans() ?? []);
  const [feedReady, setFeedReady] = useState(() => cachedFeedPlans() != null);
  const [selectedDayIso, setSelectedDayIso] = useState<string | null>(null);
  const [selectedTag, setSelectedTag] = useState<InterestTag | null>(() => loadPersistedFilters().selectedTag);
  const [nearbyOnly, setNearbyOnly] = useState(() => loadPersistedFilters().nearbyOnly);

  const [selectedAgeRange, setSelectedAgeRange] = useState<AgeRange | null>(() => loadPersistedFilters().selectedAgeRange);
  const [hideCancelled, setHideCancelled] = useState(() => loadPersistedFilters().hideCancelled);
  const [networkOnly, setNetworkOnly] = useState(() => loadPersistedFilters().networkOnly);
  const [filterOpen, setFilterOpen] = useState(false);
  const [view, setView] = useState<"plans" | "ideas">("plans");
  const [whenWindow, setWhenWindow] = useState<WhenWindow>("all");
  const { user, setUser } = useAuth();
  const [networkPrompt, setNetworkPrompt] = useState<NetworkPromptDTO | null>(null);
  const location = useLocation();
  const navigate = useNavigate();
  const navState = location.state as {
    justPostedId?: string;
    justPostedTitle?: string;
    openInviteForPlanId?: string;
    showPostSuccess?: boolean;
  } | null;
  // justPostedId pins the freshly-created plan to the very top for the whole
  // feed session and scrolls it into view once.
  const [justPostedId] = useState<string | null>(navState?.justPostedId ?? null);
  const [justPostedTitle] = useState<string>(navState?.justPostedTitle ?? "");
  const [inviteForPlanId, setInviteForPlanId] = useState<string | null>(
    navState?.openInviteForPlanId ?? null,
  );
  const [postSuccessId, setPostSuccessId] = useState<string | null>(
    navState?.showPostSuccess ? navState?.justPostedId ?? null : null,
  );
  const [firstRunSpark, setFirstRunSpark] = useState(() => {
    try {
      return localStorage.getItem(POST_PLAN_PROMPT_KEY) !== "1";
    } catch {
      return false;
    }
  });
  const [quietSparkDismissed, setQuietSparkDismissed] = useState(false);

  const [refreshing, setRefreshing] = useState(false);
  const refreshingRef = useRef(false);
  const pullRef = useRef({ startY: 0, armed: false, distance: 0 });
  const contentRef = useRef<HTMLDivElement>(null);
  const indicatorRef = useRef<HTMLDivElement>(null);
  const skipRestoreOnce = useRef(Boolean(navState?.justPostedId));

  const setPullVisual = useCallback((distance: number, spinning = false) => {
    const content = contentRef.current;
    const indicator = indicatorRef.current;
    if (!content || !indicator) return;

    const progress = Math.min(distance / PULL_THRESHOLD, 1);
    content.style.transform = distance > 0 ? `translate3d(0, ${distance}px, 0)` : "";
    indicator.style.opacity = spinning ? "1" : String(Math.max(0.15, progress));
    indicator.style.transform = `translate3d(-50%, ${Math.max(0, distance - 24)}px, 0) scale(${0.55 + progress * 0.45})`;

    const spinner = indicator.querySelector<HTMLElement>(".feed-pull-spinner");
    if (!spinner) return;
    spinner.classList.toggle("is-spinning", spinning);
    if (!spinning) spinner.style.transform = `rotate(${progress * 300}deg)`;
    else spinner.style.transform = "";
  }, []);

  const resetPullVisual = useCallback(() => {
    const content = contentRef.current;
    const indicator = indicatorRef.current;
    const ease = "transform 200ms cubic-bezier(0.16, 1, 0.3, 1), opacity 180ms ease";
    if (content) {
      content.style.transition = ease;
      content.style.transform = "";
    }
    if (indicator) {
      indicator.style.transition = ease;
      indicator.style.opacity = "0";
      indicator.style.transform = "translate3d(-50%, 0, 0) scale(0.55)";
    }
    window.setTimeout(() => {
      if (content) content.style.transition = "";
      if (indicator) indicator.style.transition = "";
    }, 210);
    pullRef.current.distance = 0;
    pullRef.current.armed = false;
  }, []);

  const fetchPlans = useCallback(async (opts?: { pull?: boolean }) => {
    if (refreshingRef.current) return;
    refreshingRef.current = true;
    const showPull = Boolean(opts?.pull);
    const startedAt = Date.now();
    if (showPull) {
      // Pull / Home refresh always returns to the regular (non day-filtered) feed.
      setSelectedDayIso(null);
      setRefreshing(true);
      setPullVisual(pullRef.current.distance || 36, true);
    }
    try {
      const rows = withoutMarkedDemoPlans(await api<PlanDTO[]>("/api/plans"));
      rememberFeedPlans(rows);
      setPlans(rows);
      setFeedReady(true);
    } catch {
      setPlans((prev) => (prev.length ? prev : []));
      setFeedReady(true);
    } finally {
      // Keep the spinner up for a minimum beat so a fast response doesn't flash
      // in and out — that flicker is what made the refresh feel glitchy.
      if (showPull) {
        const elapsed = Date.now() - startedAt;
        await new Promise((r) => setTimeout(r, Math.max(0, PULL_MIN_SPIN_MS - elapsed)));
      }
      refreshingRef.current = false;
      setRefreshing(false);
      if (showPull) resetPullVisual();
    }
  }, [resetPullVisual, setPullVisual]);

  const refreshPlans = useCallback(() => {
    void fetchPlans();
  }, [fetchPlans]);

  useEffect(() => {
    let alive = true;
    const shared = peekFeedPlans();
    if (!shared) {
      void fetchPlans();
      return () => {
        alive = false;
      };
    }
    void shared
      .then((rows) => {
        if (!alive) return;
        setPlans(rows);
        setFeedReady(true);
      })
      .catch(() => {
        if (!alive) return;
        void fetchPlans();
      });
    return () => {
      alive = false;
    };
  }, [fetchPlans]);

  // Tapping Home while already on the feed snaps to top and re-pulls plans.
  useEffect(() => {
    const onHomeRefresh = () => {
      window.scrollTo(0, 0);
      void fetchPlans({ pull: true });
    };
    window.addEventListener("commons:home-refresh", onHomeRefresh);
    return () => window.removeEventListener("commons:home-refresh", onHomeRefresh);
  }, [fetchPlans]);

  // Pull-to-refresh tuned for iPhone: follow the finger with a rubber-band
  // transform, then release into a spinner — no layout-jumping status text.
  useEffect(() => {
    const onStart = (e: TouchEvent) => {
      if (refreshingRef.current) return;
      // A downward swipe inside an open sheet (filters, invite, etc.) is for
      // that sheet. Arming pull-to-refresh here steals the gesture and rubber-
      // bands the feed behind the overlay.
      const target = e.target;
      if (target instanceof Element && target.closest(".sheet-backdrop, .week-strip-wrap")) {
        pullRef.current.armed = false;
        if (pullRef.current.distance > 0) resetPullVisual();
        return;
      }
      if (window.scrollY <= 1 && e.touches.length === 1) {
        pullRef.current.startY = e.touches[0]!.clientY;
        pullRef.current.armed = true;
      } else {
        pullRef.current.armed = false;
      }
    };
    const onMove = (e: TouchEvent) => {
      if (!pullRef.current.armed || refreshingRef.current) return;
      const dy = e.touches[0]!.clientY - pullRef.current.startY;
      if (dy <= 0) {
        pullRef.current.distance = 0;
        setPullVisual(0);
        return;
      }
      if (window.scrollY > 1) {
        pullRef.current.armed = false;
        return;
      }
      e.preventDefault();
      const distance = rubberBandPull(dy);
      pullRef.current.distance = distance;
      setPullVisual(distance);
    };
    const onEnd = () => {
      if (!pullRef.current.armed && pullRef.current.distance <= 0) return;
      const { distance } = pullRef.current;
      pullRef.current.armed = false;
      if (distance >= PULL_THRESHOLD) {
        void fetchPlans({ pull: true });
      } else {
        resetPullVisual();
      }
    };
    window.addEventListener("touchstart", onStart, { passive: true });
    window.addEventListener("touchmove", onMove, { passive: false });
    window.addEventListener("touchend", onEnd, { passive: true });
    window.addEventListener("touchcancel", onEnd, { passive: true });
    return () => {
      window.removeEventListener("touchstart", onStart);
      window.removeEventListener("touchmove", onMove);
      window.removeEventListener("touchend", onEnd);
      window.removeEventListener("touchcancel", onEnd);
    };
  }, [fetchPlans, resetPullVisual, setPullVisual]);

  useEffect(() => {
    if (justPostedId && location.state) {
      navigate(location.pathname, { replace: true, state: null });
    }
  }, [justPostedId, location.pathname, location.state, navigate]);

  useEffect(() => {
    if (!justPostedId || !feedReady) return;
    const el = document.querySelector(`[data-plan-id="${justPostedId}"]`);
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [justPostedId, feedReady]);

  // Restore scroll position when returning from a plan detail view.
  useEffect(() => {
    if (!feedReady) return;
    // Just-posted scroll owns the viewport once — don't fight it.
    if (skipRestoreOnce.current) {
      skipRestoreOnce.current = false;
      return;
    }
    const y = consumeFeedScroll();
    if (y != null && y > 0) {
      // Double rAF waits for layout after skeleton → cards swap.
      requestAnimationFrame(() => {
        requestAnimationFrame(() => window.scrollTo(0, y));
      });
    }
  }, [feedReady, justPostedId, location.key]);

  // Fetch once on mount / when the nudge pref (or user) changes — not when
  // plans reload, which was re-hitting network-prompt on every feed refresh.
  useEffect(() => {
    if (user?.notificationPrefs && user.notificationPrefs.postPlanNetworkNudge === false) {
      setNetworkPrompt(null);
      return;
    }
    const ac = new AbortController();
    void api<{ prompt: NetworkPromptDTO | null }>("/api/auth/network-prompt", { signal: ac.signal })
      .then((r) => {
        if (!ac.signal.aborted) setNetworkPrompt(r.prompt);
      })
      .catch(() => {
        if (!ac.signal.aborted) setNetworkPrompt(null);
      });
    return () => ac.abort();
  }, [user?.id, user?.notificationPrefs?.postPlanNetworkNudge]);

  // Persist the sheet filters whenever they change (day selection stays
  // transient — it's tied to the week strip, not a saved preference).
  useEffect(() => {
    try {
      localStorage.setItem(
        FEED_FILTERS_KEY,
        JSON.stringify({ selectedTag, nearbyOnly, selectedAgeRange, hideCancelled, networkOnly }),
      );
    } catch {
      /* storage unavailable — non-fatal */
    }
  }, [selectedTag, nearbyOnly, selectedAgeRange, hideCancelled, networkOnly]);

  // Drop the live filter state when the app is (re)opened — App.tsx dispatches
  // this on cold start and whenever the app returns to the foreground.
  useEffect(() => {
    function onReset() {
      setSelectedTag(EMPTY_FILTERS.selectedTag);
      setNearbyOnly(EMPTY_FILTERS.nearbyOnly);
      setSelectedAgeRange(EMPTY_FILTERS.selectedAgeRange);
      setHideCancelled(EMPTY_FILTERS.hideCancelled);
      setNetworkOnly(EMPTY_FILTERS.networkOnly);
    }
    window.addEventListener(FEED_FILTERS_RESET_EVENT, onReset);
    return () => window.removeEventListener(FEED_FILTERS_RESET_EVENT, onReset);
  }, []);

  useEffect(() => {
    if (!justPostedId) return;
    const posted = plans.find((p) => p.id === justPostedId);
    if (!posted) return;
    setView(isIdeaPlan(posted) ? "ideas" : "plans");
  }, [justPostedId, plans]);

  const activePlans = useMemo(() => {
    let list = plans ?? [];
    const today = planZoneToday();
    if (whenWindow !== "all") list = list.filter((p) => planMatchesWhen(p, whenWindow, today));
    if (selectedTag) list = list.filter((p) => p.tags.includes(selectedTag));
    if (nearbyOnly && user?.location) {
      list = list.filter((p) => p.distanceMiles != null && p.distanceMiles <= NEARBY_MILES);
    }
    if (selectedAgeRange) list = list.filter((p) => p.creator.ageRange === selectedAgeRange);
    if (selectedDayIso) list = list.filter((p) => p.date.slice(0, 10) === selectedDayIso);
    if (hideCancelled) list = list.filter((p) => !p.cancelledAt);
    if (networkOnly) {
      const networkIds = new Set(user?.networkUserIds ?? []);
      list = list.filter((p) => networkIds.has(p.creator.id));
    }
    // Cancelled and finished plans stay off the home feed. Past plans live on
    // the host's profile.
    list = list.filter((p) => !p.cancelledAt && !planBelongsInPast(p));

    const dated: PlanDTO[] = [];
    const anytimeIdeas: PlanDTO[] = [];
    const ideas: PlanDTO[] = [];
    for (const p of list) {
      if (isIdeaPlan(p)) ideas.push(p);
      const dateUnset = p.isFlexibleDate || p.date.startsWith(FLEXIBLE_DATE_PLACEHOLDER);
      if (isIdeaPlan(p) && dateUnset) anytimeIdeas.push(p);
      else dated.push(p);
    }
    const byWhen = (a: PlanDTO, b: PlanDTO) =>
      `${a.date}T${a.time || "23:59"}`.localeCompare(`${b.date}T${b.time || "23:59"}`);
    const nearbyFirst = (a: PlanDTO, b: PlanDTO) => {
      if (!user?.location) return byWhen(a, b);
      const aNear = a.distanceMiles != null && a.distanceMiles <= NEARBY_MILES ? 0 : 1;
      const bNear = b.distanceMiles != null && b.distanceMiles <= NEARBY_MILES ? 0 : 1;
      if (aNear !== bNear) return aNear - bNear;
      return byWhen(a, b);
    };
    dated.sort(nearbyFirst);
    anytimeIdeas.sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
    ideas.sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));

    // Ideas tab is ideas-only. Plans tab includes Just an Idea posts too —
    // dated ideas sit in the timeline; anytime ideas stay up top so 2099
    // placeholders don't bury them.
    const active = view === "ideas" ? ideas : [...anytimeIdeas, ...dated];
    if (user?.location) {
      const near = active.filter((p) => p.distanceMiles != null && p.distanceMiles <= NEARBY_MILES);
      const far = active.filter((p) => !(p.distanceMiles != null && p.distanceMiles <= NEARBY_MILES));
      active.splice(0, active.length, ...near, ...far);
    }
    // Plans you created or joined stay above everything else. Order inside
    // each group is unchanged (nearby, then soonest).
    if (user) {
      const mine = active.filter((p) => p.creator.id === user.id || p.myState === "going");
      const rest = active.filter((p) => p.creator.id !== user.id && p.myState !== "going");
      active.splice(0, active.length, ...mine, ...rest);
    }
    // A just-posted plan is pinned to the very top regardless of its date, so
    // the user immediately sees what they created.
    if (justPostedId) {
      const idx = active.findIndex((p) => p.id === justPostedId);
      if (idx > 0) {
        const [pinned] = active.splice(idx, 1);
        if (pinned) active.unshift(pinned);
      }
    }
    const feedPinned = active.filter((p) => p.feedPinned);
    if (feedPinned.length > 0) {
      const rest = active.filter((p) => !p.feedPinned);
      active.splice(0, active.length, ...feedPinned, ...rest);
    }
    return active;
  }, [plans, view, whenWindow, selectedTag, nearbyOnly, selectedAgeRange, selectedDayIso, hideCancelled, networkOnly, user?.id, user?.location, user?.networkUserIds, justPostedId]);

  const filteredPlans = activePlans;

  // Dots follow the same filters as the list, except the day you tapped.
  // A day with nothing you'd actually see stays blank.
  const calendarPlans = useMemo(() => {
    let list = plans ?? [];
    if (view === "ideas") list = list.filter((p) => isIdeaPlan(p));
    if (selectedTag) list = list.filter((p) => p.tags.includes(selectedTag));
    if (nearbyOnly && user?.location) {
      list = list.filter((p) => p.distanceMiles != null && p.distanceMiles <= NEARBY_MILES);
    }
    if (selectedAgeRange) list = list.filter((p) => p.creator.ageRange === selectedAgeRange);
    if (hideCancelled) list = list.filter((p) => !p.cancelledAt);
    if (networkOnly) {
      const networkIds = new Set(user?.networkUserIds ?? []);
      list = list.filter((p) => networkIds.has(p.creator.id));
    }
    return list.filter((p) => !p.cancelledAt && !planBelongsInPast(p));
  }, [plans, view, selectedTag, nearbyOnly, selectedAgeRange, hideCancelled, networkOnly, user?.location, user?.networkUserIds]);


  const activeFilterCount =
    (selectedTag ? 1 : 0) +
    (nearbyOnly ? 1 : 0) +
    (selectedAgeRange ? 1 : 0) +
    (hideCancelled ? 1 : 0) +
    (networkOnly ? 1 : 0);
  const hasSheetFilters = activeFilterCount > 0 || selectedDayIso !== null;
  const cityQuiet = (plans ?? []).every((p) => Boolean(p.cancelledAt) || planBelongsInPast(p));
  const showSpark =
    Boolean(user?.onboardingComplete) &&
    (firstRunSpark || (cityQuiet && !hasSheetFilters && !quietSparkDismissed));

  if (!feedReady) {
    return (
      <main className="app-shell app-shell--wide app-shell--with-nav app-shell--with-topbar">
        <div className="feed-skeleton" aria-hidden="true">
          <div className="feed-skeleton-strip" />
          <div className="feed-skeleton-card" />
          <div className="feed-skeleton-card" />
        </div>
      </main>
    );
  }

  return (
    <main className="app-shell app-shell--wide app-shell--with-nav app-shell--with-topbar">
      <div
        ref={indicatorRef}
        className="feed-pull-indicator"
        aria-hidden={!refreshing}
        role={refreshing ? "status" : undefined}
        aria-label={refreshing ? "Refreshing" : undefined}
      >
        <span className="feed-pull-spinner" />
      </div>

      <div ref={contentRef} className="feed-pull-content">
        <WeekStrip
          plans={calendarPlans}
          selectedDayIso={selectedDayIso}
          onSelectDay={setSelectedDayIso}
        />

        <div className="feed-divider" />

        <div className="feed-when" role="tablist" aria-label="When">
          {WHEN_PILLS.map((pill) => (
            <button
              key={pill.id}
              type="button"
              role="tab"
              aria-selected={whenWindow === pill.id}
              className={whenWindow === pill.id ? "is-active" : ""}
              onClick={() => setWhenWindow(pill.id)}
            >
              {pill.label}
            </button>
          ))}
        </div>

        <div className="feed-toolbar">
          <div className="segmented segmented-feed-view" role="group" aria-label="Feed">
            <button
              type="button"
              aria-pressed={view === "plans"}
              className={view === "plans" ? "is-active" : ""}
              onClick={() => setView("plans")}
            >
              All Plans
            </button>
            <button
              type="button"
              aria-pressed={view === "ideas"}
              className={view === "ideas" ? "is-active" : ""}
              onClick={() => setView("ideas")}
            >
              Ideas
            </button>
          </div>
          <button
            type="button"
            className={`feed-filter-btn ${activeFilterCount > 0 ? "is-active" : ""}`}
            onClick={() => setFilterOpen(true)}
            aria-label={activeFilterCount > 0 ? `Filters, ${activeFilterCount} active` : "Filters"}
            aria-pressed={activeFilterCount > 0}
          >
            <SlidersHorizontal size={18} strokeWidth={2} />
            {activeFilterCount > 0 && <span className="page-filter-count">{activeFilterCount}</span>}
          </button>
        </div>

        {networkPrompt && (
          <NetworkPromptModal
            prompt={networkPrompt}
            onClose={() => setNetworkPrompt(null)}
            onUpdated={(me: MeDTO) => setUser(me)}
          />
        )}

        <div id="feed-plans">
          {showSpark ? (
            <PostPlanPrompt
              preferIdea={view === "ideas"}
              onDismiss={() => {
                setFirstRunSpark(false);
                try {
                  localStorage.setItem(POST_PLAN_PROMPT_KEY, "1");
                } catch {
                  /* private mode */
                }
                if (cityQuiet) setQuietSparkDismissed(true);
              }}
            />
          ) : null}
          {filteredPlans.length === 0 && !showSpark ? (
            <FeedEmptyState
              view={view}
              hasAnyPlans={(plans?.length ?? 0) > 0}
              hasFilters={activeFilterCount > 0 || selectedDayIso !== null}
              onClearFilters={() => {
                setSelectedTag(null);
                setNearbyOnly(false);
                setSelectedAgeRange(null);
                setSelectedDayIso(null);
                setHideCancelled(false);
              }}
            />
          ) : filteredPlans.length === 0 ? null : (
            <div className="plan-grid">
              {filteredPlans.map((plan, index) => {
                const farther =
                  Boolean(user?.location) &&
                  !(plan.distanceMiles != null && plan.distanceMiles <= NEARBY_MILES);
                const prev = index > 0 ? filteredPlans[index - 1] : null;
                const prevNear =
                  prev != null &&
                  prev.distanceMiles != null &&
                  prev.distanceMiles <= NEARBY_MILES;
                const showFartherLabel = farther && (index === 0 || prevNear);
                return (
                  <div key={plan.id} className={showFartherLabel ? "plan-grid-farther" : undefined}>
                    <PlanCard plan={plan} onPlanRefresh={refreshPlans} />
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {postSuccessId && (
        <PostSuccessSheet
          onInvite={() => {
            setInviteForPlanId(postSuccessId);
            setPostSuccessId(null);
          }}
          onDone={() => setPostSuccessId(null)}
        />
      )}

      {inviteForPlanId && (
        <InviteSheet
          planId={inviteForPlanId}
          planTitle={
            plans.find((p) => p.id === inviteForPlanId)?.title ||
            (inviteForPlanId === justPostedId ? justPostedTitle : "") ||
            "your plan"
          }
          onClose={() => setInviteForPlanId(null)}
        />
      )}

      {filterOpen && (
        <FilterSheet
          hasLocation={Boolean(user?.location)}
          userInterests={user?.interests ?? []}
          selectedTag={selectedTag}
          nearbyOnly={nearbyOnly}
          selectedAgeRange={selectedAgeRange}
          hideCancelled={hideCancelled}
          networkOnly={networkOnly}
          onTagChange={setSelectedTag}
          onNearbyOnlyChange={setNearbyOnly}
          onAgeRangeChange={setSelectedAgeRange}
          onHideCancelledChange={setHideCancelled}
          onNetworkOnlyChange={setNetworkOnly}
          onClose={() => setFilterOpen(false)}
          onClear={() => {
            setSelectedTag(null);
            setNearbyOnly(false);
            setSelectedAgeRange(null);
            setHideCancelled(false);
            setNetworkOnly(false);
          }}
        />
      )}
    </main>
  );
}

function FeedEmptyState({
  view,
  hasAnyPlans,
  hasFilters,
  onClearFilters,
}: {
  view: "plans" | "ideas";
  hasAnyPlans: boolean;
  hasFilters: boolean;
  onClearFilters: () => void;
}) {
  // Pick copy based on what's actually causing the empty result.
  let headline: string;
  let body: string;
  if (hasFilters) {
    headline = "Nothing in that slice.";
    body = "Loosen it up — more of the city is out there.";
  } else if (view === "ideas") {
    headline = "Just an idea.";
    body = "A casual thought — see who’s down before committing to anything.";
  } else if (hasAnyPlans) {
    headline = "Quiet around here.";
    body = "Toss one out. We’ll let you know when someone’s in.";
  } else {
    headline = "Quiet around here.";
    body = "A casual thought is enough — coffee, a walk, whoever’s around.";
  }

  return (
    <EmptyCard
      icon={<Coffee size={22} strokeWidth={1.6} color="var(--muted)" />}
      title={headline}
      body={body}
      cta={{ to: view === "ideas" ? "/plans/new?kind=idea" : "/plans/new?kind=plan", label: view === "ideas" ? "Share an idea" : "Post a plan" }}
      footer={
        hasFilters ? (
          <div className="feed-empty-actions">
            <button type="button" className="btn-secondary" onClick={onClearFilters}>
              Clear filters
            </button>
          </div>
        ) : null
      }
    />
  );
}

const PLAN_EXAMPLES = [
  {
    title: "Happy hour after work",
    hint: "Thursday · 5:30",
    blurb:
      "Anyone free Thursday around 5:30? Thinking somewhere in Rittenhouse, one drink and we’ll see.",
    Icon: Wine,
  },
  {
    title: "Try a workout class",
    hint: "Morning · beginners",
    blurb:
      "Been meaning to try the 7am class at [studio] and need someone to hold me to it. Beginners welcome, I’m one of them.",
    Icon: Dumbbell,
  },
  {
    title: "Dinner somewhere new",
    hint: "This week · any night",
    blurb:
      "Want to try [restaurant] this week. Finally. Open to any night, just want a reason to go.",
    Icon: UtensilsCrossed,
  },
];

/** Starter examples for a first post, and again when Home is actually empty. */
function PostPlanPrompt({
  preferIdea,
  onDismiss,
}: {
  preferIdea: boolean;
  onDismiss: () => void;
}) {
  const kind = preferIdea ? "idea" : "plan";
  return (
    <section className="post-plan-prompt" aria-label="Post a plan">
      <div className="post-plan-prompt-head">
        <div>
          <p className="post-plan-prompt-kicker">Easy start</p>
          <h2>Make a plan, any plan</h2>
        </div>
        <button type="button" className="post-plan-prompt-later" onClick={onDismiss}>
          Maybe later
        </button>
      </div>
      <p className="post-plan-prompt-sub">Pick a spark. Tweak it. Post it.</p>
      <div className="post-plan-prompt-list">
        {PLAN_EXAMPLES.map((example) => (
          <Link
            key={example.title}
            className="post-plan-prompt-example"
            to={`/plans/new?kind=${kind}&title=${encodeURIComponent(example.title)}&desc=${encodeURIComponent(example.blurb)}`}
            onClick={onDismiss}
          >
            <span className="post-plan-prompt-icon" aria-hidden="true">
              <example.Icon size={20} strokeWidth={1.8} />
            </span>
            <span className="post-plan-prompt-copy">
              <strong>{example.title}</strong>
              <small>{example.hint}</small>
            </span>
            <ChevronRight size={18} aria-hidden="true" />
          </Link>
        ))}
      </div>
      <Link className="post-plan-prompt-blank" to={`/plans/new?kind=${kind}`} onClick={onDismiss}>
        Or start from scratch
      </Link>
    </section>
  );
}

