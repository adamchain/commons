import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  AlarmClock,
  ArrowLeft,
  Bell,
  Calendar,
  CheckCircle2,
  Handshake,
  Lightbulb,
  Mail,
  MessageCircle,
  Newspaper,
  PartyPopper,
  RefreshCw,
  Search,
  Shield,
  Unlock,
  X,
  UserPlus,
  UserRound,
  Users,
  AlertTriangle,
  Frown,
  Pin,
  Hand,
  Clock,
  Download,
} from "lucide-react";
import { api } from "../api/http";
import { storeUrlForDevice } from "../lib/appStore";
import { Avatar } from "../components/Avatar";
import { EmptyCard } from "../components/ui";
import { useAuth } from "../context/AuthContext";
import { withoutMarkedDemoPlans } from "../lib/demoPlans";
import { planPhotoUrl } from "../components/CoverThumb";
import { formatPlanDate, formatRelative } from "../lib/format";
import type { NavFromState } from "../lib/navState";
import type { NotificationDTO, NotificationKind, PlanDTO } from "../types/shared";

/**
 * In-app notification feed. Backed by /api/notifications — server emits events
 * gated by each user's NotificationPrefs. Tap a row to deep-link to the
 * relevant plan or chat. Unread rows stay unread until Mark all as read.
 */
