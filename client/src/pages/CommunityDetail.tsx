import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ArrowLeft, Calendar, ChevronDown, ImagePlus, LayoutDashboard, MapPin, MessageCircle, Pencil, Pin, Plus, Send, UserMinus, UserPlus, Users } from "lucide-react";
import { api, parseApiError } from "../api/http";
import { Avatar } from "../components/Avatar";
import { ComposerField, MentionText, type MentionPerson } from "../components/ComposerField";
import { CommunityCover } from "../components/CommunityCover";
import { LinkedText } from "../components/LinkedText";
import { AvatarCropModal } from "../components/AvatarCropModal";
import { CoverLibraryModal } from "../components/CoverLibraryModal";
import { JoinConfirmPopup } from "../components/JoinConfirmPopup";
import { PageLoading } from "../components/LoadingScreen";
import { PlanCard } from "../components/PlanCard";
import { CommunityShareSheet } from "../components/ShareSheet";
import { BottomSheet } from "../components/ui/BottomSheet";
import { PlanSafetyMenu } from "../components/PlanSafetyMenu";
import { useAuth } from "../context/AuthContext";
import { withoutMarkedDemoPlans } from "../lib/demoPlans";
import {
  ALL_COMMUNITY_CATEGORIES,
  COMMUNITY_CATEGORY_LABELS,
  MAX_COMMUNITY_CATEGORIES,
  communityCategoriesOf,
  communityCategoryLine,
  communityRequiresJoinApproval,
  toggleCommunityCategory,
  type CommunityAccessLevel,
  type CommunityCategory,
  type CommunityDTO,
  type CommunityMemberDTO,
  type CommunityPostDTO,
  type MeDTO,
  type NetworkLinkStatus,
  type CommunityPostingPermission,
  type CommunitySocialLinks,
  type PersonSearchResultDTO,
  type PublicUser,
  type PlanDTO,
  type SearchResultsDTO,
} from "../types/shared";
import { EmptyCard } from "../components/ui";
import { formatAreaLabel, formatRelative } from "../lib/format";
import { fileToResizedDataUrl } from "../lib/imageResize";
import { planHasEnded } from "../lib/planTime";
import { pickPhotoNative } from "../lib/photoPicker";
import { hrefForBack, popOrNavigate, type NavFromState } from "../lib/navState";
import { isNative } from "../lib/platform";
import "./Communities.css";

function pendingApprovalSummary(requests: number, posts: number): string {
  const parts: string[] = [];
  if (requests > 0) parts.push(`${requests} join ${requests === 1 ? "request" : "requests"}`);
  if (posts > 0) parts.push(`${posts} ${posts === 1 ? "post" : "posts"}`);
  return `${parts.join(" and ")} waiting for approval`;
}

type Tab = "bulletin" | "events" | "chat" | "members" | "settings" | "about";

function tabFromParam(raw: string | null): Tab | null {
  if (raw === "bulletin" || raw === "events" || raw === "members" || raw === "settings" || raw === "about") return raw;
  return null;
}

