import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Calendar, Check, ChevronRight, ExternalLink, Hand, Pencil, Send, UserPlus, X } from "lucide-react";
import { api, parseApiError } from "../api/http";
import { Avatar } from "../components/Avatar";
import { IdeaCoverFallback, planPhotoUrl } from "../components/CoverThumb";
import { GetThereSheet } from "../components/GetThereSheet";
import { InviteSheet } from "../components/InviteSheet";
import { ParticipationButtons } from "../components/ParticipationButtons";
import { PlanSafetyMenu } from "../components/PlanSafetyMenu";
import { ShareSheet } from "../components/ShareSheet";
import { AddToCalendarSheet } from "../components/AddToCalendarSheet";
import { MetPeoplePrompt } from "../components/MetPeoplePrompt";
import { JoinedActionsSheet } from "../components/JoinedActionsSheet";
import { canAddToCalendar } from "../lib/calendar";
import { BottomSheet } from "../components/ui/BottomSheet";
import { Button } from "../components/ui/Button";
import { useAuth } from "../context/AuthContext";
import { isIdeaPlan, isPlanAtCapacity, planHasEnded, planRequiresHostApproval } from "../lib/planTime";
import { useCardImages, pickCoverImage } from "../lib/cardImages";
import { formatPlanDate, formatPlanTime, formatPlanWhenLine, formatVenueAddressLine, formatVenueName, presentPlanCopy, firstHttpUrlInText, normalizeHttpUrl } from "../lib/format";
import { appPathFromHref } from "../lib/appLinks";
import { deviceOs } from "../lib/platform";
import { hrefForBack, popOrNavigate, type NavFromState } from "../lib/navState";
import { cachedPlan, peekPlan, prefetchPlan, rememberPlan } from "../lib/planPrefetch";
import { INTEREST_LABELS, type ConversationDTO, type MessageDTO, type ParticipationState, type PlanDetailAccess, type PlanDTO, type PublicUser } from "../types/shared";

function flyerLinkHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function planAttachedUrl(plan: PlanDTO): string | undefined {
  return (
    normalizeHttpUrl(plan.flyerLinkUrl) ??
    firstHttpUrlInText(plan.description) ??
    firstHttpUrlInText(plan.title)
  );
}

function linkifyText(text: string): ReactNode[] {
  return text.split(/(https?:\/\/[^\s]+|\bwww\.[^\s]+)/gi).map((part, i) => {
    const href = normalizeHttpUrl(part.replace(/[),.;!?]+$/, ""));
    if (!href || (!/^https?:\/\//i.test(part) && !/^www\./i.test(part))) return part;
    const trail = part.match(/[),.;!?]+$/)?.[0] ?? "";
    const label = part.slice(0, part.length - trail.length);
    const internal = appPathFromHref(href);
    if (internal) {
      return (
        <span key={i}>
          <Link to={internal} className="plan-description-link">
            {label}
          </Link>
          {trail}
        </span>
      );
    }
    return (
      <span key={i}>
        <a href={href} target="_blank" rel="noopener noreferrer" className="plan-description-link">
          {label}
        </a>
        {trail}
      </span>
    );
  });
}