export function NotificationsPage() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const [items, setItems] = useState<NotificationDTO[] | null>(null);
  const [tab, setTab] = useState<"activity" | "requests">("activity");
  // F.8 — the empty state reads differently once you're actually plugged
  // into a plan; find out before deciding which warm line to show.
  const [hasPlans, setHasPlans] = useState(false);
  const [digestPlans, setDigestPlans] = useState<PlanDTO[]>([]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const r = await api<{ notifications: NotificationDTO[] }>("/api/notifications");
        if (!alive) return;
        setItems(r.notifications);
      } catch {
        if (alive) setItems([]);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!user) return;
    void api<PlanDTO[]>("/api/plans")
      .then((plans) => {
        const live = withoutMarkedDemoPlans(plans);
        setDigestPlans(live);
        setHasPlans(live.some((p) => p.creator.id === user.id || p.myState !== null));
      })
      .catch(() => {
        setDigestPlans([]);
        setHasPlans(false);
      });
  }, [user]);

  const sorted = useMemo(() => {
    if (!items) return [];
    // Keep "needs a new host" pings easy to find — unread up-for-grabs float first.
    return [...items].sort((a, b) => {
      const aGrab = a.kind === "planUpForGrabs" && a.readAt === null ? 1 : 0;
      const bGrab = b.kind === "planUpForGrabs" && b.readAt === null ? 1 : 0;
      if (aGrab !== bGrab) return bGrab - aGrab;
      return b.createdAt.localeCompare(a.createdAt);
    });
  }, [items]);

  const requests = sorted.filter((n) => REQUEST_KINDS.has(n.kind));
  const activity = sorted.filter((n) => !REQUEST_KINDS.has(n.kind));
  const visible = tab === "requests" ? requests : activity;
  const unreadCount = sorted.filter((n) => n.readAt === null).length;
  const requestUnread = requests.some((n) => n.readAt === null);
  const planById = useMemo(() => new Map(digestPlans.map((plan) => [plan.id, plan])), [digestPlans]);
  const happened = activity.filter((n) => n.kind === "didThisHappen" && n.planId);
  const catchUp = happened.length >= 2 ? happened : [];
  const catchUpIds = new Set(catchUp.map((n) => n.id));
  const aboutPlans = activity.filter(
    (n) =>
      !catchUpIds.has(n.id) &&
      (n.kind === "didThisHappen" || n.kind === "planStillOn" || n.kind === "planHandoff"),
  );
  const earlier = activity.filter(
    (n) =>
      !catchUpIds.has(n.id) &&
      n.kind !== "didThisHappen" &&
      n.kind !== "planStillOn" &&
      n.kind !== "planHandoff",
  );
  const earlierRows = groupJoinAlerts(earlier, planById);

  async function markAllRead() {
    if (!items || items.every((n) => n.readAt !== null)) return;
    const previous = items;
    const seenAt = new Date().toISOString();
    setItems(items.map((n) => ({ ...n, readAt: n.readAt ?? seenAt })));
    try {
      await api("/api/notifications/read", { method: "POST" });
      window.dispatchEvent(new CustomEvent("commons:notifications-changed"));
    } catch {
      setItems(previous);
    }
  }

  async function clearAll() {
    const previous = items;
    setItems([]);
    try {
      await api("/api/notifications/clear", { method: "POST" });
      window.dispatchEvent(new CustomEvent("commons:notifications-changed"));
    } catch {
      setItems(previous);
    }
  }

  function dismiss(id: string) {
    dismissMany([id]);
  }

  function dismissMany(ids: string[]) {
    const drop = new Set(ids);
    setItems((prev) => (prev ?? []).filter((n) => !drop.has(n.id)));
    void Promise.all(ids.map((id) => api(`/api/notifications/${id}`, { method: "DELETE" })))
      .then(() => window.dispatchEvent(new CustomEvent("commons:notifications-changed")))
      .catch(() => undefined);
  }

  if (items === null) {
    return (
      <main className="app-shell app-shell--mid app-shell--with-nav notif-page">
        <div className="notif-masthead">
          <header className="app-header app-header--minimal notif-header">
            <button
              type="button"
              className="back-circle"
              aria-label="Back"
              onClick={() => {
                if (window.history.length > 1) navigate(-1);
                else navigate("/");
              }}
            >
              <ArrowLeft size={18} strokeWidth={2} aria-hidden="true" />
            </button>
          </header>
          <h1 className="notif-page-title">Notifications</h1>
        </div>
        <div className="feed-skeleton" aria-busy="true" aria-label="Loading notifications">
          <div className="feed-skeleton-card" />
          <div className="feed-skeleton-card" />
          <div className="feed-skeleton-card" />
        </div>
      </main>
    );
  }

  return (
    <main className="app-shell app-shell--mid app-shell--with-nav notif-page">
      <div className="notif-masthead">
        <header className="app-header app-header--minimal notif-header">
          <button
            type="button"
            className="back-circle"
            aria-label="Back"
            onClick={() => {
              if (window.history.length > 1) navigate(-1);
              else navigate("/");
            }}
          >
            <ArrowLeft size={18} strokeWidth={2} aria-hidden="true" />
          </button>
        </header>
        <div className="notif-title-row">
          <h1 className="notif-page-title">Notifications</h1>
        </div>
      </div>

      {sorted.length > 0 && (
        <div className="segmented segmented-feed-view notif-tabs" role="tablist" aria-label="Notification sections">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "activity"}
            className={tab === "activity" ? "is-active" : ""}
            onClick={() => setTab("activity")}
          >
            Activity
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "requests"}
            className={tab === "requests" ? "is-active" : ""}
            onClick={() => setTab("requests")}
          >
            Requests
            {requestUnread && <span className="notif-tab-dot" aria-label="Unread requests" />}
          </button>
        </div>
      )}

      {sorted.length > 0 && (
        <div className="notif-toolbar">
          <span className="notif-toolbar-count">
            {unreadCount > 0 ? `${unreadCount} unread` : "All read"}
          </span>
          <div className="notif-toolbar-actions">
            <button
              type="button"
              className="notif-toolbar-link"
              disabled={unreadCount === 0}
              onClick={() => void markAllRead()}
            >
              Mark all as read
            </button>
            <button
              type="button"
              className="notif-toolbar-link notif-toolbar-link--accent"
              onClick={() => void clearAll()}
            >
              Clear all
            </button>
          </div>
        </div>
      )}

      {sorted.length === 0 ? (
        <EmptyCard
          icon={<Bell size={22} strokeWidth={1.6} color="var(--muted)" />}
          title="It's quiet in here."
          body={
            hasPlans
              ? "We'll nudge you when something stirs."
              : "Go get into something — then we'll have news."
          }
          cta={hasPlans ? undefined : { to: "/", label: "See what's happening" }}
        />
      ) : visible.length === 0 ? (
        <p className="notif-tab-empty">
          {tab === "requests" ? "No requests right now." : "Nothing new in activity."}
        </p>
      ) : (
        tab === "requests" ? (
          <section className="notif-section">
            <div className="notif-list notif-card">
              {visible.map((n) => (
                <NotifRow
                  key={n.id}
                  item={n}
                  digestPlans={digestPlans}
                  onOpen={() => recordOpen(n.id)}
                  onDismiss={() => dismiss(n.id)}
                />
              ))}
            </div>
          </section>
        ) : (
          <>
            {(catchUp.length > 0 || aboutPlans.length > 0) && (
              <section className="notif-section">
                <h2 className="notif-section-label">About your plans</h2>
                {catchUp.length > 0 && (
                  <CatchUpCard items={catchUp} planById={planById} onOpen={recordOpen} />
                )}
                {aboutPlans.length > 0 && (
                  <div className="notif-list notif-card">
                    {aboutPlans.map((n) => (
                      <PlanPromptRow
                        key={n.id}
                        item={n}
                        plan={n.planId ? planById.get(n.planId) : undefined}
                        onOpen={() => recordOpen(n.id)}
                      />
                    ))}
                  </div>
                )}
              </section>
            )}
            {earlier.length > 0 && (
              <section className="notif-section">
                <h2 className="notif-section-label">Earlier</h2>
                <div className="notif-list notif-card">
                  {earlierRows.map((row) => (
                    <NotifRow
                      key={row.item.id}
                      item={row.item}
                      digestPlans={digestPlans}
                      onOpen={() => row.ids.forEach((id) => recordOpen(id))}
                      onDismiss={() => dismissMany(row.ids)}
                    />
                  ))}
                </div>
              </section>
            )}
          </>
        )
      )}
    </main>
  );
}