export function CommunityDetailPage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const navFrom = (location.state as NavFromState | null) ?? null;
  const backHref = navFrom?.from ? hrefForBack(navFrom) : "/communities";
  const [searchParams] = useSearchParams();
  const [community, setCommunity] = useState<CommunityDTO | null>(null);
  // One shared members payload for header preview, Members tab, join
  // requests, and organizer transfer — avoids 2–3× /members on load.
  const [members, setMembers] = useState<CommunityMemberDTO[]>([]);
  const [pendingMembers, setPendingMembers] = useState<CommunityMemberDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [tab, setTab] = useState<Tab>(() => tabFromParam(searchParams.get("tab")) ?? "bulletin");
  const tabParam = searchParams.get("tab");
  const tabsRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const next = tabFromParam(tabParam);
    if (next) setTab(next);
  }, [tabParam]);

  // The tab bar sticks under the status bar. Only mask the strip above it with an
  // opaque backdrop once it's actually stuck — otherwise the mask would sit over
  // the bottom of the header card (the social pills) in the resting position.
  useEffect(() => {
    if (loading) return;
    const el = tabsRef.current;
    if (!el) return;
    const probe = document.createElement("div");
    probe.style.cssText =
      "position:fixed;top:0;left:0;width:0;height:env(safe-area-inset-top,0px);visibility:hidden;pointer-events:none";
    document.body.appendChild(probe);
    const safeTop = probe.getBoundingClientRect().height;
    probe.remove();
    const onScroll = () => {
      el.classList.toggle("is-stuck", el.getBoundingClientRect().top <= safeTop + 1);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [loading]);
  const [joinConfirm, setJoinConfirm] = useState(false);
  const [editSocials, setEditSocials] = useState(false);
  const [leaveBusy, setLeaveBusy] = useState(false);
  const [leaveErr, setLeaveErr] = useState<string | null>(null);
  const [showShare, setShowShare] = useState(false);
  const [showAddPeople, setShowAddPeople] = useState(false);

  const loadMembers = useCallback(async () => {
    try {
      const m = await api<{ members: CommunityMemberDTO[]; pending?: CommunityMemberDTO[] }>(
        `/api/communities/${id}/members`,
      );
      setMembers(m.members);
      setPendingMembers(m.pending ?? []);
    } catch {
      setMembers([]);
      setPendingMembers([]);
    }
  }, [id]);

  const load = useCallback(async () => {
    try {
      const c = await api<CommunityDTO>(`/api/communities/${id}`);
      setCommunity(c);
      setTab((prev) => (prev === "bulletin" && !c.bulletinEnabled ? "events" : prev));
      await loadMembers();
    } catch {
      setNotFound(true);
    } finally {
      setLoading(false);
    }
  }, [id, loadMembers]);

  useEffect(() => {
    void load();
  }, [load]);
  // If the organizer turns the bulletin off while you're on that tab, land on Events.
  useEffect(() => {
    if (community && !community.bulletinEnabled && tab === "bulletin") {
      setTab("events");
    }
  }, [community, tab]);

  if (loading) {
    return <PageLoading belowBar onBack={() => popOrNavigate(navigate, backHref)} />;
  }
  if (notFound || !community) {
    return (
      <main className="app-shell app-shell--with-nav cmy">
        <p className="cmy-muted">This community isn’t available.</p>
        <Link to={backHref} className="back-circle" aria-label="Back">
          <ArrowLeft size={18} strokeWidth={2} aria-hidden="true" />
        </Link>
      </main>
    );
  }

  const catLabels = communityCategoriesOf(community).map((tag) => COMMUNITY_CATEGORY_LABELS[tag]);
  const placeLabel = formatAreaLabel(community.city) || "Philadelphia";
  const isActiveMember = community.myMembership?.status === "active";
  // isOrganizer is the real community organizer only (never a COMMONS admin).
  const showChatTab = community.chatEnabled && (isActiveMember || community.isOrganizer);
  // Board view is open for instant-join / "Everyone" communities. Locked for
  // request-to-join (screening) or visibility=members_only. Posting / chat /
  // manage still require membership regardless.
  const boardRestricted = communityRequiresJoinApproval(community);
  const canSeeInside = !boardRestricted || isActiveMember || community.isOrganizer;
  const canPostBulletin = community.canPostBulletin && (isActiveMember || community.isOrganizer);
  const canPostPlan = community.canPostPlan && (isActiveMember || community.isOrganizer);
  const canManage = community.isOrganizer;
  const canLeave =
    community.creationStatus === "approved" && isActiveMember && !community.isOrganizer;
  const canShare = community.creationStatus === "approved";
  // Private (and any screened) communities must show the question next to Join.
  // It used to live only in the locked tab, below the fold, and the header
  // button tried to smooth-scroll there — that scroll does not run on iOS.
  const needsScreening = Boolean(community.hasScreening || community.screeningQuestion?.trim());
  const joinStatus = community.myMembership?.status;
  const showScreeningForm =
    needsScreening &&
    !community.isOrganizer &&
    joinStatus !== "active" &&
    joinStatus !== "pending";

  async function leaveCommunity() {
    if (leaveBusy || !canLeave) return;
    setLeaveBusy(true);
    setLeaveErr(null);
    try {
      const updated = await api<CommunityDTO>(`/api/communities/${id}/leave`, { method: "POST" });
      setCommunity(updated);
      await load();
    } catch (e) {
      setLeaveErr(parseApiError(e));
    } finally {
      setLeaveBusy(false);
    }
  }

  return (
    <main className="app-shell app-shell--with-nav cmy page-arrive">
      {community.creationStatus === "pending" && (
        <div className="cmy-review-banner">
          ⏳ Pending review — COMMONS is reviewing this community before it goes live.
        </div>
      )}
      {community.creationStatus === "rejected" && (
        <div className="cmy-review-banner cmy-review-banner--warn">
          This community was taken offline. Edit any setting to send it back for review.
        </div>
      )}

      <header className="cmy-header">
        <div className="cmy-cover">
          <CommunityCover
            coverImage={community.coverImage}
            category={community.category}
            className="cmy-cover-fill"
            iconSize={44}
          />
          <span className="cmy-cover-shade" aria-hidden="true" />
          <button
            type="button"
            className="cmy-detail-back"
            aria-label="Back"
            onClick={() => popOrNavigate(navigate, backHref)}
          >
            <ArrowLeft size={21} strokeWidth={2} aria-hidden="true" />
          </button>
          <div className="cmy-cover-actions">
            {community.isFounding && <span className="cmy-cover-founding">Founding</span>}
            {canLeave && (
              <button
                type="button"
                className="cmy-cover-leave"
                disabled={leaveBusy}
                onClick={() => void leaveCommunity()}
              >
                {leaveBusy ? "Leaving…" : "Leave"}
              </button>
            )}
            {(isActiveMember || community.isOrganizer) && (
              <button
                type="button"
                className="cmy-cover-share"
                aria-label="Add people"
                onClick={() => {
                  if (community.isOrganizer) setShowAddPeople(true);
                  else setShowShare(true);
                }}
              >
                <UserPlus size={20} strokeWidth={2} aria-hidden="true" />
              </button>
            )}
            {canShare && (
              <button
                type="button"
                className="cmy-cover-share"
                aria-label="Share"
                onClick={() => setShowShare(true)}
              >
                <Send size={20} strokeWidth={2} aria-hidden="true" />
              </button>
            )}
          </div>
          {leaveErr && <p className="cmy-cover-note">{leaveErr}</p>}
          <div className="cmy-cover-overlay">
            <div className="cmy-cover-kicker">{placeLabel}</div>
            <h1 className="cmy-name">{community.name}</h1>
            <div className="cmy-cover-pills">
              {catLabels.map((label) => (
                <span key={label} className="cmy-cover-tag">{label}</span>
              ))}
            </div>
          </div>
        </div>
        <div className="cmy-header-body">
          <div className="cmy-header-row">
            <button
              type="button"
              className="cmy-header-members"
              onClick={() => setTab("members")}
              aria-label={`${community.memberCount} ${community.memberCount === 1 ? "member" : "members"}`}
            >
              {members.length > 0 && (
                <span className="cmy-header-avatars">
                  {members.slice(0, 3).map((m) => (
                    <Avatar
                      key={m.user.id}
                      seed={m.user.avatarSeed}
                      style={m.user.avatarStyle}
                      photoDataUrl={m.user.avatarPhotoDataUrl}
                      params={m.user.avatarParams}
                      size="xs"
                    />
                  ))}
                </span>
              )}
              <span className="cmy-header-members-copy">
                <span className="cmy-header-count">
                  {community.memberCount} {community.memberCount === 1 ? "member" : "members"}
                </span>
                <span className="cmy-header-org">{placeLabel}</span>
              </span>
            </button>
            {!showScreeningForm && (
              <JoinControl
                community={community}
                onChange={setCommunity}
                reload={load}
                onJoined={() => setJoinConfirm(true)}
                compact
              />
            )}
          </div>
          {showScreeningForm && (
            <div className="cmy-header-join" id="cmy-header-join">
              <JoinControl
                community={community}
                onChange={setCommunity}
                reload={load}
                onJoined={() => setJoinConfirm(true)}
              />
            </div>
          )}
          {(community.description || community.organizer) && (
            <div className="cmy-about">
              {community.description && (
                <p className="cmy-desc">
                  <LinkedText text={community.description} />
                </p>
              )}
              <p className="cmy-owner-line">
                <Avatar
                  seed={community.organizer.avatarSeed}
                  style={community.organizer.avatarStyle}
                  photoDataUrl={community.organizer.avatarPhotoDataUrl}
                  params={community.organizer.avatarParams}
                  name={community.organizer.firstName}
                  size="sm"
                />
                <span>
                  Organized by{" "}
                  <Link
                    to={`/profile/${community.organizer.id}`}
                    state={{ from: "community", communityId: community.id }}
                  >
                    <strong>{community.organizer.firstName}</strong>
                  </Link>
                </span>
              </p>
            </div>
          )}
          <CommunitySocialPills
            isOrganizer={community.isOrganizer}
            links={community.socialLinks}
            onEdit={() => {
              setEditSocials(true);
              setTab("settings");
            }}
          />
          {canManage && (
            <Link
              to={`/communities/${community.id}/dashboard${
                community.pendingRequestCount > 0
                  ? "?section=requests"
                  : community.pendingBulletinCount > 0
                    ? "?section=bulletin"
                    : ""
              }`}
              className="cmy-dash-entry"
            >
              <LayoutDashboard size={18} strokeWidth={1.8} aria-hidden="true" />
              <span className="cmy-dash-entry-copy">
                <span className="cmy-dash-entry-title">Dashboard</span>
                <span className="cmy-dash-entry-sub">
                  {community.pendingRequestCount + community.pendingBulletinCount > 0
                    ? pendingApprovalSummary(community.pendingRequestCount, community.pendingBulletinCount)
                    : "Analytics, approvals, and members"}
                </span>
              </span>
              {community.pendingRequestCount + community.pendingBulletinCount > 0 && (
                <span className="cmy-requests-count">
                  {community.pendingRequestCount + community.pendingBulletinCount}
                </span>
              )}
            </Link>
          )}
        </div>
      </header>

      <nav ref={tabsRef} className="cmy-tabs" role="tablist">
        {community.bulletinEnabled && (
          <TabButton id="bulletin" tab={tab} setTab={setTab} badge={community.pendingBulletinCount || undefined}>
            Bulletin
          </TabButton>
        )}
        <TabButton id="events" tab={tab} setTab={setTab}>Events</TabButton>
        <TabButton id="members" tab={tab} setTab={setTab} badge={community.pendingRequestCount || undefined}>Members</TabButton>
        <TabButton id="about" tab={tab} setTab={setTab}>About</TabButton>
      </nav>

      {tab === "bulletin" && community.bulletinEnabled && (canSeeInside ? <BulletinTab community={community} canPost={canPostBulletin} canReply={isActiveMember || community.isOrganizer} onPendingChange={load} people={members.filter((m) => m.status === "active").map((m) => ({ id: m.user.id, firstName: m.user.firstName }))} /> : (
        <LockedPanel
          community={community}
          onChange={setCommunity}
          reload={load}
          onJoined={() => setJoinConfirm(true)}
          deferQuestion={showScreeningForm}
        />
      ))}
      {tab === "events" && (
        canSeeInside ? (
          <EventsTab
            community={community}
            canPost={canPostPlan}
            onPostPlan={() =>
              navigate(
                `/plans/new?communityId=${encodeURIComponent(community.id)}&communityName=${encodeURIComponent(community.name)}&returnTo=events`,
                { state: { hubEventsReturnId: community.id } },
              )
            }
          />
        ) : (
          <LockedPanel
            community={community}
            onChange={setCommunity}
            reload={load}
            onJoined={() => setJoinConfirm(true)}
            deferQuestion={showScreeningForm}
          />
        )
      )}
      {tab === "members" && (canSeeInside ? (
        <MembersTab
          community={community}
          members={members}
          pendingMembers={pendingMembers}
          onCountChange={load}
        />
      ) : (
        <LockedPanel
          community={community}
          onChange={setCommunity}
          reload={load}
          onJoined={() => setJoinConfirm(true)}
          deferQuestion={showScreeningForm}
        />
      ))}
      {tab === "about" && (
        <section className="cmy-tabpanel">
          <div className="cmy-about-card">
            <h2>{community.name}</h2>
            {community.description ? (
              <p><LinkedText text={community.description} /></p>
            ) : (
              <p>A place to meet people, make plans, and stay in the loop.</p>
            )}
            <div className="cmy-about-row">
              <MapPin size={19} />
              <span>
                <small>Home base</small>
                <strong>{placeLabel}</strong>
              </span>
            </div>
            <div className="cmy-about-row">
              <Users size={19} />
              <span>
                <small>Organized by</small>
                <strong>
                  <Link
                    to={`/profile/${community.organizer.id}`}
                    state={{ from: "community", communityId: community.id }}
                  >
                    {community.organizer.firstName}
                  </Link>
                </strong>
              </span>
            </div>
            <CommunitySocialPills
              isOrganizer={community.isOrganizer}
              links={community.socialLinks}
              onEdit={() => setEditSocials(true)}
            />
            {showChatTab && (
              <Link
                to={`/communities/${community.id}/chat`}
                state={{ from: "community", communityId: community.id }}
                className="cmy-about-chat"
              >
                <MessageCircle size={17} /> Open community chat
              </Link>
            )}
          </div>
          {canManage && (
            <SettingsTab
              community={community}
              members={members}
              pendingMembers={pendingMembers}
              startOnAbout={editSocials}
              onAboutOpened={() => setEditSocials(false)}
              onSaved={setCommunity}
              onRequestsChange={load}
              onLeft={() => navigate("/communities")}
              onDeleted={() => navigate("/communities")}
            />
          )}
        </section>
      )}
      {tab === "settings" && canManage && (
        <SettingsTab
          community={community}
          members={members}
          pendingMembers={pendingMembers}
          startOnAbout={editSocials}
          onAboutOpened={() => setEditSocials(false)}
          onSaved={setCommunity}
          onRequestsChange={load}
          onLeft={() => navigate("/communities")}
          onDeleted={() => navigate("/communities")}
        />
      )}
      {joinConfirm && <JoinConfirmPopup kind="community" onClose={() => setJoinConfirm(false)} />}
      {showShare && (
        <CommunityShareSheet
          name={community.name}
          communityId={community.id}
          memberCount={community.memberCount}
          onClose={() => setShowShare(false)}
        />
      )}
      {showAddPeople && (
        <BottomSheet onClose={() => setShowAddPeople(false)} ariaLabel="Add people">
          <h2 className="sheet-title">Add people</h2>
          <p className="sheet-copy">Search someone on COMMONS and add them to {community.name}.</p>
          <CommunityAddMemberForm
            community={community}
            members={members}
            onCountChange={load}
            autoFocus
          />
          <button
            type="button"
            className="cmy-add-people-share"
            onClick={() => {
              setShowAddPeople(false);
              setShowShare(true);
            }}
          >
            Share invite link
          </button>
        </BottomSheet>
      )}
    </main>
  );
}

/** Approve/decline queue — shared by Members + Settings. Organizer-only. */
function JoinRequestsPanel({
  communityId,
  canManage,
  pending,
  onChange,
}: {
  communityId: string;
  canManage: boolean;
  pending: CommunityMemberDTO[];
  onChange: () => Promise<void>;
}) {
  async function approve(userId: string) {
    if (!canManage) return;
    await api(`/api/communities/${communityId}/members/${userId}/approve`, { method: "POST" });
    await onChange();
  }
  async function decline(userId: string) {
    if (!canManage) return;
    await api(`/api/communities/${communityId}/members/${userId}/decline`, { method: "POST" });
    await onChange();
  }

  // Same gate as Bulletin pending queue — never show manage UI to non-organizers
  // (including pending join requesters / COMMONS admins who aren't the organizer).
  if (!canManage) return null;
  if (pending.length === 0) {
    return (
      <TabEmpty
        icon={<Users size={24} strokeWidth={1.6} />}
        headline="Nobody at the door."
        body="That's a good problem."
      />
    );
  }

  return (
    <div className="cmy-requests">
      <h3 className="cmy-subhead">
        Join requests <span className="cmy-requests-count">{pending.length}</span>
      </h3>
      <ul className="cmy-member-list">
        {pending.map((m) => (
          <li key={m.user.id} className="cmy-request">
            <Link to={`/profile/${m.user.id}`} state={{ from: "community", communityId }} className="cmy-member-row cmy-member-link">
              <Avatar
                seed={m.user.avatarSeed}
                style={m.user.avatarStyle}
                photoDataUrl={m.user.avatarPhotoDataUrl}
                params={m.user.avatarParams}
                size="sm"
              />
              <span className="cmy-member-name">
                {m.user.firstName} {m.user.lastName ?? ""}
              </span>
            </Link>
            {m.screeningAnswer && <p className="cmy-answer">“{m.screeningAnswer}”</p>}
            <div className="cmy-join-row">
              <button type="button" className="cmy-btn cmy-btn--primary cmy-btn--sm" onClick={() => void approve(m.user.id)}>
                Approve
              </button>
              <button type="button" className="cmy-btn cmy-btn--ghost cmy-btn--sm" onClick={() => void decline(m.user.id)}>
                Decline
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function TabEmpty({
  icon,
  headline,
  body,
}: {
  icon: ReactNode;
  headline: string;
  body: string;
}) {
  return <EmptyCard icon={icon} title={headline} body={body} />;
}

function TabButton({
  id,
  tab,
  setTab,
  badge,
  onSelect,
  children,
}: {
  id: Tab;
  tab: Tab;
  setTab: (t: Tab) => void;
  badge?: number;
  onSelect?: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={tab === id}
      className={`cmy-tab ${tab === id ? "cmy-tab--active" : ""}`}
      onClick={() => {
        setTab(id);
        onSelect?.();
      }}
    >
      {children}
      {!!badge && <span className="cmy-tab-badge">{badge}</span>}
    </button>
  );
}

function LockedPanel({
  community,
  onChange,
  reload,
  onJoined,
  deferQuestion = false,
}: {
  community: CommunityDTO;
  onChange: (c: CommunityDTO) => void;
  reload: () => Promise<void>;
  onJoined: () => void;
  /** Question already sits in the header — don't render a second copy down here. */
  deferQuestion?: boolean;
}) {
  const pending = community.myMembership?.status === "pending";
  return (
    <section className="cmy-tabpanel">
      <div className="cmy-locked">
        {pending ? (
          <>
            <p className="cmy-locked-text">Request pending.</p>
            <p className="cmy-locked-sub">
              Hang tight — they&apos;ll see you.
            </p>
          </>
        ) : (
          <>
            <p className="cmy-locked-text">It&apos;s quiet until you&apos;re in.</p>
            <div className="cmy-locked-join">
              <JoinControl
                community={community}
                onChange={onChange}
                reload={reload}
                onJoined={onJoined}
                deferQuestion={deferQuestion}
              />
            </div>
          </>
        )}
      </div>
    </section>
  );
}

function focusScreeningQuestion() {
  const el = document.getElementById("cmy-screening") ?? document.getElementById("cmy-header-join");
  // "smooth" is a no-op in the iOS web view, so the question looked missing.
  el?.scrollIntoView({ block: "center" });
  document.querySelector<HTMLTextAreaElement>("#cmy-screening textarea")?.focus();
}

function JoinControl({
  community,
  onChange,
  reload,
  onJoined,
  compact = false,
  deferQuestion = false,
}: {
  community: CommunityDTO;
  onChange: (c: CommunityDTO) => void;
  reload: () => Promise<void>;
  onJoined: () => void;
  compact?: boolean;
  /** Header already shows the question. This control only jumps back to it. */
  deferQuestion?: boolean;
}) {
  const needsQuestion = Boolean(community.hasScreening || community.screeningQuestion?.trim());
  const [asking, setAsking] = useState(!compact && !deferQuestion && needsQuestion);
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  /** Local success flag so we can show confirmation even before parent state settles. */
  const [requested, setRequested] = useState(community.myMembership?.status === "pending");

  useEffect(() => {
    if (community.myMembership?.status === "pending") setRequested(true);
    if (community.myMembership?.status === "active" || !community.myMembership) {
      setRequested(false);
    }
    if (!compact && !deferQuestion && (community.hasScreening || community.screeningQuestion?.trim())) {
      setAsking(true);
    }
  }, [community.myMembership?.status, community.hasScreening, community.screeningQuestion, compact, deferQuestion]);

  async function doJoin(screeningAnswer?: string) {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      const updated = await api<CommunityDTO>(`/api/communities/${community.id}/join`, {
        method: "POST",
        body: JSON.stringify(screeningAnswer ? { screeningAnswer } : {}),
      });
      if (updated.myMembership?.status === "active") onJoined();
      onChange(updated);
      setAsking(false);
      setAnswer("");
      if (updated.myMembership?.status === "pending") {
        setRequested(true);
      }
    } catch (e) {
      setErr(cleanError(e));
    } finally {
      setBusy(false);
    }
  }

  async function doLeave() {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      const updated = await api<CommunityDTO>(`/api/communities/${community.id}/leave`, { method: "POST" });
      onChange(updated);
      setRequested(false);
      await reload();
    } catch (e) {
      setErr(cleanError(e));
    } finally {
      setBusy(false);
    }
  }

  if (community.creationStatus !== "approved") return null;

  const status = community.myMembership?.status;
  const isPending = status === "pending" || requested;
  const needsApproval = communityRequiresJoinApproval(community);

  if (status === "active") {
    return (
      <div className="cmy-join-row">
        <span className="cmy-joined-pill cmy-joined-pill--member">Joined</span>
        {!compact && !community.isOrganizer && (
          <button type="button" className="cmy-btn cmy-btn--ghost cmy-btn--sm" disabled={busy} onClick={() => void doLeave()}>
            {busy ? "Leaving…" : "Leave"}
          </button>
        )}
      </div>
    );
  }
  if (isPending) {
    return (
      <div className="cmy-join-row">
        <span className="cmy-joined-pill cmy-joined-pill--quiet">Requested</span>
      </div>
    );
  }

  // The question lives in the header. Compact and locked-tab controls jump to it.
  if (needsQuestion && asking && !compact && !deferQuestion) {
    return (
      <div className="cmy-join-col cmy-screen" id="cmy-screening">
        <p className="cmy-screen-q">{community.screeningQuestion?.trim() || "A quick question before you join:"}</p>
        <textarea
          className="cmy-textarea"
          rows={3}
          value={answer}
          placeholder="Your answer…"
          onChange={(e) => setAnswer(e.target.value)}
          disabled={busy}
        />
        {err && <p className="cmy-err">{err}</p>}
        <div className="cmy-join-row">
          <button
            type="button"
            className="cmy-btn cmy-btn--primary"
            disabled={busy || !answer.trim()}
            onClick={() => void doJoin(answer.trim())}
          >
            {busy ? "Sending…" : "Send request"}
          </button>
          <button
            type="button"
            className="cmy-btn cmy-btn--ghost"
            disabled={busy}
            onClick={() => setAsking(false)}
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="cmy-join-row">
      <button
        type="button"
        className={compact ? "cmy-joined-pill cmy-compact-join" : "cmy-btn cmy-btn--primary cmy-btn--sm"}
        disabled={busy}
        onClick={() => {
          if (needsQuestion) {
            if (compact || deferQuestion) {
              focusScreeningQuestion();
              return;
            }
            setAsking(true);
            return;
          }
          void doJoin();
        }}
      >
        {busy
          ? needsApproval
            ? "Sending…"
            : "Joining…"
          : needsApproval
            ? "Request to join"
            : "Join"}
      </button>
      {err && <p className="cmy-err">{err}</p>}
    </div>
  );
}

function BulletinAuthor({
  author,
  communityId,
  size = "sm",
  hideName = false,
}: {
  author: PublicUser;
  communityId: string;
  size?: "sm" | "xs";
  hideName?: boolean;
}) {
  return (
    <Link
      to={`/profile/${author.id}`}
      state={{ from: "community", communityId }}
      className="cmy-post-author"
      aria-label={hideName ? author.firstName : undefined}
    >
      <Avatar
        seed={author.avatarSeed}
        style={author.avatarStyle}
        photoDataUrl={author.avatarPhotoDataUrl}
        params={author.avatarParams}
        size={size}
      />
      {!hideName && <span className="cmy-post-name">{author.firstName}</span>}
    </Link>
  );
}

function BulletinTab({
  community,
  canPost,
  canReply,
  onPendingChange,
  people,
}: {
  community: CommunityDTO;
  canPost: boolean;
  canReply: boolean;
  onPendingChange?: () => void;
  people: MentionPerson[];
}) {
  const { user } = useAuth();
  const [posts, setPosts] = useState<CommunityPostDTO[]>([]);
  const [pending, setPending] = useState<CommunityPostDTO[]>([]);
  const [draft, setDraft] = useState("");
  const [draftImage, setDraftImage] = useState<string | null>(null);
  const [composerOpen, setComposerOpen] = useState(false);
  const photoInputRef = useRef<HTMLInputElement>(null);
  const [postErr, setPostErr] = useState<string | null>(null);
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [openReplies, setOpenReplies] = useState<Record<string, boolean>>({});
  const [replyDraft, setReplyDraft] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [editBusy, setEditBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await api<{ posts: CommunityPostDTO[]; pending?: CommunityPostDTO[] }>(
      `/api/communities/${community.id}/posts`,
    );
    setPosts(r.posts);
    setPending(r.pending ?? []);
  }, [community.id]);

  useEffect(() => {
    void load();
  }, [load]);

  async function submit() {
    if ((!draft.trim() && !draftImage) || !user) return;
    const content = draft.trim();
    const image = draftImage;
    const needsApproval = community.bulletinRequiresApproval && !community.isOrganizer;
    const localId = `local-post-${Date.now()}`;
    const optimistic: CommunityPostDTO = {
      id: localId,
      author: {
        id: user.id,
        firstName: user.firstName,
        lastName: user.lastName,
        bio: user.bio,
        ageRange: user.ageRange,
        neighborhoodId: user.neighborhoodId ?? null,
        avatarSeed: user.avatarSeed,
        avatarStyle: user.avatarStyle,
        avatarPhotoDataUrl: user.avatarPhotoDataUrl,
        avatarParams: user.avatarParams,
      },
      authorIsOrganizer: community.isOrganizer,
      content,
      image,
      pinned: false,
      approvalStatus: needsApproval ? "pending" : "approved",
      createdAt: new Date().toISOString(),
      canDelete: true,
      likeCount: 0,
      likedByMe: false,
      replies: [],
    };
    setDraft("");
    setDraftImage(null);
    setComposerOpen(false);
    setPostErr(null);
    if (needsApproval) {
      setPending((prev) => [optimistic, ...prev]);
    } else {
      setPosts((prev) => [optimistic, ...prev]);
    }
    try {
      const created = await api<CommunityPostDTO>(`/api/communities/${community.id}/posts`, {
        method: "POST",
        body: JSON.stringify({ content, image: image || undefined }),
      });
      if (needsApproval) {
        setPending((prev) => prev.map((p) => (p.id === localId ? created : p)));
      } else {
        setPosts((prev) => prev.map((p) => (p.id === localId ? created : p)));
      }
      onPendingChange?.();
      void load();
    } catch (e) {
      setDraft((cur) => cur || content);
      setDraftImage((cur) => cur ?? image);
      if (needsApproval) setPending((prev) => prev.filter((p) => p.id !== localId));
      else setPosts((prev) => prev.filter((p) => p.id !== localId));
      setPostErr(parseApiError(e));
    }
  }

  async function attachPhoto() {
    setPostErr(null);
    try {
      if (isNative()) {
        const dataUrl = await pickPhotoNative({ maxPx: 1200, quality: 0.82 });
        if (dataUrl) {
          setDraftImage(dataUrl);
          setComposerOpen(true);
        }
        return;
      }
      photoInputRef.current?.click();
    } catch {
      setPostErr("Couldn't add that photo.");
    }
  }

  async function onPhotoFile(file: File | null) {
    if (!file) return;
    try {
      setDraftImage(await fileToResizedDataUrl(file, 1200, 0.82));
      setComposerOpen(true);
    } catch {
      setPostErr("Couldn't add that photo.");
    }
  }

  async function submitReply(parentId: string) {
    if (!replyDraft.trim() || !user) return;
    const content = replyDraft.trim();
    const localId = `local-reply-${Date.now()}`;
    const optimistic: CommunityPostDTO = {
      id: localId,
      author: {
        id: user.id,
        firstName: user.firstName,
        lastName: user.lastName,
        bio: user.bio,
        ageRange: user.ageRange,
        neighborhoodId: user.neighborhoodId ?? null,
        avatarSeed: user.avatarSeed,
        avatarStyle: user.avatarStyle,
        avatarPhotoDataUrl: user.avatarPhotoDataUrl,
        avatarParams: user.avatarParams,
      },
      authorIsOrganizer: community.isOrganizer,
      content,
      image: null,
      pinned: false,
      approvalStatus: "approved",
      createdAt: new Date().toISOString(),
      canDelete: true,
      likeCount: 0,
      likedByMe: false,
      replies: [],
    };
    setReplyDraft("");
    setReplyTo(null);
    setPostErr(null);
    setPosts((prev) =>
      prev.map((p) => (p.id === parentId ? { ...p, replies: [...p.replies, optimistic] } : p)),
    );
    try {
      const created = await api<CommunityPostDTO>(`/api/communities/${community.id}/posts`, {
        method: "POST",
        body: JSON.stringify({ content, parentId }),
      });
      setPosts((prev) =>
        prev.map((p) =>
          p.id === parentId
            ? { ...p, replies: p.replies.map((r) => (r.id === localId ? created : r)) }
            : p,
        ),
      );
      void load();
    } catch (e) {
      setReplyDraft((cur) => cur || content);
      setReplyTo(parentId);
      setPosts((prev) =>
        prev.map((p) =>
          p.id === parentId ? { ...p, replies: p.replies.filter((r) => r.id !== localId) } : p,
        ),
      );
      setPostErr(parseApiError(e));
    }
  }

  async function del(postId: string) {
    setPosts((prev) => prev.filter((p) => p.id !== postId));
    setPending((prev) => prev.filter((p) => p.id !== postId));
    try {
      await api(`/api/communities/${community.id}/posts/${postId}`, { method: "DELETE" });
      onPendingChange?.();
      void load();
    } catch (e) {
      setPostErr(parseApiError(e));
      void load();
    }
  }
  async function togglePin(post: CommunityPostDTO) {
    setPosts((prev) =>
      prev.map((p) => (p.id === post.id ? { ...p, pinned: !p.pinned } : p)),
    );
    try {
      await api(`/api/communities/${community.id}/posts/${post.id}/pin`, {
        method: "POST",
        body: JSON.stringify({ pinned: !post.pinned }),
      });
      void load();
    } catch (e) {
      setPostErr(parseApiError(e));
      void load();
    }
  }
  async function approve(postId: string) {
    await api(`/api/communities/${community.id}/posts/${postId}/approve`, { method: "POST" });
    await load();
    onPendingChange?.();
  }
  async function decline(postId: string) {
    await api(`/api/communities/${community.id}/posts/${postId}/decline`, { method: "POST" });
    await load();
    onPendingChange?.();
  }

  async function toggleLike(post: CommunityPostDTO) {
    const nextLiked = !post.likedByMe;
    setPosts((prev) =>
      prev.map((p) =>
        p.id === post.id
          ? {
              ...p,
              likedByMe: nextLiked,
              likeCount: Math.max(0, (p.likeCount ?? 0) + (nextLiked ? 1 : -1)),
            }
          : p,
      ),
    );
    try {
      const stats = await api<{ id: string; likeCount: number; likedByMe: boolean }>(
        `/api/communities/${community.id}/posts/${post.id}/like`,
        { method: "POST" },
      );
      setPosts((prev) =>
        prev.map((p) =>
          p.id === stats.id ? { ...p, likeCount: stats.likeCount, likedByMe: stats.likedByMe } : p,
        ),
      );
    } catch (e) {
      setPostErr(parseApiError(e));
      await load();
    }
  }

  function startEdit(p: CommunityPostDTO) {
    setEditingId(p.id);
    setEditDraft(p.content);
    setPostErr(null);
  }

  async function saveEdit(postId: string) {
    setEditBusy(true);
    setPostErr(null);
    try {
      await api(`/api/communities/${community.id}/posts/${postId}`, {
        method: "PATCH",
        body: JSON.stringify({ content: editDraft.trim() }),
      });
      setEditingId(null);
      setEditDraft("");
      void load();
    } catch (e) {
      setPostErr(parseApiError(e));
    } finally {
      setEditBusy(false);
    }
  }

  function editControl(p: CommunityPostDTO) {
    if (user?.id !== p.author.id) return null;
    return (
      <button type="button" className="cmy-icon-btn" aria-label="Edit post" onClick={() => startEdit(p)}>
        <Pencil size={14} strokeWidth={2} aria-hidden="true" />
      </button>
    );
  }

  function postBody(p: CommunityPostDTO) {
    if (editingId === p.id) {
      return (
        <div className="cmy-reply-composer">
          <textarea
            className="cmy-input cmy-textarea"
            value={editDraft}
            rows={3}
            maxLength={4000}
            aria-label="Edit post"
            onChange={(e) => setEditDraft(e.target.value)}
          />
          <button
            type="button"
            className="cmy-btn cmy-btn--primary cmy-btn--sm"
            disabled={editBusy || (!editDraft.trim() && !p.image)}
            onClick={() => void saveEdit(p.id)}
          >
            {editBusy ? "Saving…" : "Save"}
          </button>
          <button
            type="button"
            className="cmy-btn cmy-btn--ghost cmy-btn--sm"
            disabled={editBusy}
            onClick={() => {
              setEditingId(null);
              setEditDraft("");
            }}
          >
            Cancel
          </button>
        </div>
      );
    }
    return (
      <>
        {p.content && (
          <p className="cmy-post-body">
            <MentionText text={p.content} people={people} />
          </p>
        )}
        {p.image && <img className="cmy-post-image" src={p.image} alt="" loading="lazy" />}
      </>
    );
  }

  function postMenu(p: CommunityPostDTO) {
    const canReport = Boolean(user && user.id !== p.author.id);
    if (!p.canDelete && !canReport) return null;
    return (
      <PlanSafetyMenu
        targetUserId={p.author.id}
        targetFirstName={p.author.firstName}
        contentKind="community_post"
        contentId={p.id}
        onDelete={p.canDelete ? () => del(p.id) : undefined}
      />
    );
  }

  const livePosts = posts.filter((p) => p.approvalStatus === "approved");
  const myPending = posts.filter((p) => p.approvalStatus === "pending");
  const composerHint = community.bulletinRequiresApproval && !community.isOrganizer
    ? "Submit a post for approval…"
    : "Share something with the group…";

  const composer = canPost ? (
    <div className="cmy-composer-wrap">
      {postErr && <p className="cmy-err">{postErr}</p>}
      <input
        ref={photoInputRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0] ?? null;
          e.target.value = "";
          void onPhotoFile(file);
        }}
      />
      {!composerOpen ? (
        <button
          type="button"
          className="cmy-composer-trigger"
          onClick={() => setComposerOpen(true)}
        >
          {user && (
            <Avatar
              seed={user.avatarSeed}
              style={user.avatarStyle}
              photoDataUrl={user.avatarPhotoDataUrl}
              params={user.avatarParams}
              name={user.firstName}
              size="sm"
            />
          )}
          <span>{composerHint}</span>
          <ImagePlus size={18} strokeWidth={1.8} aria-hidden="true" />
        </button>
      ) : (
        <div className="cmy-composer cmy-composer--open">
          {user && (
            <Avatar
              seed={user.avatarSeed}
              style={user.avatarStyle}
              photoDataUrl={user.avatarPhotoDataUrl}
              params={user.avatarParams}
              name={user.firstName}
              size="sm"
            />
          )}
          <div className="cmy-composer-main">
            <ComposerField
              className="cmy-composer-input"
              placeholder={composerHint}
              value={draft}
              onChange={setDraft}
              people={people}
              autoFocus
              onEscape={() => {
                if (!draft.trim() && !draftImage) setComposerOpen(false);
              }}
              onSubmit={() => {
                if (draft.trim() || draftImage) void submit();
              }}
            />
            {draftImage && (
              <div className="cmy-composer-preview">
                <img src={draftImage} alt="" />
                <button type="button" onClick={() => setDraftImage(null)}>
                  Remove
                </button>
              </div>
            )}
            <div className="cmy-composer-actions">
              <button
                type="button"
                className="cmy-composer-photo"
                aria-label="Add a photo"
                onClick={() => void attachPhoto()}
              >
                <ImagePlus size={18} strokeWidth={1.8} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="cmy-btn cmy-btn--ghost cmy-btn--sm"
                onClick={() => {
                  setComposerOpen(false);
                  setDraft("");
                  setDraftImage(null);
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="cmy-btn cmy-btn--primary cmy-btn--sm"
                disabled={!draft.trim() && !draftImage}
                onClick={() => void submit()}
              >
                {community.bulletinRequiresApproval && !community.isOrganizer ? "Submit" : "Post"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  ) : null;

  return (
    <section className="cmy-tabpanel">
      {composer}
      {community.isOrganizer && pending.length > 0 && (
        <div className="cmy-requests">
          <h3 className="cmy-subhead">Awaiting approval</h3>
          <ul className="cmy-post-list">
            {pending.map((p) => (
              <li key={p.id} className="cmy-post cmy-post--pending">
                <div className="cmy-post-head">
                  <BulletinAuthor author={p.author} communityId={community.id} />
                  <span className="cmy-post-time">{formatRelative(p.createdAt)}</span>
                  {editControl(p)}
                </div>
                {postBody(p)}
                <div className="cmy-join-row">
                  <button type="button" className="cmy-btn cmy-btn--primary cmy-btn--sm" onClick={() => approve(p.id)}>
                    Approve
                  </button>
                  <button type="button" className="cmy-btn cmy-btn--ghost cmy-btn--sm" onClick={() => decline(p.id)}>
                    Decline
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {!community.isOrganizer && myPending.length > 0 && (
        <div className="cmy-requests">
          <h3 className="cmy-subhead">Your posts awaiting approval</h3>
          <ul className="cmy-post-list">
            {myPending.map((p) => (
              <li key={p.id} className="cmy-post cmy-post--pending">
                <div className="cmy-post-head">
                  <BulletinAuthor author={p.author} communityId={community.id} />
                  <span className="cmy-pending-badge">Pending</span>
                  <span className="cmy-post-time">{formatRelative(p.createdAt)}</span>
                  <div className="cmy-post-actions">
                    {editControl(p)}
                    {postMenu(p)}
                  </div>
                </div>
                {postBody(p)}
              </li>
            ))}
          </ul>
        </div>
      )}

      {livePosts.length === 0 && pending.length === 0 && myPending.length === 0 && (
        <TabEmpty
          icon={<MessageCircle size={24} strokeWidth={1.6} />}
          headline={community.isOrganizer ? (canPost ? "It's quiet in here." : "Nothing here yet.") : "Nothing here yet"}
          body={
            community.isOrganizer
              ? canPost
                ? "Somebody's gotta go first."
                : "Drop a hello, question or recommendation!"
              : "Drop a hello, question or recommendation!"
          }
        />
      )}
      <ul className="cmy-post-list">
        {livePosts.map((p) => (
          <li key={p.id} className={`cmy-post ${p.pinned ? "cmy-post--pinned" : ""}`}>
            <div className="cmy-post-head">
              <BulletinAuthor author={p.author} communityId={community.id} />
              {p.authorIsOrganizer && <span className="cmy-org-badge">Organizer</span>}
              <span className="cmy-post-time">{formatRelative(p.createdAt)}</span>
              <div className="cmy-post-actions">
                {editControl(p)}
                {community.isOrganizer && (
                  <button
                    type="button"
                    className={`cmy-pin-btn${p.pinned ? " is-on" : ""}`}
                    aria-label={p.pinned ? "Unpin" : "Pin"}
                    aria-pressed={p.pinned}
                    onClick={() => togglePin(p)}
                  >
                    <Pin size={16} strokeWidth={1.8} aria-hidden="true" />
                  </button>
                )}
                {postMenu(p)}
              </div>
            </div>
            {postBody(p)}
            {(p.replies?.length ?? 0) > 0 && (
              <button
                type="button"
                className="cmy-replies-toggle"
                aria-expanded={Boolean(openReplies[p.id])}
                onClick={() => setOpenReplies((prev) => ({ ...prev, [p.id]: !prev[p.id] }))}
              >
                {openReplies[p.id] ? "Hide" : "Show"}{" "}
                {p.replies!.length} {p.replies!.length === 1 ? "reply" : "replies"}
              </button>
            )}
            {openReplies[p.id] && (p.replies?.length ?? 0) > 0 && (
              <ul className="cmy-reply-list">
                {(p.replies ?? []).map((r) => (
                  <li key={r.id} className="cmy-reply">
                    <BulletinAuthor author={r.author} communityId={community.id} size="xs" hideName />
                    <div className="cmy-reply-body">
                      <div className="cmy-reply-top">
                        <Link
                          to={`/profile/${r.author.id}`}
                          state={{ from: "community", communityId: community.id }}
                          className="cmy-post-name cmy-post-author-name"
                        >
                          {r.author.firstName}
                        </Link>
                        <span className="cmy-post-time">{formatRelative(r.createdAt)}</span>
                        {editControl(r)}
                        {postMenu(r)}
                      </div>
                      {postBody(r)}
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {p.approvalStatus === "approved" && (
              <div className="cmy-post-react">
                <button
                  type="button"
                  className={`cmy-like-btn ${p.likedByMe ? "is-active" : ""}`}
                  aria-pressed={Boolean(p.likedByMe)}
                  aria-label={p.likedByMe ? "Unlike" : "Like"}
                  onClick={() => void toggleLike(p)}
                >
                  {(p.likeCount ?? 0) > 0 ? `Like · ${p.likeCount}` : "Like"}
                </button>
                {canReply && <span className="cmy-react-sep" aria-hidden="true">|</span>}
                {canReply && (
                  replyTo === p.id ? (
                    <button
                      type="button"
                      className="cmy-reply-btn"
                      onClick={() => {
                        setReplyTo(null);
                        setReplyDraft("");
                      }}
                    >
                      Reply
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="cmy-reply-btn"
                      onClick={() => {
                        setReplyTo(p.id);
                        setReplyDraft("");
                        setPostErr(null);
                        window.setTimeout(() => {
                          document.getElementById(`cmy-reply-${p.id}`)?.scrollIntoView({
                            block: "center",
                            behavior: "smooth",
                          });
                        }, 50);
                      }}
                    >
                      Reply
                    </button>
                  )
                )}
              </div>
            )}
            {canReply && replyTo === p.id && (
              <div className="cmy-reply-composer" id={`cmy-reply-${p.id}`}>
                <ComposerField
                  className="cmy-composer-input"
                  placeholder={`Reply to ${p.author.firstName}…`}
                  value={replyDraft}
                  autoFocus
                  people={people}
                  onChange={setReplyDraft}
                  onSubmit={() => {
                    if (replyDraft.trim()) void submitReply(p.id);
                  }}
                  onEscape={() => {
                    setReplyTo(null);
                    setReplyDraft("");
                  }}
                />
                <button
                  type="button"
                  className="cmy-btn cmy-btn--primary cmy-btn--sm"
                  disabled={!replyDraft.trim()}
                  onClick={() => void submitReply(p.id)}
                >
                  Reply
                </button>
                <button
                  type="button"
                  className="cmy-btn cmy-btn--ghost cmy-btn--sm"
                  onClick={() => {
                    setReplyTo(null);
                    setReplyDraft("");
                  }}
                >
                  Cancel
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function EventsTab({
  community,
  canPost,
  onPostPlan,
}: {
  community: CommunityDTO;
  canPost: boolean;
  onPostPlan: () => void;
}) {
  const [plans, setPlans] = useState<PlanDTO[]>([]);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    const r = await api<PlanDTO[]>(`/api/communities/${community.id}/events`);
    setPlans(withoutMarkedDemoPlans(r));
    setLoaded(true);
  }, [community.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const upcoming = plans.filter((p) => !p.cancelledAt && !planHasEnded(p));
  const past = plans.filter((p) => Boolean(p.cancelledAt) || planHasEnded(p));

  return (
    <section className="cmy-tabpanel">
      <div className="cmy-events-card">
        <div className="cmy-events-head">
          <div>
            <p className="cmy-events-kicker">Calendar</p>
            <h2>Upcoming</h2>
            <p>What’s next for this community.</p>
          </div>
          <div className="cmy-events-head-side">
            {upcoming.length > 0 && <span className="cmy-events-count">{upcoming.length}</span>}
            {canPost && (
              <button type="button" className="cmy-events-new" onClick={onPostPlan}>
                <Plus size={14} strokeWidth={2.4} aria-hidden="true" />
                New plan
              </button>
            )}
          </div>
        </div>
        {loaded && upcoming.length === 0 && past.length === 0 ? (
          <TabEmpty
            icon={<Calendar size={24} strokeWidth={1.6} />}
            headline="Nothing on the calendar."
            body="Host something. The regulars will come."
          />
        ) : upcoming.length === 0 ? (
          <p className="cmy-events-quiet">Nothing coming up yet.</p>
        ) : (
          <div className="cmy-events">
            {upcoming.map((p) => (
              <PlanCard key={p.id} plan={p} onPlanRefresh={load} hideHappened navFrom={{ from: "community", communityId: community.id }} />
            ))}
          </div>
        )}
        {past.length > 0 && (
          <details className="cmy-past-events">
            <summary>
              <span className="cmy-past-events-copy">
                <span className="cmy-events-kicker">Archive</span>
                Past plans
              </span>
              <span className="cmy-past-events-meta">
                {past.length}
                <ChevronDown size={16} strokeWidth={2.2} aria-hidden="true" />
              </span>
            </summary>
            <div className="cmy-events">
              {past.map((p) => (
                <PlanCard key={p.id} plan={p} onPlanRefresh={load} hideHappened navFrom={{ from: "community", communityId: community.id }} />
              ))}
            </div>
          </details>
        )}
      </div>
    </section>
  );
}

/** Add this community member to the viewer's network. Hidden on your own row and once connected. */
export function MemberNetworkButton({
  userId,
  status,
  requestReceived = false,
}: {
  userId: string;
  status?: NetworkLinkStatus;
  requestReceived?: boolean;
}) {
  const { user, setUser } = useAuth();
  const [override, setOverride] = useState<NetworkLinkStatus | null>(null);
  const [incoming, setIncoming] = useState(requestReceived);
  const [busy, setBusy] = useState(false);
  const current = override ?? status;
  if (!current) return null;
  if (current === "connected") return null;
  if (user?.id === userId) return null;

  async function add() {
    if (busy) return;
    setBusy(true);
    try {
      const accept = incoming;
      const r = await api<{ status?: string; me: MeDTO }>(
        accept ? "/api/auth/network-accept" : "/api/auth/friend-add",
        { method: "POST", body: JSON.stringify({ userId }) },
      );
      setUser(r.me);
      setIncoming(false);
      setOverride(accept || r.status === "connected" ? "connected" : "pending");
    } catch {
      /* leave the button so they can retry */
    } finally {
      setBusy(false);
    }
  }

  if (incoming) {
    return (
      <button
        type="button"
        className="cmy-member-chip cmy-member-chip--add"
        disabled={busy}
        aria-label="Accept network request"
        onClick={() => void add()}
      >
        {busy ? "…" : "Accept"}
      </button>
    );
  }

  if (current === "pending") {
    return (
      <button type="button" className="cmy-member-chip cmy-member-chip--pending" disabled>
        Requested
      </button>
    );
  }

  return (
    <button
      type="button"
      className="cmy-member-chip cmy-member-chip--add"
      disabled={busy}
      aria-label="Add to network"
      onClick={() => void add()}
    >
      {busy ? "…" : "Add"}
    </button>
  );
}

function CommunityAddMemberForm({
  community,
  members,
  onCountChange,
  autoFocus = false,
}: {
  community: CommunityDTO;
  members: CommunityMemberDTO[];
  onCountChange: () => Promise<void>;
  autoFocus?: boolean;
}) {
  const canManage = community.isOrganizer;
  const [addQuery, setAddQuery] = useState("");
  const [addResults, setAddResults] = useState<PersonSearchResultDTO[]>([]);
  const [addBusy, setAddBusy] = useState(false);
  const [addErr, setAddErr] = useState<string | null>(null);
  const addDebounce = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!canManage || !addQuery.trim()) {
      setAddResults([]);
      return;
    }
    if (addDebounce.current) clearTimeout(addDebounce.current);
    addDebounce.current = setTimeout(() => {
      const memberIds = new Set(members.map((m) => m.user.id));
      void api<SearchResultsDTO>(`/api/search?q=${encodeURIComponent(addQuery.trim())}`)
        .then((r) => setAddResults(r.people.filter((p) => !memberIds.has(p.user.id))))
        .catch(() => setAddResults([]));
    }, 300);
    return () => {
      if (addDebounce.current) clearTimeout(addDebounce.current);
    };
  }, [addQuery, canManage, members]);

  async function addMember(userId: string) {
    if (!canManage) return;
    setAddBusy(true);
    setAddErr(null);
    try {
      await api(`/api/communities/${community.id}/members`, {
        method: "POST",
        body: JSON.stringify({ userId }),
      });
      setAddQuery("");
      setAddResults([]);
      await onCountChange();
    } catch (e) {
      setAddErr(parseApiError(e));
    } finally {
      setAddBusy(false);
    }
  }

  if (!canManage) return null;

  return (
    <div className="cmy-add-member">
      {addErr && <p className="cmy-err">{addErr}</p>}
      <label className="cmy-field">
        <input
          className="cmy-input"
          aria-label="Add a member"
          placeholder="Add someone by name…"
          value={addQuery}
          autoFocus={autoFocus}
          onChange={(e) => setAddQuery(e.target.value)}
        />
      </label>
      {addResults.length > 0 && (
        <ul className="cmy-add-member-results">
          {addResults.map((p) => (
            <li key={p.user.id} className="cmy-member-row">
              <div className="cmy-member-link-row">
                <Avatar seed={p.user.avatarSeed} style={p.user.avatarStyle} photoDataUrl={p.user.avatarPhotoDataUrl} params={p.user.avatarParams} size="sm" />
                <span className="cmy-member-copy">
                  <strong className="cmy-member-name">{p.user.firstName} {p.user.lastName ?? ""}</strong>
                </span>
              </div>
              <button
                type="button"
                className="cmy-member-chip cmy-member-chip--add"
                disabled={addBusy}
                onClick={() => void addMember(p.user.id)}
              >
                Add
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function MembersTab({
  community,
  members,
  pendingMembers,
  onCountChange,
}: {
  community: CommunityDTO;
  members: CommunityMemberDTO[];
  pendingMembers: CommunityMemberDTO[];
  onCountChange: () => Promise<void>;
}) {
  const { user } = useAuth();
  const navigate = useNavigate();
  // Real organizer only (same as P0 non-member-permissions fix — never admin).
  const canManage = community.isOrganizer;
  const organizer =
    members.find((m) => m.user.id === community.organizer.id) ??
    members.find((m) => m.role === "organizer") ??
    members[0];
  const rest = members.filter((m) => m.user.id !== organizer?.user.id);
  const [handoff, setHandoff] = useState<CommunityMemberDTO | null>(null);
  const [handoffBusy, setHandoffBusy] = useState(false);
  const [handoffErr, setHandoffErr] = useState<string | null>(null);

  async function remove(userId: string) {
    if (!canManage) return;
    await api(`/api/communities/${community.id}/members/${userId}`, { method: "DELETE" });
    await onCountChange();
  }

  async function confirmHandoff() {
    if (!handoff) return;
    setHandoffBusy(true);
    setHandoffErr(null);
    try {
      await api(`/api/communities/${community.id}/transfer-organizer`, {
        method: "POST",
        body: JSON.stringify({ newOrganizerId: handoff.user.id }),
      });
      navigate("/communities");
    } catch (e) {
      setHandoffErr(cleanError(e));
    } finally {
      setHandoffBusy(false);
    }
  }

  function memberRow(m: CommunityMemberDTO, roleLabel: string, opts?: { canRemove?: boolean }) {
    const isSelf = user?.id === m.user.id;
    return (
      <li key={m.user.id} className="cmy-member-row">
        <Link
          to={`/profile/${m.user.id}`}
          state={{ from: "community", communityId: community.id }}
          className="cmy-member-link-row"
        >
          <Avatar
            seed={m.user.avatarSeed}
            style={m.user.avatarStyle}
            photoDataUrl={m.user.avatarPhotoDataUrl}
            params={m.user.avatarParams}
            name={m.user.firstName}
            size="sm"
          />
          <span className="cmy-member-copy">
            <strong className="cmy-member-name">
              {m.user.firstName} {m.user.lastName ?? ""}
            </strong>
            <small>{isSelf ? "You" : roleLabel}</small>
            {canManage && m.screeningAnswer && (
              <small className="cmy-answer">“{m.screeningAnswer}”</small>
            )}
          </span>
        </Link>
        <div className="cmy-member-actions">
          <MemberNetworkButton
            userId={m.user.id}
            status={m.networkStatus}
            requestReceived={m.networkRequestReceived}
          />
          {opts?.canRemove && (
            <button
              type="button"
              className="cmy-member-chip cmy-member-chip--ghost"
              disabled={handoffBusy}
              onClick={() => {
                setHandoffErr(null);
                setHandoff(m);
              }}
            >
              Transfer
            </button>
          )}
          {opts?.canRemove && (
            <button
              type="button"
              className="cmy-member-icon"
              aria-label={`Remove ${m.user.firstName} from this community`}
              onClick={() => void remove(m.user.id)}
            >
              <UserMinus size={16} strokeWidth={2} aria-hidden="true" />
            </button>
          )}
          {isSelf && !community.isOrganizer && (
            <button
              type="button"
              className="cmy-member-chip cmy-member-chip--ghost"
              onClick={() =>
                void api(`/api/communities/${community.id}/leave`, { method: "POST" }).then(() => onCountChange())
              }
            >
              Leave
            </button>
          )}
        </div>
      </li>
    );
  }

  return (
    <section className="cmy-tabpanel">
      {canManage && (communityRequiresJoinApproval(community) || community.pendingRequestCount > 0) && (
        <JoinRequestsPanel
          communityId={community.id}
          canManage={canManage}
          pending={pendingMembers}
          onChange={onCountChange}
        />
      )}

      <div className="cmy-members-card">
        <div className="cmy-section-heading">
          <div>
            <h2>Members</h2>
            <p>{members.length} {members.length === 1 ? "person" : "people"} in this community.</p>
          </div>
        </div>

        {canManage && (
          <CommunityAddMemberForm
            community={community}
            members={members}
            onCountChange={onCountChange}
          />
        )}

        {handoff && (
          <div className="cmy-danger-zone" role="group">
            <h3 className="cmy-danger-title">Hand off & leave</h3>
            <p className="cmy-danger-copy">
              Make {handoff.user.firstName} the organizer of &ldquo;{community.name}&rdquo;?
              You&apos;ll leave the community.
            </p>
            {handoffErr && <p className="cmy-err">{handoffErr}</p>}
            <div className="cmy-danger-actions">
              <button
                type="button"
                className="cmy-btn cmy-btn--ghost"
                disabled={handoffBusy}
                onClick={() => setHandoff(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="cmy-btn cmy-btn--primary"
                disabled={handoffBusy}
                onClick={() => void confirmHandoff()}
              >
                {handoffBusy ? "Handing off…" : `Hand off to ${handoff.user.firstName}`}
              </button>
            </div>
          </div>
        )}

        <ul className="cmy-member-list">
          {organizer && memberRow(organizer, "Organizer")}
          {rest.map((m) => memberRow(m, "Member", { canRemove: canManage }))}
        </ul>
      </div>
    </section>
  );
}

function CommunitySocialPills({
  isOrganizer,
  links,
  onEdit,
}: {
  isOrganizer: boolean;
  links?: CommunitySocialLinks | null;
  onEdit: () => void;
}) {
  const items = [
    {
      key: "instagram",
      label: "Instagram",
      handle: links?.instagram,
      href: (h: string) => `https://instagram.com/${encodeURIComponent(h)}`,
      Icon: InstagramGlyph,
    },
    {
      key: "tiktok",
      label: "TikTok",
      handle: links?.tiktok,
      href: (h: string) => `https://www.tiktok.com/@${encodeURIComponent(h)}`,
      Icon: TikTokGlyph,
    },
    {
      key: "youtube",
      label: "YouTube",
      handle: links?.youtube,
      href: (h: string) => `https://youtube.com/@${encodeURIComponent(h)}`,
      Icon: YouTubeGlyph,
    },
    {
      key: "venmo",
      label: "Venmo",
      handle: links?.venmo,
      href: (h: string) => `https://venmo.com/${encodeURIComponent(h)}`,
      Icon: VenmoGlyph,
    },
    {
      key: "linktree",
      label: "Linktree",
      handle: links?.linktree,
      href: (h: string) => `https://linktr.ee/${encodeURIComponent(h)}`,
      Icon: LinktreeGlyph,
    },
    {
      key: "website",
      label: "Website",
      handle: links?.website,
      href: (h: string) => h.startsWith("http") ? h : `https://${h}`,
      Icon: WebsiteGlyph,
    },
  ];
  const visible = isOrganizer ? items : items.filter((it) => it.handle);
  if (visible.length === 0) return null;

  return (
    <div className="cmy-socials">
      {visible.map(({ key, label, handle, href, Icon }) =>
        handle ? (
          <a
            key={key}
            className={`social-pill social-pill--${key} is-active`}
            href={href(handle)}
            target="_blank"
            rel="noreferrer"
            aria-label={`@${handle} on ${label}`}
          >
            <Icon />
          </a>
        ) : (
          <button
            key={key}
            type="button"
            className={`social-pill social-pill--${key} is-empty`}
            onClick={onEdit}
            aria-label={`Add ${label}`}
          >
            <Icon />
          </button>
        ),
      )}
    </div>
  );
}

function InstagramGlyph() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2" y="2" width="20" height="20" rx="5.5" />
      <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37Z" />
      <line x1="17.5" y1="6.5" x2="17.51" y2="6.5" />
    </svg>
  );
}

function TikTokGlyph() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.15 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07Z" />
    </svg>
  );
}

function LinktreeGlyph() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="10" y="2" width="4" height="7" rx="2" />
      <rect x="3" y="9" width="4" height="7" rx="2" />
      <rect x="17" y="9" width="4" height="7" rx="2" />
      <rect x="10" y="9" width="4" height="13" rx="2" />
    </svg>
  );
}

function YouTubeGlyph() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M23.5 6.2a3 3 0 0 0-2.1-2.1C19.5 3.6 12 3.6 12 3.6s-7.5 0-9.4.5A3 3 0 0 0 .5 6.2C0 8.1 0 12 0 12s0 3.9.5 5.8a3 3 0 0 0 2.1 2.1c1.9.5 9.4.5 9.4.5s7.5 0 9.4-.5a3 3 0 0 0 2.1-2.1C24 15.9 24 12 24 12s0-3.9-.5-5.8ZM9.6 15.6V8.4l6.3 3.6-6.3 3.6Z" />
    </svg>
  );
}

function VenmoGlyph() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M18.9 2C19.6 3.2 20 4.6 20 6.1c0 4.6-3.9 10.6-7.1 14.8H5.5L2 2.8l6.2-.6 1.8 7.3C11.3 7 12.4 4.1 12.4 2c0-.7-.1-1.3-.3-1.9L18.9 2Z" />
    </svg>
  );
}

function WebsiteGlyph() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="10" />
      <path d="M2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
    </svg>
  );
}

function SettingsTab({
  community,
  members,
  pendingMembers,
  startOnAbout = false,
  onAboutOpened,
  onSaved,
  onRequestsChange,
  onLeft,
  onDeleted,
}: {
  community: CommunityDTO;
  members: CommunityMemberDTO[];
  pendingMembers: CommunityMemberDTO[];
  startOnAbout?: boolean;
  onAboutOpened?: () => void;
  onSaved: (c: CommunityDTO) => void;
  onRequestsChange: () => Promise<void>;
  onLeft: () => void;
  onDeleted: () => void;
}) {
  const coverRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(community.name);
  const [description, setDescription] = useState(community.description);
  const [instagram, setInstagram] = useState(community.socialLinks?.instagram ?? "");
  const [tiktok, setTiktok] = useState(community.socialLinks?.tiktok ?? "");
  const [linktree, setLinktree] = useState(community.socialLinks?.linktree ?? "");
  const [youtube, setYoutube] = useState(community.socialLinks?.youtube ?? "");
  const [venmo, setVenmo] = useState(community.socialLinks?.venmo ?? "");
  const [website, setWebsite] = useState(community.socialLinks?.website ?? "");
  const [categories, setCategories] = useState<CommunityCategory[]>(() => communityCategoriesOf(community));
  const [screening, setScreening] = useState(community.screeningQuestion ?? "");
  const [coverImage, setCoverImage] = useState<string | null>(community.coverImage ?? null);
  const [cropSrc, setCropSrc] = useState<string | null>(null);
  const [coverBusy, setCoverBusy] = useState(false);
  const [showCoverLib, setShowCoverLib] = useState(false);
  const [bulletinPermission, setBulletinPermission] = useState<CommunityPostingPermission>(community.bulletinPermission);
  const [planPostingPermission, setPlanPostingPermission] = useState<CommunityPostingPermission>(community.planPostingPermission);
  const [chatEnabled, setChatEnabled] = useState(community.chatEnabled);
  const [bulletinEnabled, setBulletinEnabled] = useState(community.bulletinEnabled);
  const [bulletinRequiresApproval, setBulletinRequiresApproval] = useState(community.bulletinRequiresApproval);
  const [visibility, setVisibility] = useState<CommunityAccessLevel>(community.visibility);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [openRow, setOpenRow] = useState<
    null | "name" | "category" | "about" | "screening" | "permissions" | "channels"
  >(null);

  useEffect(() => {
    setName(community.name);
    setDescription(community.description);
    setInstagram(community.socialLinks?.instagram ?? "");
    setTiktok(community.socialLinks?.tiktok ?? "");
    setLinktree(community.socialLinks?.linktree ?? "");
    setYoutube(community.socialLinks?.youtube ?? "");
    setVenmo(community.socialLinks?.venmo ?? "");
    setWebsite(community.socialLinks?.website ?? "");
    setCategories(communityCategoriesOf(community));
    setScreening(community.screeningQuestion ?? "");
    setCoverImage(community.coverImage ?? null);
    setBulletinPermission(community.bulletinPermission);
    setPlanPostingPermission(community.planPostingPermission);
    setChatEnabled(community.chatEnabled);
    setBulletinEnabled(community.bulletinEnabled);
    setBulletinRequiresApproval(community.bulletinRequiresApproval);
    setVisibility(community.visibility);
  }, [community]);

  useEffect(() => {
    if (!startOnAbout) return;
    setOpenRow("about");
    onAboutOpened?.();
  }, [startOnAbout, onAboutOpened]);

  async function applyCoverFile(file: File) {
    setCoverBusy(true);
    setErr(null);
    try {
      setCropSrc(await fileToResizedDataUrl(file, 1600, 0.9));
    } catch {
      setErr("Couldn't read that image. Try another.");
    } finally {
      setCoverBusy(false);
    }
  }

  async function openCoverUpload() {
    if (isNative()) {
      setErr(null);
      try {
        const dataUrl = await pickPhotoNative({ maxPx: 1600, quality: 0.9 });
        if (dataUrl) setCropSrc(dataUrl);
      } catch {
        /* user canceled */
      }
      return;
    }
    coverRef.current?.click();
  }

  async function save() {
    setBusy(true);
    setMsg(null);
    setErr(null);
    try {
      if (!coverImage) {
        setErr("A cover photo is required");
        setBusy(false);
        return;
      }
      if (categories.length === 0) {
        setErr("Pick at least one category");
        setBusy(false);
        return;
      }
      const prevCover = community.coverImage ?? null;
      const updated = await api<CommunityDTO>(`/api/communities/${community.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          name,
          description,
          socialLinks: {
            instagram,
            tiktok,
            linktree,
            youtube,
            venmo,
            website,
          },
          category: categories[0],
          categories,
          screeningQuestion: screening,
          bulletinPermission,
          planPostingPermission,
          chatEnabled,
          bulletinEnabled,
          bulletinRequiresApproval,
          visibility,
          ...(coverImage !== prevCover ? { coverImage } : {}),
        }),
      });
      onSaved(updated);
      setName(updated.name);
      setDescription(updated.description);
      setInstagram(updated.socialLinks?.instagram ?? "");
      setTiktok(updated.socialLinks?.tiktok ?? "");
      setLinktree(updated.socialLinks?.linktree ?? "");
      setYoutube(updated.socialLinks?.youtube ?? "");
      setVenmo(updated.socialLinks?.venmo ?? "");
      setWebsite(updated.socialLinks?.website ?? "");
      setCategories(communityCategoriesOf(updated));
      setScreening(updated.screeningQuestion ?? "");
      setCoverImage(updated.coverImage ?? null);
      setBulletinPermission(updated.bulletinPermission);
      setPlanPostingPermission(updated.planPostingPermission);
      setChatEnabled(updated.chatEnabled);
      setBulletinEnabled(updated.bulletinEnabled);
      setBulletinRequiresApproval(updated.bulletinRequiresApproval);
      setVisibility(updated.visibility);
      setMsg("Saved.");
    } catch (e) {
      setErr(cleanError(e));
    } finally {
      setBusy(false);
    }
  }

  // Organizer-only — Settings tab is already gated, but mirror canManage into
  // the panel so Approve/Decline never render without an organizer check.
  const canManage = community.isOrganizer;

  return (
    <section className="cmy-tabpanel cmy-settings">
      {canManage && (communityRequiresJoinApproval(community) || community.pendingRequestCount > 0) && (
        <JoinRequestsPanel
          communityId={community.id}
          canManage={canManage}
          pending={pendingMembers}
          onChange={onRequestsChange}
        />
      )}
      <div className="cmy-cover-upload">
        <span className="cmy-field-label">Cover image</span>
        {coverImage ? (
          <div className="cmy-cover-preview" style={{ backgroundImage: `url(${coverImage})` }}>
            <div className="cmy-cover-preview-actions">
              <button
                type="button"
                className="cmy-btn cmy-btn--ghost cmy-btn--sm"
                disabled={coverBusy}
                onClick={() => setShowCoverLib(true)}
              >
                Library
              </button>
              <button
                type="button"
                className="cmy-btn cmy-btn--ghost cmy-btn--sm"
                disabled={coverBusy}
                onClick={() => void openCoverUpload()}
              >
                Upload
              </button>
            </div>
          </div>
        ) : (
          <div className="cmy-cover-empty">
            <button
              type="button"
              className="cmy-cover-upload-btn"
              disabled={coverBusy}
              onClick={() => setShowCoverLib(true)}
            >
              Choose from library
            </button>
            <button
              type="button"
              className="cmy-btn cmy-btn--ghost cmy-btn--sm"
              disabled={coverBusy}
              onClick={() => void openCoverUpload()}
            >
              {coverBusy ? "Uploading…" : "Upload your own"}
            </button>
          </div>
        )}
        <input
          ref={coverRef}
          type="file"
          accept="image/*"
          style={{ display: "none" }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void applyCoverFile(f);
            if (coverRef.current) coverRef.current.value = "";
          }}
        />
      </div>
      {showCoverLib && (
        <CoverLibraryModal
          onPick={(url) => {
            setCoverImage(url);
            setShowCoverLib(false);
          }}
          onClose={() => setShowCoverLib(false)}
        />
      )}
      {cropSrc && (
        <AvatarCropModal
          src={cropSrc}
          shape="rect"
          aspect={16 / 9}
          stageMax={420}
          outputPx={1200}
          title="Position your cover"
          subtitle="Drag and zoom. The cover keeps this wide shape."
          onCancel={() => setCropSrc(null)}
          onConfirm={(dataUrl) => {
            setCoverImage(dataUrl);
            setCropSrc(null);
          }}
        />
      )}

      <div className="cmy-settings-list">
        <SettingsRow
          id="name"
          label="Name"
          summary={name || "Untitled"}
          open={openRow === "name"}
          onToggle={() => setOpenRow((r) => (r === "name" ? null : "name"))}
        >
          <input className="cmy-input" value={name} onChange={(e) => setName(e.target.value)} />
        </SettingsRow>

        <SettingsRow
          id="category"
          label="Categories"
          summary={communityCategoryLine({ category: categories[0] ?? community.category, categories }) || "Pick up to 3"}
          open={openRow === "category"}
          onToggle={() => setOpenRow((r) => (r === "category" ? null : "category"))}
        >
          <div className="cmy-create-cats" role="group" aria-label="Categories">
            {ALL_COMMUNITY_CATEGORIES.map((c) => {
              const selected = categories.includes(c);
              const blocked = !selected && categories.length >= MAX_COMMUNITY_CATEGORIES;
              return (
                <button
                  key={c}
                  type="button"
                  className={`cmy-cat-pill ${selected ? "is-active" : ""}`}
                  aria-pressed={selected}
                  disabled={blocked}
                  onClick={() => setCategories((prev) => toggleCommunityCategory(prev, c))}
                >
                  {COMMUNITY_CATEGORY_LABELS[c]}
                </button>
              );
            })}
          </div>
        </SettingsRow>

        <SettingsRow
          id="about"
          label="About"
          summary={description.trim() ? description.trim().slice(0, 48) + (description.trim().length > 48 ? "…" : "") : "Add a description"}
          open={openRow === "about"}
          onToggle={() => setOpenRow((r) => (r === "about" ? null : "about"))}
        >
          <textarea
            className="cmy-textarea"
            rows={4}
            value={description}
            placeholder="What is this community about? Paste your profile link to connect it."
            onChange={(e) => setDescription(e.target.value)}
          />
          <div className="cmy-social-fields">
          <label className="cmy-field">
            <span>Instagram</span>
            <input
              className="cmy-input"
              value={instagram}
              placeholder="@handle"
              maxLength={200}
              onChange={(e) => setInstagram(e.target.value)}
            />
          </label>
          <label className="cmy-field">
            <span>TikTok</span>
            <input
              className="cmy-input"
              value={tiktok}
              placeholder="@handle"
              maxLength={200}
              onChange={(e) => setTiktok(e.target.value)}
            />
          </label>
          <label className="cmy-field">
            <span>YouTube</span>
            <input
              className="cmy-input"
              value={youtube}
              placeholder="@handle"
              maxLength={200}
              onChange={(e) => setYoutube(e.target.value)}
            />
          </label>
          <label className="cmy-field">
            <span>Venmo</span>
            <input
              className="cmy-input"
              value={venmo}
              placeholder="@handle"
              maxLength={200}
              onChange={(e) => setVenmo(e.target.value)}
            />
          </label>
          <label className="cmy-field">
            <span>Linktree</span>
            <input
              className="cmy-input"
              value={linktree}
              placeholder="linktr.ee/you"
              maxLength={200}
              onChange={(e) => setLinktree(e.target.value)}
            />
          </label>
          <label className="cmy-field">
            <span>Website</span>
            <input
              className="cmy-input"
              value={website}
              placeholder="https://yoursite.com"
              maxLength={500}
              onChange={(e) => setWebsite(e.target.value)}
            />
          </label>
          </div>
        </SettingsRow>

        <SettingsRow
          id="screening"
          label="Screening"
          summary={
            screening.trim()
              ? "Question set"
              : visibility === "members_only"
                ? "Approval required"
                : "Anyone can join"
          }
          open={openRow === "screening"}
          onToggle={() => setOpenRow((r) => (r === "screening" ? null : "screening"))}
        >
          <p className="cmy-hint" style={{ margin: "0 0 8px" }}>
            {visibility === "members_only"
              ? "Optional. People still need your approval to join."
              : "Leave blank and anyone can walk in."}
          </p>
          <textarea
            className="cmy-textarea"
            rows={3}
            value={screening}
            placeholder="e.g. What's your typical pace?"
            onChange={(e) => setScreening(e.target.value)}
          />
        </SettingsRow>

        <SettingsRow
          id="permissions"
          label="Permissions"
          summary={
            visibility === "everyone"
              ? "Open · plans " + (planPostingPermission === "members" ? "anyone" : "organizer")
              : "Members only · plans " + (planPostingPermission === "members" ? "anyone" : "organizer")
          }
          open={openRow === "permissions"}
          onToggle={() => setOpenRow((r) => (r === "permissions" ? null : "permissions"))}
        >
          <div className="cmy-field">
            <span>Who can post plans?</span>
            <Segmented
              value={planPostingPermission}
              onChange={setPlanPostingPermission}
              options={[["members", "All members"], ["organizer_only", "Organizer only"]]}
            />
          </div>
          <div className="cmy-field" style={{ marginTop: 12 }}>
            <span>Who&apos;s inside</span>
            <Segmented
              value={visibility}
              onChange={setVisibility}
              options={[["everyone", "Everyone"], ["members_only", "Members only"]]}
            />
          </div>
          {bulletinEnabled && (
            <>
              <div className="cmy-field" style={{ marginTop: 12 }}>
                <span>Who can post to the bulletin?</span>
                <Segmented
                  value={bulletinPermission}
                  onChange={setBulletinPermission}
                  options={[["members", "All members"], ["organizer_only", "Organizer only"]]}
                />
              </div>
              {bulletinPermission === "members" && (
                <div className="cmy-toggle-row" style={{ marginTop: 12 }}>
                  <span>Require approval for member posts</span>
                  <button
                    type="button"
                    className={`cmy-chip-toggle ${bulletinRequiresApproval ? "is-active" : ""}`}
                    aria-pressed={bulletinRequiresApproval}
                    onClick={() => setBulletinRequiresApproval((v) => !v)}
                  >
                    {bulletinRequiresApproval ? "On" : "Off"}
                  </button>
                </div>
              )}
            </>
          )}
        </SettingsRow>

        <SettingsRow
          id="channels"
          label="Chat & Bulletin"
          summary={[
            chatEnabled ? "Chat on" : "Chat off",
            bulletinEnabled ? "Bulletin on" : "Bulletin off",
          ].join(" · ")}
          open={openRow === "channels"}
          onToggle={() => setOpenRow((r) => (r === "channels" ? null : "channels"))}
        >
          <div className="cmy-toggle-row">
            <span>Group Chat</span>
            <button
              type="button"
              className={`cmy-chip-toggle ${chatEnabled ? "is-active" : ""}`}
              aria-pressed={chatEnabled}
              onClick={() => setChatEnabled((v) => !v)}
            >
              {chatEnabled ? "On" : "Off"}
            </button>
          </div>
          <div className="cmy-toggle-row" style={{ marginTop: 12 }}>
            <span>Bulletin</span>
            <button
              type="button"
              className={`cmy-chip-toggle ${bulletinEnabled ? "is-active" : ""}`}
              aria-pressed={bulletinEnabled}
              onClick={() => setBulletinEnabled((v) => !v)}
            >
              {bulletinEnabled ? "On" : "Off"}
            </button>
          </div>
        </SettingsRow>
      </div>

      {err && <p className="cmy-err">{err}</p>}
      {msg && <p className="cmy-saved">{msg}</p>}
      <button type="button" className="cmy-btn cmy-btn--primary cmy-btn--block" disabled={busy} onClick={save}>
        Save changes
      </button>

      <OrganizerExitControls
        community={community}
        members={members}
        onLeft={onLeft}
        onDeleted={onDeleted}
      />
    </section>
  );
}

/**
 * Transfer-then-leave (hand off to an active member) or delete the community
 * outright. Lives in Settings so organizers have one place for ownership exit.
 */
function OrganizerExitControls({
  community,
  members: allMembers,
  onLeft,
  onDeleted,
}: {
  community: CommunityDTO;
  members: CommunityMemberDTO[];
  onLeft: () => void;
  onDeleted: () => void;
}) {
  const members = allMembers.filter(
    (m) => m.user.id !== community.organizer.id && m.status !== "pending",
  );
  const [transferOpen, setTransferOpen] = useState(false);
  const [pendingTransfer, setPendingTransfer] = useState<CommunityMemberDTO | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function transferTo(member: CommunityMemberDTO) {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/communities/${community.id}/transfer-organizer`, {
        method: "POST",
        body: JSON.stringify({ newOrganizerId: member.user.id }),
      });
      onLeft();
    } catch (e) {
      setError(cleanError(e));
    } finally {
      setBusy(false);
    }
  }

  async function deleteCommunity() {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/communities/${community.id}`, { method: "DELETE" });
      onDeleted();
    } catch (e) {
      setError(cleanError(e));
    } finally {
      setBusy(false);
    }
  }

  if (pendingTransfer) {
    return (
      <div className="cmy-danger-zone" role="group">
        <h3 className="cmy-danger-title">Hand off & leave</h3>
        <p className="cmy-danger-copy">
          Make {pendingTransfer.user.firstName} the organizer of &ldquo;{community.name}&rdquo;?
          You&apos;ll leave the community.
        </p>
        {error && <p className="cmy-err">{error}</p>}
        <div className="cmy-danger-actions">
          <button
            type="button"
            className="cmy-btn cmy-btn--ghost"
            disabled={busy}
            onClick={() => setPendingTransfer(null)}
          >
            Cancel
          </button>
          <button
            type="button"
            className="cmy-btn cmy-btn--primary"
            disabled={busy}
            onClick={() => void transferTo(pendingTransfer)}
          >
            {busy ? "Handing off…" : `Hand off to ${pendingTransfer.user.firstName}`}
          </button>
        </div>
      </div>
    );
  }

  if (confirmDelete) {
    return (
      <div className="cmy-danger-zone" role="group">
        <h3 className="cmy-danger-title">Delete community</h3>
        <p className="cmy-danger-copy">
          Permanently delete &ldquo;{community.name}&rdquo;? This removes members, the bulletin,
          and chat, and cancels any open community plans. This can&apos;t be undone.
        </p>
        {error && <p className="cmy-err">{error}</p>}
        <div className="cmy-danger-actions">
          <button
            type="button"
            className="cmy-btn cmy-btn--ghost"
            disabled={busy}
            onClick={() => setConfirmDelete(false)}
          >
            Cancel
          </button>
          <button
            type="button"
            className="cmy-btn cmy-btn--danger"
            disabled={busy}
            onClick={() => void deleteCommunity()}
          >
            {busy ? "Deleting…" : "Delete permanently"}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="cmy-danger-zone">
      <h3 className="cmy-danger-title">Leave or delete</h3>
      <p className="cmy-danger-copy">
        Hand the community to another member and leave, or delete it for everyone.
      </p>
      {error && <p className="cmy-err">{error}</p>}

      {!transferOpen ? (
        <button
          type="button"
          className="cmy-btn cmy-btn--ghost cmy-btn--block"
          disabled={busy}
          onClick={() => setTransferOpen(true)}
        >
          Transfer & leave
        </button>
      ) : members.length === 0 ? (
        <p className="cmy-hint">
          Add another active member first, then you can hand off. Or delete the community below.
        </p>
      ) : (
        <ul className="cmy-transfer-list">
          {members.map((m) => (
            <li key={m.user.id}>
              <button
                type="button"
                className="cmy-transfer-pick"
                disabled={busy}
                onClick={() => setPendingTransfer(m)}
              >
                <Avatar
                  seed={m.user.avatarSeed}
                  style={m.user.avatarStyle}
                  photoDataUrl={m.user.avatarPhotoDataUrl}
                  params={m.user.avatarParams}
                  size="sm"
                />
                <span>
                  {m.user.firstName} {m.user.lastName ?? ""}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      <button
        type="button"
        className="cmy-btn cmy-btn--danger-ghost cmy-btn--block"
        disabled={busy}
        onClick={() => {
          setTransferOpen(false);
          setConfirmDelete(true);
        }}
      >
        Delete community
      </button>
    </div>
  );
}

function SettingsRow({
  id,
  label,
  summary,
  open,
  onToggle,
  children,
}: {
  id: string;
  label: string;
  summary: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const panelId = `cmy-settings-panel-${id}`;
  return (
    <div className={`cmy-settings-row ${open ? "is-open" : ""}`}>
      <button
        type="button"
        className="cmy-settings-row-trigger"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={onToggle}
      >
        <span className="cmy-settings-row-text">
          <span className="cmy-settings-row-label">{label}</span>
          <span className="cmy-settings-row-summary">{summary}</span>
        </span>
        <span className="cmy-settings-row-chevron" aria-hidden="true">
          {open ? "▾" : "›"}
        </span>
      </button>
      {open && (
        <div className="cmy-settings-row-panel" id={panelId}>
          {children}
        </div>
      )}
    </div>
  );
}

function Segmented<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T;
  onChange: (v: T) => void;
  options: Array<[T, string]>;
}) {
  return (
    <div className="cmy-segmented">
      {options.map(([val, label]) => (
        <button
          key={val}
          type="button"
          className={`cmy-seg ${value === val ? "cmy-seg--active" : ""}`}
          onClick={() => onChange(val)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function cleanError(e: unknown): string {
  return parseApiError(e);
}