export function PlanDetailPage() {
  const { id = "" } = useParams();
  const { user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const navFrom = (location.state as NavFromState | null) ?? null;
  const backHref = hrefForBack(navFrom);
  // Paint instantly from the card's copy (feed → detail) or the per-plan cache
  // (returning to a plan, deep links after browsing) and let load() revalidate.
  const [plan, setPlan] = useState<PlanDTO | null>(
    (location.state as { initialPlan?: PlanDTO } | null)?.initialPlan ?? cachedPlan(id) ?? null,
  );
  const [showShare, setShowShare] = useState(false);
  const [showAddCalendar, setShowAddCalendar] = useState(false);
  const [showJoinedActions, setShowJoinedActions] = useState(false);
  const [showMapsConfirm, setShowMapsConfirm] = useState(false);
  const [showGetThere, setShowGetThere] = useState(false);
  const [showInvite, setShowInvite] = useState(false);
  const [showGuestsModal, setShowGuestsModal] = useState(false);
  const [grabsError, setGrabsError] = useState<string | null>(null);
  const [grabsBusy, setGrabsBusy] = useState(false);
  const [showPassHosting, setShowPassHosting] = useState(false);
  const [showHostSheet, setShowHostSheet] = useState(false);
  const [chatPreview, setChatPreview] = useState<MessageDTO[] | null>(null);
  const [chatConvId, setChatConvId] = useState<string | null>(null);
  const [chatCleanupOpen, setChatCleanupOpen] = useState(false);
  const chatCleanupDismissed = useRef<string | null>(null);
  const [chatCleanupBusy, setChatCleanupBusy] = useState(false);
  const [chatToggleBusy, setChatToggleBusy] = useState(false);
  const [fullToggleBusy, setFullToggleBusy] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const coverPool = useCardImages();

  // Force-fresh fetch, used after mutations (RSVP, cancel, lock, …) where a
  // possibly-older in-flight prefetch must not clobber the new state.
  const load = async () => {
    const data = await api<PlanDTO>(`/api/plans/${id}`);
    setPlan(data);
    rememberPlan(data);
  };

  // Initial paint: reuse the fetch a pointer-down on the card already kicked
  // off; otherwise start one. Revalidates whatever we painted from cache.
  const hydrate = async () => {
    const data = await (peekPlan(id) ?? prefetchPlan(id));
    setPlan(data);
    rememberPlan(data);
  };

  useLayoutEffect(() => {
    const snap = () => {
      window.scrollTo(0, 0);
      document.documentElement.scrollTop = 0;
      document.body.scrollTop = 0;
    };
    snap();
    const frame = requestAnimationFrame(snap);
    return () => cancelAnimationFrame(frame);
  }, [id]);

  useEffect(() => {
    void hydrate();
  }, [id]);

  // Deep-link from feed "X Going" into the guest list modal.
  useEffect(() => {
    if (!plan || location.hash !== "#guests") return;
    setShowGuestsModal(true);
  }, [plan?.id, location.hash]);

  useEffect(() => {
    if (!showGuestsModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setShowGuestsModal(false);
      if (location.hash === "#guests") {
        navigate(location.pathname, { replace: true, state: navFrom });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showGuestsModal, location.hash, location.pathname, navigate, navFrom]);

  // Last 2 messages for people who are in the plan (going or interested) or
  // hosting. join=0 so looking doesn't add them to the inbox thread.
  useEffect(() => {
    const inChat =
      !!plan &&
      !!user &&
      (plan.creator.id === user.id ||
        (plan.coHosts?.some((h) => h.id === user.id) ?? false) ||
        plan.myState === "going" ||
        plan.myState === "interested");
    if (!plan || !user) {
      setChatPreview(null);
      setChatConvId(null);
      return;
    }
    if (plan.chatEnabled === false || !inChat) {
      setChatPreview([]);
      setChatConvId(null);
      return;
    }
    setChatPreview(null);
    void (async () => {
      try {
        const conv = await api<ConversationDTO>(`/api/plans/${plan.id}/conversation?join=0`);
        setChatConvId(conv.id);
        const msgs = await api<MessageDTO[]>(`/api/conversations/${conv.id}/messages?peek=1`);
        setChatPreview(msgs.filter((m) => !m.kind || m.kind === "user").slice(-2));
      } catch {
        setChatPreview([]);
      }
    })();
  }, [plan?.id, plan?.chatEnabled, plan?.myState, plan?.creator.id, user?.id]);

  useEffect(() => {
    if (!plan || !user) return;
    if (chatCleanupDismissed.current === plan.id) return;
    const hosting =
      plan.creator.id === user.id || (plan.coHosts?.some((h) => h.id === user.id) ?? false);
    const ended = Boolean(plan.cancelledAt) || planHasEnded(plan);
    setChatCleanupOpen(ended && hosting && plan.chatEnabled !== false && !plan.chatKeptAt);
  }, [plan, user]);

  if (!plan || !user) {
    return (
      <main className="app-shell app-shell--wide app-shell--with-nav plan-detail-page">
        <div className="plan-detail-hero plan-detail-hero--empty" />
        <div className="plan-detail-body">
          <div className="feed-skeleton-card" style={{ marginBottom: 12 }} />
          <div className="feed-skeleton-card" style={{ marginBottom: 12 }} />
          <div className="feed-skeleton-card" />
        </div>
      </main>
    );
  }

  const onStateChange = (next: ParticipationState | null) => {
    setPlan((prev) => {
      if (!prev) return prev;
      const me: PublicUser = {
        id: user.id,
        firstName: user.firstName,
        neighborhoodId: user.neighborhoodId,
        avatarSeed: user.avatarSeed,
        avatarStyle: user.avatarStyle,
      };
      const goingFiltered = prev.participants.going.filter((u) => u.id !== user.id);
      const interestedFiltered = prev.participants.interested.filter((u) => u.id !== user.id);
      const going = next === "going" ? [...goingFiltered, me] : goingFiltered;
      const interested = next === "interested" ? [...interestedFiltered, me] : interestedFiltered;
      const updated = { ...prev, myState: next, participants: { going, interested } };
      return updated;
    });
  };

  const isCreator = plan.creator.id === user.id;
  const isHosting = isCreator || (plan.coHosts?.some((h) => h.id === user.id) ?? false);
  const isLookingFor = plan.planKind === "looking_for";
  // Past events become a record: no RSVP / host coordination — just "Do it
  // again" (which carries the crew + chat forward) and the group chat.
  const isPast = planHasEnded(plan);
  // Looking-For lifecycle: the creator or a co-host can lock the plan in.
  // Other interested folks coordinate via the group chat until a host
  // commits to a venue + day.
  const canLock = !plan.lockedAt && isHosting && isLookingFor && !isPast && !plan.cancelledAt;
  const canUseChat =
    isHosting || plan.myState === "going" || plan.myState === "interested";

  async function cancelPlan() {
    if (!plan) return;
    setCancelBusy(true);
    setCancelError(null);
    try {
      await api(`/api/plans/${plan.id}/cancel`, { method: "POST" });
      setConfirmCancel(false);
      await load();
    } catch (e) {
      setCancelError(parseApiError(e));
    } finally {
      setCancelBusy(false);
    }
  }

  async function putUpForGrabs() {
    if (!plan) return;
    setGrabsBusy(true);
    setGrabsError(null);
    try {
      await api(`/api/plans/${plan.id}/up-for-grabs`, { method: "POST" });
      await load();
    } catch (e) {
      setGrabsError(e instanceof Error ? e.message : "Couldn't put this plan up for grabs.");
    } finally {
      setGrabsBusy(false);
    }
  }

  async function claimHost() {
    if (!plan) return;
    try {
      await api(`/api/plans/${plan.id}/claim-host`, { method: "POST" });
      await load();
    } catch {
      /* surface via reload */
    }
  }

  async function transferHost(newHostId: string) {
    if (!plan) return;
    try {
      await api(`/api/plans/${plan.id}/transfer-host`, {
        method: "POST",
        body: JSON.stringify({ newHostId }),
      });
      await load();
    } catch (e) {
      window.alert(parseApiError(e));
    }
  }

  // Ideas without a photo use the thought-bubble fallback instead of a stock
  // plan cover, so they stay visually distinct from confirmed plans.
  const coverSrc =
    planPhotoUrl(plan) ??
    (isIdeaPlan(plan) ? null : pickCoverImage(coverPool, plan.id));
  const ideaCoverFallback = isIdeaPlan(plan) && !coverSrc;
  const mapsQuery = encodeURIComponent(
    [plan.location.name, plan.location.address].filter(Boolean).join(" "),
  );
  const mapsName = encodeURIComponent(plan.location.name);
  const mapsHref =
    deviceOs() === "android"
      ? plan.location.lat !== undefined && plan.location.lng !== undefined
        ? `https://www.google.com/maps/search/?api=1&query=${plan.location.lat},${plan.location.lng}`
        : `https://www.google.com/maps/search/?api=1&query=${mapsQuery}`
      : plan.location.lat !== undefined && plan.location.lng !== undefined
        ? `https://maps.apple.com/?ll=${plan.location.lat},${plan.location.lng}&q=${mapsName}`
        : `https://maps.apple.com/?q=${mapsQuery}`;
  const interestTags = plan.tags.filter((t) => INTEREST_LABELS[t]);
  const goingCount = plan.participants.going.length;
  const interestedCount = plan.participants.interested.length;
  const goingIds = new Set(plan.participants.going.map((u) => u.id));
  const planPeople = [
    ...plan.participants.going,
    ...plan.participants.interested.filter((u) => !goingIds.has(u.id)),
  ];
  const peoplePreviewMax = 4;
  const planPeoplePreview = planPeople.slice(0, peoplePreviewMax);
  const attachedUrl = planAttachedUrl(plan);
  const copy = presentPlanCopy(plan.title, plan.description);

  // Server-enforced detail gating. On "hidden" only the title + day are real;
  // on "approval_gated" the address, map, and attendee identities are withheld
  // until the host approves. Hosts and confirmed attendees always get "full".
  const access: PlanDetailAccess = plan.detailAccess ?? "full";
  const detailsHidden = access === "hidden";
  const detailsGated = access === "approval_gated";
  const detailsLocked = detailsHidden || detailsGated;

  function closeGuestsModal() {
    setShowGuestsModal(false);
    if (location.hash === "#guests") {
      navigate(location.pathname, { replace: true, state: navFrom });
    }
  }

  function goBackFromPlan() {
    if (location.hash === "#guests") {
      setShowGuestsModal(false);
      navigate(location.pathname, { replace: true, state: navFrom });
      return;
    }
    popOrNavigate(navigate, backHref);
  }

  const showMet = new URLSearchParams(location.search).get("met") === "1";

  return (
    <main className="app-shell app-shell--wide app-shell--with-nav plan-detail-page">
      {showMet && <MetPeoplePrompt planId={id} />}
      <div className="plan-detail-safe-scrim" aria-hidden="true" />
      <div className={`plan-detail-hero${coverSrc || ideaCoverFallback ? "" : " plan-detail-hero--empty"}`}>
        <div className="plan-detail-hero-media">
          {coverSrc && <img src={coverSrc} alt="" loading="lazy" />}
          {ideaCoverFallback && <IdeaCoverFallback seed={plan.id} />}
        </div>
        <div className="plan-detail-hero-bar">
          <button
            type="button"
            className="plan-detail-hero-btn"
            aria-label="Back"
            onClick={goBackFromPlan}
          >
            <ArrowLeft size={18} strokeWidth={2} aria-hidden="true" />
          </button>
          {!isPast && (
            <div className="plan-detail-hero-bar-actions">
              <button
                type="button"
                className="plan-detail-hero-btn"
                aria-label="Invite"
                onClick={() => setShowInvite(true)}
              >
                <UserPlus size={18} strokeWidth={2} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="plan-detail-hero-btn"
                aria-label="Share"
                onClick={() => setShowShare(true)}
              >
                <Send size={18} strokeWidth={2} aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="plan-detail-body">
        <header className="plan-detail-heading">
          {interestTags.length > 0 && (
            <div className="plan-detail-interests">
              {interestTags.map((t) => (
                <span key={t} className="plan-detail-interest">
                  {INTEREST_LABELS[t]}
                </span>
              ))}
            </div>
          )}
          {plan.communityId && plan.communityName && (
            <Link to={`/communities/${plan.communityId}`} className="plan-detail-community">
              {plan.communityName}
            </Link>
          )}
          <div className="plan-detail-title-row">
            <h1 className="plan-detail-title">{copy.title}</h1>
            {!isHosting && !detailsHidden && (
              <PlanSafetyMenu
                targetUserId={plan.creator.id}
                targetFirstName={plan.creator.firstName}
                planId={plan.id}
                planTitle={plan.title}
              />
            )}
          </div>
          {!detailsHidden && (
          <button
            type="button"
            className="plan-detail-people"
            onClick={() => setShowGuestsModal(true)}
            aria-label={`${goingCount} going, ${interestedCount} interested. View who's going`}
          >
            {!detailsLocked && planPeoplePreview.length > 0 && (
              <span className="avatar-stack">
                {planPeoplePreview.map((person) => (
                  <span key={person.id} className="avatar-stack-link">
                    <Avatar
                      seed={person.avatarSeed}
                      style={person.avatarStyle}
                      photoDataUrl={person.avatarPhotoDataUrl}
                      params={person.avatarParams}
                      size="sm"
                    />
                  </span>
                ))}
              </span>
            )}
            <span className="plan-detail-people-count">
              <strong>{goingCount} going</strong>
              <i className="plan-detail-people-dot" aria-hidden="true" />
              <span>{interestedCount} interested</span>
            </span>
            <ChevronRight className="plan-detail-people-chevron" size={18} strokeWidth={2} aria-hidden="true" />
          </button>
          )}
          {!isPast && !plan.cancelledAt && goingCount <= 1 && !(plan.communityId && !isHosting) && !detailsLocked && (
            <button
              type="button"
              className="plan-detail-share-nudge"
              onClick={() => setShowShare(true)}
            >
              Share it to get more eyes on this.
            </button>
          )}
        </header>

        {copy.description && (
          <div className="plan-detail-card">
            {plan.planKind === "looking_for" ? (
              <p className="plan-description plan-description-quote" style={{ margin: 0 }}>
                &ldquo;{linkifyText(copy.description)}&rdquo;
              </p>
            ) : (
              <p className="plan-description" style={{ margin: 0 }}>
                {linkifyText(copy.description)}
              </p>
            )}
          </div>
        )}

        {detailsLocked && (
          <div className="plan-detail-card plan-detail-locked-note">
            <span aria-hidden="true">🔒</span>{" "}
            {detailsHidden
              ? "The host is keeping the time and location private until you join."
              : "The street address and who's going appear once the host approves you."}
          </div>
        )}

        <div className="plan-meta-card">
          <div className="plan-meta-row">
            <span className="plan-meta-icon" aria-hidden="true"><CalendarIcon /></span>
            <div className="plan-meta-text">
              <span className="plan-meta-label">{detailsHidden ? "Day" : "Date & time"}</span>
              <span className="plan-meta-value">
                {detailsHidden
                  ? plan.dayLabel || "To be shared"
                  : formatPlanWhenLine(plan.date, plan.time, plan.isFlexibleTime, {
                      isFlexibleDate: plan.isFlexibleDate,
                      isThisWeek: plan.isThisWeek,
                      isFlexibleLocation: plan.isFlexibleLocation,
                    })}
              </span>
              {!isPast && !plan.cancelledAt && plan.myState === "going" && canAddToCalendar(plan) && (
                <button
                  type="button"
                  className="plan-meta-action"
                  onClick={() => setShowAddCalendar(true)}
                >
                  Add to calendar
                </button>
              )}
            </div>
          </div>
          {detailsHidden ? null : detailsGated ? (
            <div className="plan-meta-row">
              <span className="plan-meta-icon" aria-hidden="true"><PinIcon /></span>
              <div className="plan-meta-text">
                <span className="plan-meta-label">Location</span>
                <span className="plan-meta-value">
                  {formatVenueName(plan.location.name) || plan.location.name || "Shared after approval"}
                </span>
                <span className="plan-meta-sub">Street address shown once you're approved</span>
              </div>
            </div>
          ) : plan.isFlexibleLocation ? (
            <div className="plan-meta-row">
              <span className="plan-meta-icon" aria-hidden="true"><PinIcon /></span>
              <div className="plan-meta-text">
                <span className="plan-meta-label">Location</span>
                <span className="plan-meta-value">Flexible</span>
              </div>
            </div>
          ) : (
            <a
              className="plan-meta-row"
              href={mapsHref}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => {
                e.preventDefault();
                setShowMapsConfirm(true);
              }}
            >
              <span className="plan-meta-icon" aria-hidden="true"><PinIcon /></span>
              <div className="plan-meta-text">
                <span className="plan-meta-label">Location</span>
                <span className="plan-meta-value">{formatVenueName(plan.location.name) || plan.location.name}</span>
                {formatVenueAddressLine(plan.location.name, plan.location.address) ? (
                  <span className="plan-meta-sub">
                    {formatVenueAddressLine(plan.location.name, plan.location.address)}
                  </span>
                ) : null}
              </div>
            </a>
          )}
        </div>

        {attachedUrl && (
          <a
            href={attachedUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="plan-detail-card plan-detail-link"
          >
            {plan.flyerLinkPreview?.image && (
              <img
                src={plan.flyerLinkPreview.image}
                alt=""
                className="plan-detail-link-image"
                onError={(e) => {
                  e.currentTarget.style.display = "none";
                }}
              />
            )}
            <div className="plan-detail-link-body">
              <span className="plan-meta-label">Link</span>
              <span className="plan-detail-link-title">
                {plan.flyerLinkPreview?.title || flyerLinkHost(attachedUrl)}
              </span>
              <span className="plan-detail-link-host">
                {plan.flyerLinkPreview?.siteName || flyerLinkHost(attachedUrl)}
              </span>
            </div>
            <ExternalLink size={16} strokeWidth={2} aria-hidden="true" />
          </a>
        )}

        {plan.flyerAttachmentDataUrl && (
          <div className="plan-detail-card plan-detail-flyer">
            <span className="plan-meta-label">Flyer</span>
            <img
              src={plan.flyerAttachmentDataUrl}
              alt="Event flyer"
              className="plan-detail-flyer-image"
              loading="lazy"
            />
          </div>
        )}

        {!detailsHidden && (
        <button
          type="button"
          className="host-row plan-detail-card"
          onClick={() =>
            navigate(`/profile/${plan.creator.id}`, { state: { from: "plan", planId: plan.id } })
          }
        >
          <Avatar
            seed={plan.creator.avatarSeed}
            style={plan.creator.avatarStyle}
            photoDataUrl={plan.creator.avatarPhotoDataUrl}
            params={plan.creator.avatarParams}
            name={plan.creator.firstName}
            size="sm"
          />
          <span className="host-row-text">
            <span className="host-row-label">Started by</span>
            <strong>
              {isCreator ? "You" : plan.creator.firstName}
              {plan.coHosts && plan.coHosts.length > 0 && (
                <> &amp; {plan.coHosts.map((h) => (h.id === user.id ? "you" : h.firstName)).join(" & ")}</>
              )}
            </strong>
          </span>
          <span className="host-row-chevron" aria-hidden="true">›</span>
        </button>
        )}

        {canLock && (
          <div className="plan-detail-card idea-lock-card">
            <p className="idea-lock-card-title">Ready to make this real?</p>
            <p className="idea-lock-card-copy">
              Pick a place and a time. Anyone interested comes along.
            </p>
            <Link to={`/plans/new?lockFromId=${plan.id}`} className="idea-lock-card-link">
              Make a Plan
            </Link>
          </div>
        )}

        {isHosting && !isPast && !plan.cancelledAt && (
          <div className="plan-detail-card plan-chat-toggle">
            <div className="plan-full-toggle-copy">
              <span className="plan-chat-toggle-label">Full</span>
              <p className="plan-full-toggle-help">
                {isPlanAtCapacity(plan.capacity, goingCount)
                  ? "Every spot is taken. Anyone who isn't going comes off now."
                  : plan.markedFull
                    ? "Join is closed. Anyone who isn't going comes off now."
                    : "Close Join anytime. Anyone who isn't going comes off right away."}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              className={`flex-switch ${plan.markedFull || isPlanAtCapacity(plan.capacity, goingCount) ? "is-on" : ""}`}
              aria-checked={plan.markedFull || isPlanAtCapacity(plan.capacity, goingCount)}
              aria-label="Mark plan as full"
              disabled={fullToggleBusy || isPlanAtCapacity(plan.capacity, goingCount)}
              onClick={() => {
                const next = !plan.markedFull;
                setFullToggleBusy(true);
                void api<PlanDTO>(`/api/plans/${plan.id}`, {
                  method: "PATCH",
                  body: JSON.stringify({ markedFull: next }),
                })
                  .then((updated) => setPlan(updated))
                  .catch(() => undefined)
                  .finally(() => setFullToggleBusy(false));
              }}
            >
              <span className="flex-switch-knob" />
            </button>
          </div>
        )}

        {isHosting && !plan.cancelledAt && (
          <div className="plan-detail-card plan-chat-toggle">
            <span className="plan-chat-toggle-label">Group Chat</span>
            <button
              type="button"
              role="switch"
              className={`flex-switch ${plan.chatEnabled !== false ? "is-on" : ""}`}
              aria-checked={plan.chatEnabled !== false}
              aria-label="Group Chat"
              disabled={chatToggleBusy}
              onClick={() => {
                const next = plan.chatEnabled === false;
                setChatToggleBusy(true);
                void api<PlanDTO>(`/api/plans/${plan.id}`, {
                  method: "PATCH",
                  body: JSON.stringify({ chatEnabled: next }),
                })
                  .then((updated) => setPlan(updated))
                  .catch(() => undefined)
                  .finally(() => setChatToggleBusy(false));
              }}
            >
              <span className="flex-switch-knob" />
            </button>
          </div>
        )}

        {!plan.cancelledAt && plan.chatEnabled !== false && canUseChat && (
          <ChatPreviewCard
            planId={plan.id}
            messages={chatPreview}
            convId={chatConvId}
            canOpenChat={canUseChat}
            peopleCount={
              new Set([
                plan.creator.id,
                ...(plan.coHosts?.map((h) => h.id) ?? []),
                ...plan.participants.going.map((u) => u.id),
                ...plan.participants.interested.map((u) => u.id),
              ]).size
            }
            navState={{ from: "plan", planId: plan.id }}
            onSent={(msg) => {
              setChatPreview((prev) => {
                const list = prev ?? [];
                return [...list, msg].filter((m) => !m.kind || m.kind === "user").slice(-2);
              });
            }}
          />
        )}

        {!isPast && !(isHosting && isLookingFor) && !isHosting && (
          <div className="plan-participation-slot">
            <ParticipationButtons
              planId={plan.id}
              initialState={plan.myState}
              onChange={onStateChange}
              planKind={plan.planKind}
              capacity={plan.capacity}
              goingCount={plan.participants.going.length}
              joinType={plan.joinType}
              markedFull={plan.markedFull}
              isHosting={isHosting}
              onJustMarkedGoing={() => setShowInvite(true)}
              onJoined={canAddToCalendar(plan) ? () => setShowJoinedActions(true) : undefined}
              onConfirmClose={(kind) => {
                if (kind === "idea_interested") {
                  navigate(`/plans/${plan.id}/chat`, { state: { from: "plan", planId: plan.id } });
                }
              }}
            />
          </div>
        )}

        {isPast && !plan.cancelledAt && (
          <div className="plan-past-actions">
            {isHosting ? (
              <WrapUpCard plan={plan} onReload={() => void load()} />
            ) : (
              <button
                type="button"
                className="btn-primary btn-block plan-past-action-btn"
                onClick={() =>
                  navigate(`/plans/new?fromPlanId=${plan.id}`, { state: { hostAgainFrom: plan.id } })
                }
              >
                <RepeatIcon />
                Do it again
              </button>
            )}
            {canUseChat && (
              <Link
                to={`/plans/${plan.id}/chat`}
                state={{ from: "plan", planId: plan.id }}
                className="btn-secondary btn-block plan-past-action-btn wrap-chat"
              >
                <ChatBubbleIcon />
                Open the chat
              </Link>
            )}
          </div>
        )}

        {plan.cancelledAt && (
          <div className="plan-cancelled-banner" role="alert">
            This plan was cancelled by the host.
          </div>
        )}

        {!isPast && plan.upForGrabsAt && !plan.cancelledAt && (
          <div className="coordination-banner coordination-banner--grabs" role="note">
            <strong>This plan needs a new host</strong>
            {isHosting
              ? "You put it up for grabs — someone who's in can take over."
              : "The original host can't make it. Take it over to keep the plan alive."}
            {!isHosting && (plan.myState === "going" || plan.myState === "interested") && (
              <button
                type="button"
                className="btn-primary btn-block coordination-banner-grabs-cta"
                onClick={() => void claimHost()}
              >
                Take over hosting
              </button>
            )}
          </div>
        )}

        {!isPast && plan.pendingTimeProposal && !plan.cancelledAt && (
          <div className="coordination-banner" role="note">
            <strong>{isHosting ? "You proposed" : "Host proposed"} a new time:</strong>{" "}
            {formatPlanDate(plan.pendingTimeProposal.date)} ·{" "}
            {formatPlanTime(plan.pendingTimeProposal.time, plan.pendingTimeProposal.isFlexibleTime)}.
            {isHosting ? (
              <> Open <Link to={`/plans/${plan.id}/edit`}>edit</Link> to apply or cancel.</>
            ) : (
              <> The host will apply it shortly.</>
            )}
          </div>
        )}

        {isHosting && !isPast && !plan.cancelledAt && (
          <button
            type="button"
            className="plan-edit-row plan-detail-card"
            onClick={() => setShowHostSheet(true)}
          >
            <span className="plan-edit-row-label">
              <Pencil size={14} strokeWidth={1.8} aria-hidden="true" />
              Edit plan
            </span>
            <ChevronRight size={16} strokeWidth={1.8} color="var(--text-muted)" aria-hidden="true" />
          </button>
        )}

        {!isPast && isHosting && !plan.cancelledAt && showPassHosting && (
          <BottomSheet
            onClose={() => setShowPassHosting(false)}
            labelledBy="pass-hosting-title"
          >
                <div className="plan-guests-modal-head">
                  <h2 id="pass-hosting-title" className="filter-sheet-title">Transfer Hosting</h2>
                  <button
                    type="button"
                    className="plan-guests-modal-close"
                    aria-label="Close"
                    onClick={() => setShowPassHosting(false)}
                  >
                    <X size={18} strokeWidth={2} />
                  </button>
                </div>
                <PassHostingControl
                  planTitle={plan.title}
                  upForGrabs={Boolean(plan.upForGrabsAt)}
                  candidates={plan.participants.going.filter((p) => p.id !== user.id)}
                  grabsBusy={grabsBusy}
                  grabsError={grabsError}
                  panelOnly
                  onOpen={() => setConfirmCancel(false)}
                  onClearGrabsError={() => setGrabsError(null)}
                  onPutUpForGrabs={() => void putUpForGrabs()}
                  onTransfer={(id) => {
                    void transferHost(id);
                    setShowPassHosting(false);
                  }}
                  onClose={() => setShowPassHosting(false)}
                />
          </BottomSheet>
        )}
      </div>

      {showShare && <ShareSheet plan={plan} isOwn={isHosting} onClose={() => setShowShare(false)} />}
      {showAddCalendar && <AddToCalendarSheet plan={plan} onClose={() => setShowAddCalendar(false)} />}
      {showJoinedActions && (
        <JoinedActionsSheet
          plan={plan}
          onShare={() => {
            setShowJoinedActions(false);
            setShowShare(true);
          }}
          onClose={() => setShowJoinedActions(false)}
        />
      )}
      {chatCleanupOpen && (
        <BottomSheet
          onClose={() => {
            chatCleanupDismissed.current = plan.id;
            setChatCleanupOpen(false);
          }}
          labelledBy="chat-cleanup-title"
        >
          <h2 id="chat-cleanup-title" className="sheet-title">Delete this chat?</h2>
          <p className="sheet-copy">
            The event is over. You can delete the group chat, or keep it so people can still look back.
          </p>
          <div className="sheet-actions">
            <Button
              variant="primary"
              block
              disabled={chatCleanupBusy}
              onClick={() => {
                setChatCleanupBusy(true);
                void api<PlanDTO>(`/api/plans/${plan.id}/chat-cleanup`, {
                  method: "POST",
                  body: JSON.stringify({ action: "delete" }),
                })
                  .then((updated) => {
                    setPlan(updated);
                    setChatCleanupOpen(false);
                  })
                  .catch(() => undefined)
                  .finally(() => setChatCleanupBusy(false));
              }}
            >
              Delete chat
            </Button>
            <Button
              variant="secondary"
              block
              disabled={chatCleanupBusy}
              onClick={() => {
                setChatCleanupBusy(true);
                void api<PlanDTO>(`/api/plans/${plan.id}/chat-cleanup`, {
                  method: "POST",
                  body: JSON.stringify({ action: "keep" }),
                })
                  .then((updated) => {
                    setPlan(updated);
                    setChatCleanupOpen(false);
                  })
                  .catch(() => undefined)
                  .finally(() => setChatCleanupBusy(false));
              }}
            >
              Keep it
            </Button>
          </div>
        </BottomSheet>
      )}
      {showGetThere && <GetThereSheet plan={plan} onClose={() => setShowGetThere(false)} />}
      {showInvite && (
        <InviteSheet planId={plan.id} planTitle={plan.title} onClose={() => setShowInvite(false)} />
      )}
      {showGuestsModal && (
        <BottomSheet onClose={closeGuestsModal} labelledBy="plan-guests-modal-title">
              <div className="plan-guests-modal-head">
                <h2 id="plan-guests-modal-title" className="filter-sheet-title">People</h2>
                <button
                  type="button"
                  className="plan-guests-modal-close"
                  aria-label="Close"
                  onClick={closeGuestsModal}
                >
                  <X size={18} strokeWidth={2} />
                </button>
              </div>
              <div className="plan-guests-modal-body">
                {detailsLocked ? (
                  <p className="plan-detail-locked-note">
                    {detailsGated
                      ? `${goingCount} going — who's coming is shown once the host approves you.`
                      : "Who's going is private until you join."}
                  </p>
                ) : (
                  <PlanGuests
                    plan={plan}
                    userId={user.id}
                    isHosting={isHosting}
                    showAllGoing
                    showAllInterested
                    onToggleGoing={() => undefined}
                    onToggleInterested={() => undefined}
                    onApproved={() => void load()}
                    variant="modal"
                  />
                )}
              </div>
        </BottomSheet>
      )}

      {showHostSheet && (
        <BottomSheet onClose={() => setShowHostSheet(false)}>
            <button
              type="button"
              className="sheet-link"
              onClick={() => { setShowHostSheet(false); navigate(`/plans/${plan.id}/edit`); }}
            >
              Edit plan
            </button>
            {((!plan.upForGrabsAt && !plan.cancelledAt) || plan.participants.going.some((p) => p.id !== user.id)) && (
              <button
                type="button"
                className="sheet-link"
                onClick={() => {
                  setShowHostSheet(false);
                  setShowPassHosting(true);
                  setConfirmCancel(false);
                }}
              >
                Transfer Hosting
              </button>
            )}
            <button
              type="button"
              className="sheet-link sheet-link--danger"
              onClick={() => {
                setShowHostSheet(false);
                setConfirmCancel(true);
                setCancelError(null);
              }}
            >
              Cancel plan
            </button>
            <button type="button" className="btn-link sheet-cancel" onClick={() => setShowHostSheet(false)}>
              Dismiss
            </button>
        </BottomSheet>
      )}

      {showMapsConfirm && (
        <BottomSheet onClose={() => setShowMapsConfirm(false)}>
            <div className="sheet-title">Open in Maps?</div>
            <p className="sheet-copy">{formatVenueName(plan.location.name) || plan.location.name}</p>
            <a
              href={mapsHref}
              target="_blank"
              rel="noopener noreferrer"
              className="sheet-link"
              onClick={() => setShowMapsConfirm(false)}
            >
              Open in Apple Maps
            </a>
            <button type="button" className="btn-link sheet-cancel" onClick={() => setShowMapsConfirm(false)}>
              Cancel
            </button>
        </BottomSheet>
      )}

      {confirmCancel && (
        <BottomSheet
          onClose={() => {
            if (!cancelBusy) {
              setConfirmCancel(false);
              setCancelError(null);
            }
          }}
          closeDisabled={cancelBusy}
          labelledBy="cancel-plan-title"
        >
            <h2 id="cancel-plan-title" className="sheet-title">
              Cancel this plan?
            </h2>
            <p className="sheet-copy">
              Cancel &ldquo;{copy.title}&rdquo;? Everyone who RSVP&apos;d will be notified.
            </p>
            {cancelError && <p className="error-text">{cancelError}</p>}
            <div className="sheet-actions">
              <Button
                variant="primary"
                block
                disabled={cancelBusy}
                onClick={() => void cancelPlan()}
              >
                {cancelBusy ? "Cancelling…" : "Cancel plan"}
              </Button>
              <Button
                variant="secondary"
                block
                disabled={cancelBusy}
                onClick={() => {
                  setConfirmCancel(false);
                  setCancelError(null);
                }}
              >
                Keep plan
              </Button>
            </div>
        </BottomSheet>
      )}
    </main>
  );
}

/**
 * Avatar stack + count + inline View all toggle. Default shows up to 5
 * avatars; tapping the count (or "View all") expands into a name list so
 * users don't have to leave the plan to see who's coming.
 */
function ParticipantsRow({
  people,
  planId,
  userId,
  hostId,
  expanded,
  onToggle,
  countLabel,
  listOnly = false,
}: {
  people: PublicUser[];
  planId: string;
  userId?: string;
  hostId?: string;
  expanded: boolean;
  onToggle: () => void;
  countLabel: string;
  listOnly?: boolean;
}) {
  const profileFrom: NavFromState = { from: "plan", planId };
  const visible = expanded ? people : people.slice(0, 5);
  const canExpand = people.length > 0;
  const nameList = (
    <ul className="guest-list">
      {people.map((person) => (
        <li key={person.id}>
          <GuestRow person={person} planId={planId} userId={userId} hostId={hostId} />
        </li>
      ))}
    </ul>
  );
  if (listOnly) return nameList;
  return (
    <>
      <div className="who-row-body">
        <div className="avatar-stack avatar-stack--md">
          {visible.map((person) => (
            <Link
              key={person.id}
              to={`/profile/${person.id}`}
              state={profileFrom}
              className="avatar-stack-link"
              aria-label={person.firstName}
            >
              <Avatar
                seed={person.avatarSeed}
                style={person.avatarStyle}
                photoDataUrl={person.avatarPhotoDataUrl}
                params={person.avatarParams}
                size="sm"
              />
            </Link>
          ))}
          {!expanded && people.length > 5 && (
            <span className="avatar-stack-more">+{people.length - 5}</span>
          )}
        </div>
        {canExpand ? (
          <button
            type="button"
            className="who-row-count who-row-count--link"
            onClick={onToggle}
            aria-expanded={expanded}
          >
            {countLabel}
          </button>
        ) : (
          <span className="who-row-count">{countLabel}</span>
        )}
        {people.length > 5 && (
          <button type="button" className="who-row-view-all" onClick={onToggle}>
            {expanded ? "Hide" : "View all"}
          </button>
        )}
      </div>
      {expanded && nameList}
    </>
  );
}

function PlanGuests({
  plan,
  userId,
  isHosting,
  showAllGoing,
  showAllInterested,
  onToggleGoing,
  onToggleInterested,
  onApproved,
  variant = "page",
}: {
  plan: PlanDTO;
  userId: string;
  isHosting: boolean;
  showAllGoing: boolean;
  showAllInterested: boolean;
  onToggleGoing: () => void;
  onToggleInterested: () => void;
  onApproved: () => void;
  variant?: "page" | "modal";
}) {
  const listOnly = variant === "modal";
  const hostId = plan.creator.id;
  const interestedTitle = planRequiresHostApproval(plan) && isHosting ? "Applications" : "Interested";
  return (
    <section id={listOnly ? undefined : "guests"} className="guest-sheet">
      <div className="guest-card">
        <div className="guest-section-head">
          <h3>Going</h3>
          <span>{plan.participants.going.length}</span>
        </div>
        {plan.participants.going.length === 0 ? (
          <p className="guest-empty">Be the first to say you&apos;re in.</p>
        ) : (
          <ParticipantsRow
            people={plan.participants.going}
            planId={plan.id}
            hostId={hostId}
            userId={userId}
            expanded={listOnly || showAllGoing}
            onToggle={onToggleGoing}
            countLabel={`${plan.participants.going.length} going`}
            listOnly={listOnly}
          />
        )}
      </div>

      <div className="guest-card">
        <div className="guest-section-head">
          <h3>{interestedTitle}</h3>
          <span>{plan.participants.interested.length}</span>
        </div>
        {plan.participants.interested.length === 0 ? (
          <p className="guest-empty">No one&apos;s marked interested yet.</p>
        ) : planRequiresHostApproval(plan) && isHosting ? (
          <ul className="guest-list">
            {plan.participants.interested.map((person) => (
              <li key={person.id}>
                <GuestRow
                  person={person}
                  planId={plan.id}
                  userId={userId}
                  hostId={hostId}
                  action={
                    person.id !== userId ? (
                      <button
                        type="button"
                        className="guest-approve"
                        onClick={() => {
                          void api(`/api/plans/${plan.id}/approve`, {
                            method: "POST",
                            body: JSON.stringify({ userId: person.id }),
                          })
                            .then(() => onApproved())
                            .catch(() => undefined);
                        }}
                      >
                        Let them in
                      </button>
                    ) : null
                  }
                />
              </li>
            ))}
          </ul>
        ) : (
          <ParticipantsRow
            people={plan.participants.interested}
            planId={plan.id}
            userId={userId}
            hostId={hostId}
            expanded={listOnly || showAllInterested}
            onToggle={onToggleInterested}
            countLabel={`${plan.participants.interested.length} interested`}
            listOnly={listOnly}
          />
        )}
      </div>
    </section>
  );
}

function GuestRow({
  person,
  planId,
  userId,
  hostId,
  action,
}: {
  person: PublicUser;
  planId: string;
  userId?: string;
  hostId?: string;
  action?: ReactNode;
}) {
  const fullName = [person.firstName, person.lastName].filter(Boolean).join(" ");
  const roles = [
    person.id === userId ? "You" : null,
    hostId && person.id === hostId ? "Host" : null,
  ].filter(Boolean);
  return (
    <div className="guest-row">
      <Link to={`/profile/${person.id}`} state={{ from: "plan", planId }} className="guest-row-link">
        <Avatar
          seed={person.avatarSeed}
          style={person.avatarStyle}
          photoDataUrl={person.avatarPhotoDataUrl}
          params={person.avatarParams}
          size="md"
        />
        <span className="guest-row-copy">
          <strong>{fullName || person.firstName}</strong>
          {roles.length > 0 ? <small>{roles.join(" · ")}</small> : null}
        </span>
      </Link>
      {action}
    </div>
  );
}

function CalendarIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M8 3v4M16 3v4M3 9h18" />
    </svg>
  );
}

function PinIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" />
      <circle cx="12" cy="10" r="3" />
    </svg>
  );
}

function peopleThere(plan: PlanDTO): number {
  const ids = new Set<string>([plan.creator.id, ...plan.participants.going.map((person) => person.id)]);
  return ids.size;
}

function WrapUpCard({ plan, onReload }: { plan: PlanDTO; onReload: () => void }) {
  const navigate = useNavigate();
  const [outcome, setOutcome] = useState<"yes" | "no" | "rescheduled" | null>(plan.happenedOutcome ?? null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setOutcome(plan.happenedOutcome ?? null);
  }, [plan.id, plan.happenedOutcome]);

  const when = formatPlanDate(plan.date, {
    isFlexibleDate: plan.isFlexibleDate,
    isThisWeek: plan.isThisWeek,
  });
  const count = peopleThere(plan);
  const there = count > 0 ? `${when} · ${count} were in` : when;

  async function answer(next: "yes" | "no") {
    if (busy) return;
    setBusy(true);
    setOutcome(next);
    try {
      await api(`/api/plans/${plan.id}/happened-outcome`, {
        method: "POST",
        body: JSON.stringify({ outcome: next }),
      });
      onReload();
    } catch {
      setOutcome(plan.happenedOutcome ?? null);
    } finally {
      setBusy(false);
    }
  }

  function again() {
    navigate(`/plans/new?fromPlanId=${plan.id}`, { state: { hostAgainFrom: plan.id } });
  }

  if (!outcome) {
    return (
      <section className="wrap-card" aria-label="Wrap-up">
        <p className="wrap-kicker">Wrap-up</p>
        <h2 className="wrap-title">Did {plan.title} happen?</h2>
        <p className="wrap-copy">One tap. Then you can invite everyone back for the next one.</p>
        <div className="wrap-actions">
          <button type="button" className="btn-primary wrap-primary" disabled={busy} onClick={() => void answer("yes")}>
            Yes, it happened
          </button>
          <button type="button" className="btn-secondary wrap-secondary" disabled={busy} onClick={() => void answer("no")}>
            No, it didn't
          </button>
        </div>
      </section>
    );
  }

  if (outcome === "yes") {
    return (
      <section className="wrap-card" aria-label="Wrap-up">
        <div className="wrap-confirm">
          <span className="wrap-check" aria-hidden="true"><Check size={18} strokeWidth={2.4} /></span>
          <div>
            <h2 className="wrap-title">It happened</h2>
            <p className="wrap-copy">{plan.title} · {there}</p>
          </div>
        </div>
        <MetPeoplePrompt planId={plan.id} layout="card" />
        <button type="button" className="btn-primary btn-block plan-past-action-btn" onClick={again}>
          <RepeatIcon />
          Do it again
        </button>
        <p className="wrap-fine">We'll invite everyone who was in.</p>
      </section>
    );
  }

  const same = count > 1 ? `the same ${count} people` : "the same people";
  return (
    <section className="wrap-card" aria-label="Wrap-up">
      <h2 className="wrap-title">Not this time</h2>
      <p className="wrap-copy">Saved. It happens to every plan sometimes.</p>
      <p className="wrap-copy">Still want to do it? Pick a new night and we'll invite {same}.</p>
      <button type="button" className="btn-primary btn-block plan-past-action-btn" onClick={again}>
        <Calendar size={16} strokeWidth={2} aria-hidden="true" />
        Pick a new night
      </button>
    </section>
  );
}