function recordOpen(id: string) {
  void api(`/api/notifications/${id}/open`, { method: "POST" }).catch(() => undefined);
}

function groupJoinAlerts(
  items: NotificationDTO[],
  planById: Map<string, PlanDTO>,
): { item: NotificationDTO; ids: string[] }[] {
  const groups = new Map<string, NotificationDTO[]>();
  for (const item of items) {
    if (item.kind !== "someoneJoinedYourPlan" || !item.planId) continue;
    const key = `${item.planId}:${/interested/i.test(item.body) ? "interested" : "joined"}`;
    const list = groups.get(key) ?? [];
    list.push(item);
    groups.set(key, list);
  }
  const seen = new Set<string>();
  const rows: { item: NotificationDTO; ids: string[] }[] = [];
  for (const item of items) {
    if (item.kind === "someoneJoinedYourPlan" && item.planId) {
      const key = `${item.planId}:${/interested/i.test(item.body) ? "interested" : "joined"}`;
      const group = groups.get(key) ?? [item];
      if (group.length >= 2) {
        if (seen.has(key)) continue;
        seen.add(key);
        const title = planById.get(item.planId)?.title || titleFromBody(item.body);
        const interested = /interested/i.test(item.body);
        const first = group[0]!;
        rows.push({
          ids: group.map((n) => n.id),
          item: {
            ...first,
            body: interested
              ? `${group.length} people are interested in your plan "${title}"`
              : `${group.length} people joined your plan "${title}"`,
            readAt: group.every((n) => n.readAt !== null) ? first.readAt : null,
          },
        });
        continue;
      }
    }
    rows.push({ item, ids: [item.id] });
  }
  return rows;
}

function promptKicker(kind: NotificationKind): string {
  if (kind === "didThisHappen") return "Did it happen?";
  if (kind === "planStillOn") return "Still on?";
  return "It's gone quiet";
}

function titleFromBody(body: string): string {
  return body.match(/"([^"]+)"/)?.[1] ?? body;
}

function planMeta(plan: PlanDTO | undefined, kind: NotificationKind): string {
  if (!plan) return "";
  const when = formatPlanDate(plan.date, {
    isFlexibleDate: plan.isFlexibleDate,
    isThisWeek: plan.isThisWeek,
  });
  const count = plan.participants.going.length;
  if (kind === "didThisHappen") return count > 0 ? `${when} · ${count} were in` : when;
  if (kind === "planStillOn") return count > 0 ? `${when} · ${count} in` : when;
  return when;
}

function PlanThumb({ plan }: { plan?: PlanDTO }) {
  const src = plan ? planPhotoUrl(plan) : null;
  if (src) return <img className="notif-plan-thumb" src={src} alt="" />;
  return <span className="notif-plan-thumb" aria-hidden="true" />;
}

function PlanPromptRow({
  item,
  plan,
  hideKicker = false,
  onOpen,
}: {
  item: NotificationDTO;
  plan?: PlanDTO;
  hideKicker?: boolean;
  onOpen?: () => void;
}) {
  const navigate = useNavigate();
  const title = plan?.title || titleFromBody(item.body);
  const meta = planMeta(plan, item.kind);
  return (
    <div className={`notif-plan-row${item.readAt === null ? " is-unread" : ""}`}>
      <button
        type="button"
        className="notif-plan-open"
        onClick={() => {
          onOpen?.();
          if (item.planId) navigate(`/plans/${item.planId}`, { state: { from: "notifications" } satisfies NavFromState });
        }}
      >
        <PlanThumb plan={plan} />
        <span className="notif-plan-copy">
          {hideKicker ? null : <span className="notif-plan-kicker">{promptKicker(item.kind)}</span>}
          <span className="notif-plan-name">{title}</span>
          {meta ? <span className="notif-plan-meta">{meta}</span> : null}
        </span>
      </button>
      {item.kind === "didThisHappen" && item.planId && <DidHappenActions planId={item.planId} />}
      {item.kind === "planStillOn" && item.planId && <StillOnActions planId={item.planId} />}
      {item.kind === "planHandoff" && item.planId && (
        <Link className="notif-answer notif-answer--no" to={`/plans/new?fromPlanId=${item.planId}`}>
          Post it yourself
        </Link>
      )}
      {item.readAt === null && <span className="notif-row-unread" aria-label="Unread" />}
    </div>
  );
}

function CatchUpCard({
  items,
  planById,
  onOpen,
}: {
  items: NotificationDTO[];
  planById: Map<string, PlanDTO>;
  onOpen: (id: string) => void;
}) {
  return (
    <article className="notif-card notif-catchup">
      <p className="notif-plan-kicker">Quick catch-up</p>
      <h3 className="notif-catchup-title">Did these {items.length} plans happen?</h3>
      <p className="notif-catchup-copy">A tap each. Say yes and you can invite everyone back for the next one.</p>
      <div className="notif-list">
        {items.map((item) => (
          <PlanPromptRow
            key={item.id}
            item={item}
            plan={item.planId ? planById.get(item.planId) : undefined}
            hideKicker
            onOpen={() => onOpen(item.id)}
          />
        ))}
      </div>
    </article>
  );
}