function ChatBubbleIcon() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
    </svg>
  );
}

function RepeatIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M17 1l4 4-4 4" />
      <path d="M3 11V9a4 4 0 0 1 4-4h14" />
      <path d="M7 23l-4-4 4-4" />
      <path d="M21 13v2a4 4 0 0 1-4 4H3" />
    </svg>
  );
}

function ChatPreviewCard({
  planId,
  messages,
  convId,
  canOpenChat,
  peopleCount,
  navState,
  onSent,
}: {
  planId: string;
  messages: MessageDTO[] | null;
  convId: string | null;
  canOpenChat: boolean;
  peopleCount: number;
  navState: { from: string; planId: string };
  onSent: (msg: MessageDTO) => void;
}) {
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const loaded = messages !== null;
  const hasMessages = loaded && messages.length > 0;
  // Interested, joined, and hosts can open the thread before anyone has spoken.
  const showThread = hasMessages || (canOpenChat && loaded);
  const placeholder = hasMessages ? "Add to the chat..." : "nothing yet — say hi 👋";

  async function send() {
    if (!convId || !body.trim() || sending) return;
    setSending(true);
    try {
      const msg = await api<MessageDTO>(`/api/conversations/${convId}/messages`, {
        method: "POST",
        body: JSON.stringify({ body: body.trim() }),
      });
      setBody("");
      onSent(msg);
    } catch {
      /* silent — user can open full chat */
    } finally {
      setSending(false);
    }
  }

  const compose = (
    <div className="chat-preview-compose">
      <input
        className="chat-preview-input"
        type="text"
        placeholder={placeholder}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(); }
        }}
      />
      <button
        type="button"
        className="chat-composer-send is-ready"
        disabled={!body.trim() || sending || !convId}
        onClick={() => void send()}
        aria-label="Send"
      >
        <ChevronRight size={18} strokeWidth={2.2} aria-hidden="true" />
      </button>
    </div>
  );

  return (
    <div className={`plan-meta-card chat-preview-card${showThread ? " chat-preview-card--thread" : " chat-preview-card--composer"}`}>
      {showThread ? (
        <Link
          to={`/plans/${planId}/chat`}
          state={navState}
          className="chat-preview-messages-link chat-preview-messages-wrap"
          aria-label="Open full chat"
        >
          <div className="chat-preview-header">
            <span className="chat-preview-title">Chat</span>
            <span className="chat-preview-header-meta">
              {peopleCount > 0 && (
                <span className="chat-preview-people">
                  {peopleCount} {peopleCount === 1 ? "person" : "people"}
                </span>
              )}
              <ChevronRight className="chat-preview-open-chevron" size={18} strokeWidth={2} aria-hidden="true" />
            </span>
          </div>
          {hasMessages ? (
            <div className="chat-preview-messages">
              {messages.map((msg) => (
                <div key={msg.id} className="chat-preview-message">
                  {msg.sender && (
                    <Avatar
                      seed={msg.sender.avatarSeed}
                      style={msg.sender.avatarStyle}
                      photoDataUrl={msg.sender.avatarPhotoDataUrl}
                      params={msg.sender.avatarParams}
                      name={msg.sender.firstName}
                      size="sm"
                    />
                  )}
                  <div className="chat-preview-message-body">
                    {msg.sender && (
                      <span className="chat-preview-message-sender">{msg.sender.firstName}</span>
                    )}
                    <span className="chat-preview-message-text">
                      {msg.imageUrl ? "📷 Photo" : msg.body}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="chat-preview-empty">Nothing yet — open the chat</p>
          )}
        </Link>
      ) : null}
      {compose}
    </div>
  );
}

/**
 * Single host entry point for giving up the plan: put it up for grabs
 * (anyone going can claim) or transfer to a specific going guest.
 * Both existing APIs stay intact — this only folds the two buttons together.
 */
function PassHostingControl({
  planTitle,
  upForGrabs,
  candidates,
  grabsBusy,
  grabsError,
  onOpen,
  onClearGrabsError,
  onPutUpForGrabs,
  onTransfer,
  panelOnly = false,
  onClose,
}: {
  planTitle: string;
  upForGrabs: boolean;
  candidates: PublicUser[];
  grabsBusy: boolean;
  grabsError: string | null;
  onOpen: () => void;
  onClearGrabsError: () => void;
  onPutUpForGrabs: () => void;
  onTransfer: (id: string) => void;
  panelOnly?: boolean;
  onClose?: () => void;
}) {
  const [open, setOpen] = useState(panelOnly);
  const [confirmGrabs, setConfirmGrabs] = useState(false);
  const [pending, setPending] = useState<PublicUser | null>(null);
  const canGrabs = !upForGrabs;
  const canTransfer = candidates.length > 0;

  if (!canGrabs && !canTransfer) return null;

  function closePanel() {
    setOpen(false);
    setConfirmGrabs(false);
    setPending(null);
    onClearGrabsError();
    onClose?.();
  }

  if (confirmGrabs && canGrabs) {
    return (
      <div className="plan-grabs-confirm" role="group" aria-label="Confirm put up for grabs">
        <p className="plan-grabs-confirm-copy">
          Put &ldquo;{planTitle}&rdquo; up for grabs? Anyone who&rsquo;s in can take over hosting
          instead of cancelling.
        </p>
        {grabsError && <p className="luma-inline-error">{grabsError}</p>}
        <div className="plan-grabs-confirm-actions">
          <button
            type="button"
            className="btn-secondary plan-host-action-btn"
            disabled={grabsBusy}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setConfirmGrabs(false);
              onClearGrabsError();
            }}
          >
            Keep hosting
          </button>
          <button
            type="button"
            className="btn-primary plan-host-action-btn"
            disabled={grabsBusy}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onPutUpForGrabs();
            }}
          >
            {grabsBusy ? "Saving…" : "Put up for grabs"}
          </button>
        </div>
      </div>
    );
  }

  if (pending) {
    return (
      <div className="plan-grabs-confirm" role="group" aria-label="Confirm host transfer">
        <p className="plan-grabs-confirm-copy">
          Hand off hosting to {pending.firstName}? You&apos;ll drop off the going list.
        </p>
        <div className="plan-grabs-confirm-actions">
          <button type="button" className="btn-secondary plan-host-action-btn" onClick={() => setPending(null)}>
            Cancel
          </button>
          <button
            type="button"
            className="btn-primary plan-host-action-btn"
            onClick={() => {
              onTransfer(pending.id);
              setPending(null);
              closePanel();
            }}
          >
            Hand off to {pending.firstName}
          </button>
        </div>
      </div>
    );
  }

  if (!open) {
    if (panelOnly) return null;
    return (
      <button
        type="button"
        className="btn-secondary plan-host-action-btn plan-host-action-btn--grabs"
        onClick={() => {
          onOpen();
          onClearGrabsError();
          setOpen(true);
        }}
      >
        <Hand size={14} strokeWidth={1.8} aria-hidden="true" />
        Transfer Hosting
      </button>
    );
  }

  return (
    <div className="plan-pass-hosting" role="group" aria-label="Transfer Hosting">
      {canGrabs && (
        <button
          type="button"
          className="plan-pass-hosting-option"
          onClick={() => {
            onClearGrabsError();
            setConfirmGrabs(true);
          }}
        >
          <span className="plan-pass-hosting-option-title">Put it up for grabs</span>
          <span className="plan-pass-hosting-option-sub">Anyone going can claim</span>
        </button>
      )}
      {canTransfer && (
        <div className="plan-pass-hosting-transfer">
          <div className="plan-transfer-picker-label">Transfer to a specific person</div>
          <div className="plan-transfer-picker-list" role="menu">
            {candidates.map((c) => (
              <button
                key={c.id}
                type="button"
                className="plan-transfer-pick"
                onClick={() => setPending(c)}
              >
                <Avatar
                  seed={c.avatarSeed}
                  style={c.avatarStyle}
                  photoDataUrl={c.avatarPhotoDataUrl}
                  params={c.avatarParams}
                  size="sm"
                />
                <span>{c.firstName}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      <button type="button" className="btn-link" onClick={closePanel}>
        Cancel
      </button>
    </div>
  );
}