function NotifRow({
  item,
  digestPlans,
  onOpen,
  onDismiss,
}: {
  item: NotificationDTO;
  digestPlans: PlanDTO[];
  onOpen?: () => void;
  onDismiss: () => void;
}) {
  const href = item.kind === "appUpdate" ? null : hrefFor(item);
  const storeHref = item.kind === "appUpdate" ? storeUrlForDevice() : null;
  const isGrabs = item.kind === "planUpForGrabs";
  const isNetworkAdd =
    item.kind === "networkRequest" &&
    Boolean(item.profileUserId) &&
    /added you|wants to add you|accept to connect/i.test(item.body);
  const inner = (
    <>
      {item.actor ? (
        <Avatar
          seed={item.actor.avatarSeed}
          style={item.actor.avatarStyle}
          photoDataUrl={item.actor.avatarPhotoDataUrl}
          params={item.actor.avatarParams}
          name={item.actor.firstName}
          size="md"
        />
      ) : (
        <span className="notif-row-icon" aria-hidden="true">
          {iconFor(item.kind)}
        </span>
      )}
      <div className="notif-row-body">
        {item.kind === "weeklyFridayDigest" ? (
          <DigestCopy body={item.body} planIds={item.planIds} digestPlans={digestPlans} onOpen={onOpen} />
        ) : (
          <div className="notif-row-title">{item.body}</div>
        )}
        {isGrabs && <span className="notif-row-cta">Take over hosting</span>}
        {item.kind === "didThisHappen" && item.planId && <DidHappenActions planId={item.planId} />}
        {item.kind === "planStillOn" && item.planId && <StillOnActions planId={item.planId} />}
        {item.kind === "planHandoff" && <span className="notif-row-cta">Post it yourself</span>}
        {storeHref && <span className="notif-row-cta">Update</span>}
        {isNetworkAdd && item.profileUserId && (
          <NetworkRespond userId={item.profileUserId} resolution={item.resolution} />
        )}
        <div className="notif-row-sub">{formatRelative(item.createdAt)}</div>
      </div>
      {item.readAt === null && <span className="notif-row-unread" aria-label="Unread" />}
      <button
        type="button"
        className="notif-row-dismiss"
        aria-label="Dismiss notification"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onDismiss();
        }}
      >
        <X size={16} strokeWidth={2} aria-hidden="true" />
      </button>
    </>
  );
  const rowClass = `notif-row${isGrabs ? " notif-row--grabs" : ""}${item.kind === "weeklyFridayDigest" ? " notif-row--digest" : ""}${item.readAt === null ? " is-unread" : ""}`;
  if (storeHref) {
    return (
      <a href={storeHref} className={rowClass} target="_blank" rel="noreferrer" onClick={() => onOpen?.()}>
        {inner}
      </a>
    );
  }
  if (href) {
    const linkState: NavFromState = { from: "notifications" };
    return (
      <Link
        to={href}
        state={linkState}
        className={rowClass}
        onClick={() => onOpen?.()}
      >
        {inner}
      </Link>
    );
  }
  return (
    <div className={rowClass}>
      {inner}
    </div>
  );
}

function hrefFor(n: NotificationDTO): string | null {
  if (n.kind === "newGroupChatMessage" && n.communityId && !n.planId) {
    return n.conversationId ? `/communities/${n.communityId}/chat` : `/communities/${n.communityId}`;
  }
  if (n.kind === "newGroupChatMessage" && n.profileUserId && !n.planId) return `/dm/${n.profileUserId}`;
  if (
    n.kind === "newGroupChatMessage" &&
    n.conversationId &&
    !n.planId &&
    !n.communityId &&
    !n.profileUserId
  ) {
    return `/chats/${n.conversationId}`;
  }
  if (n.kind === "newGroupChatMessage" && n.planId) return `/plans/${n.planId}/chat`;
  if (n.kind === "weeklyFridayDigest") return null;
  if (n.kind === "welcome") return "/settings/interests";
  if (n.kind === "helpReply") return "/helpchat";
  // Network request/accept link to the other person's profile, where the
  // Accept / connected state lives.
  if ((n.kind === "networkRequest" || n.kind === "networkAccepted") && n.profileUserId) {
    return `/profile/${n.profileUserId}`;
  }
  // A new community waiting on COMMONS admin review opens the review queue.
  if (n.kind === "communityReview") return "/admin?page=communities#communities-review";
  // Join requests and posts waiting on the organizer open the dashboard queue.
  if (n.kind === "communityJoinRequest" && n.communityId) {
    return `/communities/${n.communityId}/dashboard?section=requests`;
  }
  if (n.kind === "communityPostPending" && n.communityId) {
    return `/communities/${n.communityId}/dashboard?section=bulletin`;
  }
  if (n.kind === "communityBulletinPosted" && n.communityId) {
    return `/communities/${n.communityId}?tab=bulletin`;
  }
  if (
    n.communityId &&
    (n.kind === "communityRequestApproved" ||
      n.kind === "communityRequestDeclined" ||
      n.kind === "communityPlanPosted")
  ) {
    return `/communities/${n.communityId}`;
  }
  // A join or interested ping on a community plan still opens the plan.
  if (n.planId) return `/plans/${n.planId}`;
  if (n.communityId) return `/communities/${n.communityId}`;
  return null;
}

const REQUEST_KINDS = new Set<NotificationKind>([
  "networkRequest",
  "communityJoinRequest",
  "communityPostPending",
]);

function parseDigest(body: string): { kicker: string; headline: string; items: string[] } {
  const withBreaks = body.replace(/\s*•\s*/g, "\n• ");
  const lines = withBreaks
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
  const items = lines
    .filter((line) => /^[•\-*]/.test(line))
    .map((line) => line.replace(/^[•\-*]\s*/, "").trim())
    .filter(Boolean);
  const headline = lines.find((line) => !/^[•\-*]/.test(line)) || "This week in Philly";
  const kicker = /monday roundup/i.test(headline) ? "Monday roundup" : "Weekly roundup";
  return { kicker, headline, items };
}

function DigestCopy({
  body,
  planIds,
  digestPlans,
  onOpen,
}: {
  body: string;
  planIds?: string[];
  digestPlans: PlanDTO[];
  onOpen?: () => void;
}) {
  const { kicker, headline, items } = parseDigest(body);
  const byTitle = new Map(digestPlans.map((p) => [p.title.trim().toLowerCase(), p.id]));
  const linkState: NavFromState = { from: "notifications" };
  return (
    <div className="notif-digest">
      <p className="notif-digest-kicker">{kicker}</p>
      <p className="notif-row-title">{headline}</p>
      {items.length > 0 ? (
        <ul className="notif-digest-list">
          {items.map((item, i) => {
            const planId = planIds?.[i] ?? byTitle.get(item.trim().toLowerCase());
            return (
              <li key={`${item}-${i}`}>
                {planId ? (
                  <Link className="notif-digest-item" to={`/plans/${planId}`} state={linkState} onClick={() => onOpen?.()}>
                    {item}
                  </Link>
                ) : (
                  item
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

function NetworkRespond({
  userId,
  resolution,
}: {
  userId: string;
  resolution?: "accepted" | "closed";
}) {
  const [state, setState] = useState<"idle" | "ok" | "no" | "err">(
    resolution === "accepted" ? "ok" : resolution === "closed" ? "no" : "idle",
  );
  async function respond(
    path: "network-accept" | "network-decline",
    e: { preventDefault(): void; stopPropagation(): void },
  ) {
    e.preventDefault();
    e.stopPropagation();
    try {
      await api(`/api/auth/${path}`, {
        method: "POST",
        body: JSON.stringify({ userId }),
      });
      setState(path === "network-accept" ? "ok" : "no");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (path === "network-accept" && /No pending request/i.test(msg)) {
        setState("ok");
        return;
      }
      setState("err");
    }
  }
  if (state === "ok") return <span className="notif-row-cta notif-row-cta--done">You're connected</span>;
  if (state === "no") {
    return (
      <span className="notif-row-cta notif-row-cta--done">
        {resolution === "closed" ? "Request closed" : "Declined"}
      </span>
    );
  }
  return (
    <span className="notif-row-actions">
      <button type="button" className="notif-row-cta notif-row-accept" onClick={(e) => void respond("network-accept", e)}>
        {state === "err" ? "Try again" : "Accept"}
      </button>
      <button type="button" className="notif-row-cta notif-row-decline" onClick={(e) => void respond("network-decline", e)}>
        Decline
      </button>
    </span>
  );
}

function DidHappenActions({ planId }: { planId: string }) {
  const [answer, setAnswer] = useState<"yes" | "no" | null>(null);
  const [busy, setBusy] = useState(false);

  async function choose(outcome: "yes" | "no") {
    if (busy) return;
    setBusy(true);
    try {
      await api(`/api/plans/${planId}/happened-outcome`, {
        method: "POST",
        body: JSON.stringify({ outcome }),
      });
      setAnswer(outcome);
    } catch {
      setBusy(false);
    }
  }

  if (answer === "no") return <span className="notif-row-cta notif-row-cta--done">No, it didn't</span>;
  if (answer === "yes") return <span className="notif-row-cta notif-row-cta--done">Yes, it happened</span>;
  return (
    <span className="notif-row-actions">
      <button type="button" className="notif-answer notif-answer--yes" disabled={busy} onClick={(e) => { e.preventDefault(); e.stopPropagation(); void choose("yes"); }}>
        Yes
      </button>
      <button type="button" className="notif-answer notif-answer--no" disabled={busy} onClick={(e) => { e.preventDefault(); e.stopPropagation(); void choose("no"); }}>
        No
      </button>
    </span>
  );
}

function StillOnActions({ planId }: { planId: string }) {
  const [answer, setAnswer] = useState<"yes" | "no" | null>(null);
  const [busy, setBusy] = useState(false);

  async function choose(next: "yes" | "no") {
    if (busy) return;
    setBusy(true);
    try {
      await api(`/api/plans/${planId}/still-on`, {
        method: "POST",
        body: JSON.stringify({ answer: next }),
      });
      setAnswer(next);
    } catch {
      setBusy(false);
    }
  }

  if (answer === "yes") return <span className="notif-row-cta notif-row-cta--done">Still on</span>;
  if (answer === "no") return <span className="notif-row-cta notif-row-cta--done">Wrapped up</span>;
  return (
    <span className="notif-row-actions">
      <button type="button" className="notif-answer notif-answer--yes" disabled={busy} onClick={(e) => { e.preventDefault(); e.stopPropagation(); void choose("yes"); }}>
        Still on
      </button>
      <button type="button" className="notif-answer notif-answer--no" disabled={busy} onClick={(e) => { e.preventDefault(); e.stopPropagation(); void choose("no"); }}>
        Wrap it up
      </button>
    </span>
  );
}

function iconFor(kind: NotificationKind): ReactNode {
  const props = { size: 18 as const, strokeWidth: 1.7 as const, color: "var(--ink)" };
  switch (kind) {
    case "someoneJoinedYourPlan":
      return <UserRound {...props} />;
    case "planTomorrow":
    case "planDayOf":
      return <Calendar {...props} />;
    case "planInTwoHours":
      return <AlarmClock {...props} />;
    case "interestedNudge":
      return <Lightbulb {...props} />;
    case "planFullInterested":
      return <Calendar {...props} />;
    case "didThisHappen":
    case "planStillOn":
      return <CheckCircle2 {...props} />;
    case "planHandoff":
      return <Hand {...props} />;
    case "interestMatch":
      return <Lightbulb {...props} />;
    case "planSpotReopen":
      return <Unlock {...props} />;
    case "newGroupChatMessage":
      return <MessageCircle {...props} />;
    case "postPlanNetworkNudge":
      return <Handshake {...props} />;
    case "planCancellation":
      return <AlertTriangle {...props} />;
    case "weeklyFridayDigest":
      return <Newspaper {...props} />;
    case "lookingForRecovery":
      return <Search {...props} />;
    case "planTimeProposed":
      return <Clock {...props} />;
    case "planTimeChanged":
      return <RefreshCw {...props} />;
    case "planInvite":
      return <Mail {...props} />;
    case "planUpForGrabs":
      return <Hand {...props} color="var(--red)" />;
    case "networkRequest":
      return <UserPlus {...props} />;
    case "networkAccepted":
      return <Handshake {...props} />;
    case "communityJoinRequest":
      return <UserPlus {...props} />;
    case "communityPostPending":
      return <MessageCircle {...props} />;
    case "communityRequestApproved":
      return <PartyPopper {...props} />;
    case "communityRequestDeclined":
      return <Frown {...props} />;
    case "communityPlanPosted":
      return <Pin {...props} />;
    case "communityBulletinPosted":
      return <MessageCircle {...props} />;
    case "welcome":
      return <Users {...props} />;
    case "appUpdate":
      return <Download {...props} />;
    case "communityReview":
      return <Shield {...props} />;
    case "helpReply":
      return <MessageCircle {...props} />;
  }
}
