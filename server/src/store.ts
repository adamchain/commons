import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFile } from "node:fs";
import { dirname, resolve } from "node:path";
import { isMongoConnected } from "./lib/db.js";
import { mongoMirror } from "./mongoMirror.js";
import type {
  AgeRange,
  AvatarStyle,
  CommunityAccessLevel,
  CommunityCategory,
  CommunityCreationStatus,
  CommunityMemberRole,
  CommunityMemberStatus,
  CommunityPostingPermission,
  CommunityVisibility,
  ForumPostApprovalStatus,
  ForumSort,
  InterestTag,
  JoinType,
  ParticipationState,
  PlanKind,
  PlanVisibility,
} from "./types/shared.js";
import { ALL_INTERESTS, normalizeCommunityCategory, parseCommunityCategories } from "./types/shared.js";

/** Founder admin filters saved as that person's default dashboard view. */
export interface AdminDashboardView {
  from: string;
  /** A calendar day, or "today" so the end of the range stays current. */
  to: string;
  /** Rolling windows are reapplied on each load. `custom` uses `from` and `to`. */
  preset: "since_launch" | "last_7" | "last_30" | "custom";
  communityId: string | null;
  neighborhoodId: string | null;
  includeSeed: boolean;
}

export interface UserRecord {
  id: string;
  phoneNumber: string;
  /** `verify` = signed up via Twilio Verify; `seed` = demo data. */
  accountSource?: "verify" | "seed";
  /**
   * First touch at signup: an ad pixel/UTM, a shared plan, an invite, or a
   * direct open. Set once when the account is created.
   */
  signupSource?: {
    label: string;
    utmSource?: string;
    utmMedium?: string;
    utmCampaign?: string;
    referrer?: string;
    landingPath?: string;
    fbclid?: string;
    ttclid?: string;
    gclid?: string;
    fbp?: string;
    fbc?: string;
  } | null;
  /** Optional answer to "How did you hear about COMMONS?" */
  heardAbout?: string | null;
  /** Optional answer to "Who invited you?" */
  invitedByName?: string | null;
  /** Set when they pass the signup questions, including if they leave them blank. */
  signupSurveyAnsweredAt?: string | null;
  /** Where the account was created. Missing on accounts from before this was stored. */
  signupPlatform?: "web" | "ios" | "android" | null;
  /** Set when a web signup later opens the iOS or Android app. */
  mobileOpenedAt?: string | null;
  firstName: string;
  lastName?: string;
  /** Optional digest email. Phone is still the login. */
  email?: string | null;
  bio?: string;
  ageRange?: AgeRange | null;
  ageConfirmedAt?: string | null;
  /** Primary hood — mirrors first of neighborhoodIds when set. */
  neighborhoodId: string | null;
  /** Optional on legacy rows. */
  neighborhoodIds?: string[];
  interests: InterestTag[];
  avatarSeed: string;
  avatarStyle: AvatarStyle;
  avatarPhotoDataUrl?: string;
  /** DiceBear URL overrides query string (e.g. "top=longHair&skinColor=614335"). */
  avatarParams?: string;
  onboardingComplete: boolean;
  createdAt: string;
  /** One-way network — people added after shared plans. */
  networkIds?: string[];
  /** UserIds who have requested to connect with this user (awaiting accept). */
  incomingNetworkRequests?: string[];
  /** Plan ids where the user dismissed the post-event network prompt. */
  dismissedNetworkPromptPlanIds?: string[];
  /** Social links — only surfaced to viewers who share a past plan or DM. */
  socialLinks?: { instagram?: string; tiktok?: string };
  /** Extra profile photos, newest last. Capped at 5. */
  profilePhotos?: string[];
  /** ISO timestamp the user tapped through the community-guidelines acknowledgment. */
  guidelinesAcknowledgedAt?: string | null;
  /** ISO timestamp the user scrolled through and accepted the Terms of Service. */
  termsAcceptedAt?: string | null;
  /** ISO timestamp the user scrolled through and accepted the Privacy Policy. */
  privacyAcceptedAt?: string | null;
  /** Notification toggles. Stored as a partial — missing keys default to true at the boundary. */
  notificationPrefs?: Partial<{
    someoneJoinedYourPlan: boolean;
    planTomorrow: boolean;
    planInTwoHours: boolean;
    planDayOf: boolean;
    interestedNudge: boolean;
    planInvite: boolean;
    newGroupChatMessage: boolean;
    postPlanNetworkNudge: boolean;
    didThisHappen: boolean;
    planStillOn: boolean;
    networkRequests: boolean;
    communityActivity: boolean;
    planCancellation: boolean;
    weeklyFridayDigest: boolean;
    lookingForRecovery: boolean;
    pushEnabled: boolean;
  }>;
  /** Calendar day in America/New_York for the daily push count. */
  pushDay?: string;
  /** Plan and activity pushes already sent on pushDay. Chat does not count. */
  pushCount?: number;
  /** UserIds this person has blocked. Blocking is one-directional but visibility checks treat it as mutual. */
  blockedUserIds?: string[];
  /** Whether this user's name surfaces in People search results. Missing/undefined defaults to true. */
  discoverableBySearch?: boolean;
  /**
   * Private by default. Public lets people outside this user's network see the
   * plans and communities they have chosen to show.
   */
  profilePublic?: boolean;
  /** When the account is public, strangers can see this person's plans. */
  showPlansPublicly?: boolean;
  /** When the account is public, strangers can see this person's communities. */
  showCommunitiesPublicly?: boolean;
  /** Device location the user chose to share. Used to rank nearby plans. */
  locationLat?: number | null;
  locationLng?: number | null;
  /** Set when they share location or explicitly continue without it. */
  locationPromptAnsweredAt?: string | null;
  /** Human-readable city label from reverse geocoding, e.g. "Villanova, PA". */
  locationLabel?: string | null;
  /** Conversation ids this user has muted — chat still works, notifications go quiet. */
  mutedConversationIds?: string[];
  /** Conversations the user explicitly left / removed from inbox. ensure* must
   *  not re-add them until they open the thread again (which clears this). */
  leftConversationIds?: string[];
  /** Inbox pins, most recently pinned first. Those rows stay above the rest. */
  pinnedConversationIds?: string[];
  /** Set when COMMONS ejects the account for Terms / UGC violations. Blocks sign-in. */
  ejectedAt?: string | null;
  /**
   * Bumped on logout. Session JWTs carry the same number; a mismatch means
   * the token was signed before the latest logout.
   */
  sessionVersion?: number;
  /** Founder admin filters saved as this person's default dashboard view. */
  adminDashboardView?: AdminDashboardView | null;
}

export interface NeighborhoodRecord {
  id: string;
  name: string;
  metro: string;
  adjacent: string[];
  lat?: number;
  lng?: number;
}

export interface PlanRecord {
  id: string;
  creatorId: string;
  /** Additional hosts (e.g. "make a plan with X" co-creates). Optional. */
  coHostIds?: string[];
  title: string;
  neighborhoodId: string;
  /**
   * Inline venue snapshot. `placeId` is the Google Places ID when the host
   * picked a suggestion — it lets us group plans by venue (pin records,
   * frequency, "people who went to X" nudges) without needing a separate
   * Venue table on day one. Absent on flexible-location plans and on
   * user-typed custom venues.
   */
  location: {
    name: string;
    address: string;
    lat?: number;
    lng?: number;
    placeId?: string;
  };
  date: string;
  time: string;
  isFlexibleTime: boolean;
  /** True when the host picked "Anytime" — date is a far-future placeholder until lock-in. */
  isFlexibleDate?: boolean;
  /** True when the host picked "This week" — `date` is the week's Saturday for sorting only. */
  isThisWeek?: boolean;
  /** Optional on legacy rows — normalized when serving. */
  isFlexibleLocation?: boolean;
  endTime?: string;
  tags: InterestTag[];
  description?: string;
  hostEmoji: string;
  planKind?: PlanKind;
  visibility?: PlanVisibility;
  visibilityCommunityTag?: InterestTag | null;
  /**
   * Real-community target. Reserved for the V1.5 communities feature (run clubs,
   * book clubs, etc.) — the field exists on every plan now so future community
   * posts don't need a schema migration. Null on every current plan.
   */
  communityId?: string | null;
  /**
   * Per-plan visibility within a community (public / community_only). Required
   * when `communityId` is set; null otherwise. `community_only` plans are only
   * served to that community's active members.
   */
  communityVisibility?: CommunityVisibility | null;
  /** Total spots including host. Null/undefined means open / no cap. */
  capacity?: number | null;
  /** How RSVPs are accepted; defaults to "open" if absent. */
  joinType?: JoinType;
  /**
   * "Keep details private until people join." When true, anyone who hasn't
   * joined (host, co-hosts, Going/approved) sees only the title and day —
   * no time, venue, neighborhood, address, host, or attendees. Enforced
   * server-side in planSummary and on every public/share surface.
   */
  hideDetailsUntilJoined?: boolean;
  /** Host closed the plan, or it filled because every spot was taken. */
  markedFull?: boolean;
  /**
   * "host" stays closed until the host reopens it.
   * "capacity" clears itself when a Going seat frees up.
   * Absent on older rows that the host marked full by hand.
   */
  fullSource?: "host" | "capacity" | null;
  /** People removed when the plan filled, so they can hear if a spot opens. */
  spotWaitlistUserIds?: string[];
  /** Stamp of the last time a spot opened, used to notify the waitlist once. */
  spotOpenedAt?: string | null;
  /** Unused. Full plans remove Interested people immediately instead of a timed note. */
  notifyInterestedWhenFull?: boolean;
  isRecurring?: boolean;
  /**
   * Series lineage for recurring plans. When `isRecurring` is true on the first
   * post, `seriesId` is set to that plan's own id; future instances spawned
   * from the series share the same `seriesId`. This is what lets us later
   * promote an active series into a Community (e.g. weekly run club) without
   * a migration — the membership lives in `participations` joined on
   * `seriesId`.
   */
  seriesId?: string | null;
  lockedAt?: string | null;
  flyerDataUrl?: string;
  /** Optional event flyer/poster attached by the host — stored like the cover
   *  (base64 or proxy URL), shown on the plan separate from `flyerDataUrl`. */
  flyerAttachmentDataUrl?: string;
  /**
   * Host-proposed date/time change waiting to be applied. Set by
   * `propose-time`, cleared by `apply-time` / `delete propose-time`. The plan's
   * real `date`/`time` don't move until the host applies — until then the
   * proposal is just a banner participants see.
   */
  pendingTimeProposal?: {
    date: string;
    time: string;
    isFlexibleTime: boolean;
    proposedAt: string;
  } | null;
  /** Optional shareable link the host attached (event page, ticket page, etc.). */
  flyerLinkUrl?: string;
  /** Cached OG-style preview of `flyerLinkUrl` captured at create time. */
  flyerLinkPreview?: {
    title?: string;
    description?: string;
    image?: string;
    siteName?: string;
  };
  /** ISO timestamp when the host cancelled this plan. Null/absent = active. */
  cancelledAt?: string | null;
  /** ISO timestamp when the host put hosting up for grabs (anyone can claim). */
  upForGrabsAt?: string | null;
  /**
   * Host answer to "Did this happen?" ~2h after start.
   * yes | no | rescheduled — null/absent = unanswered.
   */
  happenedOutcome?: "yes" | "no" | "rescheduled" | null;
  /** When the host answered "Did this happen?". */
  happenedAt?: string | null;
  /** Admin pin. While set, the plan stays at the top of the feed. */
  feedPinnedAt?: string | null;
  /** Quiet for 21 days — off the feed. Members can post it themselves. */
  expiredAt?: string | null;
  /** Host answered "Still on?" yes. Resets the quiet clock. */
  stillOnAt?: string | null;
  /** When the "Still on?" prompt last went out. */
  quietPromptAt?: string | null;
  /** Group chat for this event. Absent or true = on. False hides and blocks the thread. */
  chatEnabled?: boolean;
  /** Host chose to keep the group chat after the event ended. */
  chatKeptAt?: string | null;
  /**
   * When visibility is network and this list is non-empty, only these people
   * (plus the host and anyone who already RSVP'd) can see the plan.
   * Empty or absent means the whole network.
   */
  audienceUserIds?: string[];
  createdAt: string;
}

export interface ParticipationRecord {
  id: string;
  planId: string;
  userId: string;
  state: ParticipationState;
  /** First-join timestamp. Preserved across state toggles. Absent on legacy rows. */
  createdAt?: string;
  updatedAt: string;
  /**
   * Post-plan attendance signal. `true` = confirmed they went (via the
   * post-plan prompt / feedback submission). `null` or absent = unanswered or
   * pre-event. We never set `false` automatically — silence is not a no-show.
   */
  attended?: boolean | null;
}

export interface ConversationRecord {
  id: string;
  /**
   * Owning plan. Empty string ("") for a community conversation, which is
   * anchored by `communityId` instead — this keeps `planId` a required non-null
   * string so plan-keyed lookups never have to guard for undefined.
   */
  planId: string;
  /** Set only on the persistent per-community group chat. */
  communityId?: string | null;
  type: "group" | "dm";
  participantIds: string[];
  createdAt: string;
  lastMessageAt: string;
  /** Network DM: these users cannot see the thread until they accept a connect request. */
  hiddenFromUserIds?: string[];
  /**
   * Optional display name for a network group chat (type "group", no plan and
   * no community). Plan and community threads take their title from the plan /
   * community instead and leave this unset.
   */
  name?: string;
  /** Creator of a network group chat — acts as its host for polls / clearing. */
  ownerId?: string;
}

export interface PollOption {
  id: string;
  text: string;
}

/** Poll attached to a message of kind "poll". Single-choice, named voters. */
export interface PollData {
  question: string;
  options: PollOption[];
  /** optionId → userIds who picked it. Single-choice: a user is in at most one. */
  votes: Record<string, string[]>;
  closed: boolean;
  closedAt?: string;
}

export interface MessageRecord {
  id: string;
  conversationId: string;
  senderId: string;
  body: string;
  createdAt: string;
  readBy: string[];
  kind?: "user" | "system" | "poll";
  /** Emoji → userIds who reacted (toggle). UI only offers ❤️ today. */
  reactions?: Record<string, string[]>;
  /** Present only on `poll` messages. */
  poll?: PollData;
  /** Optional image attached to a user message (data URL or https). */
  imageUrl?: string | null;
  /** Id of the message this one quotes, in the same conversation. */
  replyToId?: string;
}

export interface PlanSuggestionRecord {
  id: string;
  planId: string;
  userId: string;
  body: string;
  createdAt: string;
}

export interface FeedbackRecord {
  id: string;
  planId: string;
  fromUserId: string;
  toHostId: string;
  thumb: "up" | "down";
  note?: string;
  createdAt: string;
}

export interface DeclineRecord {
  id: string;
  userId: string;
  planId: string;
  createdAt: string;
}

export interface SmsCodeRecord {
  phoneNumber: string;
  code: string;
  expiresAt: string;
}

export interface LogRecord {
  id: string;
  event: string;
  payload: unknown;
  createdAt: string;
}

export type ReportReason = "harassment" | "spam" | "inappropriate" | "safety" | "other";
export type ReportStatus = "open" | "reviewed";
export type ReportSource = "report" | "block";
export type ReportContentKind = "user" | "plan" | "message" | "forum_post" | "community_post";

/** Member-submitted safety reports, shown in the admin panel. */
export interface ReportRecord {
  id: string;
  reporterId: string;
  targetUserId: string;
  planId?: string | null;
  contentKind?: ReportContentKind | null;
  contentId?: string | null;
  source?: ReportSource;
  reason: ReportReason;
  details?: string;
  status: ReportStatus;
  createdAt: string;
  reviewedAt?: string | null;
}

export const HELP_TICKET_SECTIONS = ["general", "plans", "communities", "messages", "profile", "feed"] as const;
export type HelpTicketSection = (typeof HELP_TICKET_SECTIONS)[number];
export type HelpTicketStatus = "open" | "replied" | "resolved";

export const HELP_TICKET_SECTION_LABELS: Record<HelpTicketSection, string> = {
  general: "General",
  plans: "Plans",
  communities: "Communities",
  messages: "Messages",
  profile: "Profile",
  feed: "Feed",
};

/** How long a resolved help ticket stays on the member's help page. */
export const HELP_TICKET_RESOLVED_VISIBLE_MS = 24 * 60 * 60 * 1000;

export function isHelpTicketSection(value: string): value is HelpTicketSection {
  return (HELP_TICKET_SECTIONS as readonly string[]).includes(value);
}

export function helpTicketVisibleToUser(ticket: HelpTicketRecord, now = Date.now()): boolean {
  if (ticket.status !== "resolved") return true;
  if (!ticket.resolvedAt) return false;
  const resolved = Date.parse(ticket.resolvedAt);
  if (Number.isNaN(resolved)) return false;
  return now - resolved < HELP_TICKET_RESOLVED_VISIBLE_MS;
}

/** A member's "contact us" note from Help, plus the admin reply. */
export interface HelpTicketRecord {
  id: string;
  userId: string;
  section: HelpTicketSection;
  body: string;
  status: HelpTicketStatus;
  reply: string | null;
  repliedAt: string | null;
  resolvedAt: string | null;
  createdAt: string;
}

/**
 * Foundation for both Your Network (V1) and Communities (V2). Each row is a
 * directed relationship from `userId` to `targetId`. `kind` distinguishes
 * one-way friend adds (V1) from community memberships (V2 — `targetId` is a
 * community id rather than a user id). `source` records the moment that
 * created the edge (post-plan modal, manual add from a profile, etc.) so we
 * can later weight "people you've actually shared time with" higher than
 * one-tap adds when surfacing suggestions.
 *
 * For V1 the embedded `UserRecord.networkIds` array is still the source of
 * truth at read time. Writes dual-mirror to this table so the graph is queryable
 * before the V2 communities work needs it.
 */
export type CommunityRole = "member" | "admin" | "owner";

export interface RelationshipRecord {
  id: string;
  userId: string;
  targetId: string;
  kind: "network" | "community";
  source: "post_plan_modal" | "profile_friend_add" | "seed" | "other";
  /**
   * Membership role within a community. Only meaningful when `kind = "community"`.
   * Absent or null for network edges. Legacy community rows are treated as
   * "member" at read time.
   */
  role?: CommunityRole | null;
  /** Set when the edge was created from the after-plan prompt. */
  planId?: string | null;
  createdAt: string;
}

/**
 * Explicit drop-out event log. Parallel to `DeclineRecord` (which is the rec-
 * algo's "feed dismissal" signal). A row lands here whenever a user with an
 * active participation explicitly drops their RSVP — DELETE /participation,
 * host transfer (outgoing host), etc. `fromState` records whether they were
 * committed ("going") or only interested at the moment of drop, so analytics
 * can distinguish a real ghost from a tentative un-tap.
 */
export interface DropoutRecord {
  id: string;
  userId: string;
  planId: string;
  fromState: ParticipationState;
  createdAt: string;
}

/**
 * Launch-mechanic invite codes. Every user gets `INVITE_CODES_PER_USER` codes
 * at signup. Codes are 6-char alphanumeric, case-insensitive. Each can be
 * redeemed once; we record who redeemed it so the inviter can see who joined
 * through them. Codes don't gate signup today — `redeemedByUserId` is purely
 * informational — but the schema is ready to flip on for a closed-beta launch.
 */
export interface InviteCodeRecord {
  id: string;
  code: string;
  ownerUserId: string;
  redeemedByUserId: string | null;
  redeemedAt: string | null;
  createdAt: string;
}

/**
 * A community — a named group with a bulletin, events board, member list, and
 * optional group chat. Owned by the organizer's normal user account. Goes live
 * once live (`creationStatus = approved`). V1 fields
 * only; V2 additions (monetization_*, verified) are additive later.
 */
export interface CommunityRecord {
  id: string;
  name: string;
  description: string;
  /** Instagram / TikTok / Linktree handles, without @ or a URL. */
  socialLinks?: {
    instagram?: string;
    tiktok?: string;
    linktree?: string;
  } | null;
  coverImage?: string | null;
  category: CommunityCategory;
  /** Up to 3 tags; `category` is the primary (first). Older rows may omit this. */
  categories?: CommunityCategory[];
  organizerId: string;
  /** Denormalized count of active members (organizer included). */
  memberCount: number;
  creationStatus: CommunityCreationStatus;
  isFounding: boolean;
  /** Set when an admin hides a founding community. Off the app, data kept so it can be shown again. */
  hiddenAt?: string | null;
  bulletinPermission: CommunityPostingPermission;
  planPostingPermission: CommunityPostingPermission;
  chatEnabled: boolean;
  /** When false, the bulletin tab/posts are hidden — organizer toggle. */
  bulletinEnabled: boolean;
  /** When true, member posts wait for organizer approval before going live. */
  bulletinRequiresApproval: boolean;
  /** Who can see inside (bulletin/events/members). Discovery info stays public either way. */
  visibility: CommunityAccessLevel;
  screeningQuestion?: string | null;
  /** Answers people gave to the screening question, kept after approve or decline. */
  screeningLog?: { userId: string; answer: string; at: string }[];
  /** City, neighborhood, or venue chosen at creation. */
  city?: string | null;
  /** Public link /c/<slug>. Set once so a rename doesn't break a QR code. */
  slug?: string | null;
  /** Signup code that drops someone into this community. GATHER for Gather. */
  accessCode?: string | null;
  /** Optional admin note captured on rejection, shown to the creator. */
  rejectionNote?: string | null;
  submittedAt: string;
  reviewedAt?: string | null;
  reviewedBy?: string | null;
  createdAt: string;
}

/**
 * Community membership. Richer than a RelationshipRecord — carries approval
 * `status` and the free-text `screeningAnswer` captured at request time.
 * Unique on (communityId, userId).
 */
export interface CommunityMemberRecord {
  id: string;
  communityId: string;
  userId: string;
  role: CommunityMemberRole;
  status: CommunityMemberStatus;
  screeningAnswer?: string | null;
  joinedAt: string;
}

/** Bulletin-board post. Plans live on the plan model; chat lives on chat infra. */
export interface CommunityPostRecord {
  id: string;
  communityId: string;
  authorId: string;
  content: string;
  image?: string | null;
  pinned: boolean;
  /**
   * Approval gate when the community has bulletinRequiresApproval on.
   * Missing/undefined on legacy rows is treated as approved.
   */
  approvalStatus?: "pending" | "approved" | "rejected";
  /** Parent bulletin post when this row is a reply. */
  parentId?: string | null;
  createdAt: string;
  /** Soft delete — non-null means hidden. */
  deletedAt?: string | null;
}

/** A member's like on a bulletin post. Unique on (postId, userId). */
export interface CommunityPostLikeRecord {
  postId: string;
  userId: string;
  createdAt: string;
}

export interface NotificationRecord {
  id: string;
  userId: string;
  kind:
    | "someoneJoinedYourPlan"
    | "planTomorrow"
    | "planInTwoHours"
    | "newGroupChatMessage"
    | "postPlanNetworkNudge"
    | "planCancellation"
    | "weeklyFridayDigest"
    | "lookingForRecovery"
    | "planTimeProposed"
    | "planTimeChanged"
    | "planInvite"
    | "planUpForGrabs"
    | "networkRequest"
    | "networkAccepted"
    | "communityJoinRequest"
    | "communityPostPending"
    | "communityRequestApproved"
    | "communityRequestDeclined"
    | "communityPlanPosted"
    | "communityBulletinPosted"
    | "planDayOf"
    | "interestedNudge"
    | "didThisHappen"
    | "planSpotReopen"
    | "planFullInterested"
    | "welcome"
    | "communityReview"
    | "helpReply"
    | "appUpdate"
    | "planStillOn"
    | "planHandoff"
    | "interestMatch";
  body: string;
  planId?: string;
  /** Weekly digest — each listed plan, in body order. */
  planIds?: string[];
  conversationId?: string;
  /** For person-centric notifications (network request/accept) — links to a profile. */
  profileUserId?: string;
  /** For community notifications — links to the community page. */
  communityId?: string;
  /** Idempotency key — same key blocked on re-emit. */
  dedupKey: string;
  createdAt: string;
  readAt: string | null;
  /** Set when the person taps the notification. Separate from readAt. */
  openedAt?: string | null;
  /** Join alerts collapse into one row. Names stay in join order. */
  groupNames?: string[];
}

/**
 * Admin-curated cover image used on event cards. `url` is either an external
 * image URL or a self-contained data URL (admin-uploaded file). Admins manage
 * the library from the dashboard so the stand-in art can change without a code
 * deploy. `sortOrder` controls display/pick order (lower first).
 */
export interface CardImageRecord {
  id: string;
  url: string;
  label?: string;
  /** Picker / admin grouping (e.g. "Coffee", "Night Out"). */
  category?: string;
  sortOrder: number;
  createdAt: string;
}

/**
 * Interest Forums (V1) — citywide, topic-based discussion boards, one per
 * InterestTag. Structurally separate from plan group chats: forum-style
 * (posts + flat replies), not real-time chat.
 */
export interface InterestForumRecord {
  id: string;
  interestTag: InterestTag;
  createdAt: string;
}

/**
 * Membership is intentionally decoupled from the user's profile `interests`
 * array — leaving a forum does NOT remove the interest from the profile, and
 * saving interests only ever adds forum memberships (never auto-leaves).
 * `leftAt` is set (not deleted) so re-joining is a clean toggle.
 */
export interface ForumMembershipRecord {
  userId: string;
  interestTag: InterestTag;
  joinedAt: string;
  leftAt: string | null;
}

export interface ForumPostRecord {
  id: string;
  interestTag: InterestTag;
  authorId: string;
  content: string;
  imageUrl?: string | null;
  isSponsored: boolean;
  sponsorName?: string | null;
  /** Non-sponsored posts are auto-approved; sponsored posts wait for admin review. */
  approvalStatus: ForumPostApprovalStatus;
  createdAt: string;
  /** Denormalized counts, kept in sync by createReply/toggleLike. */
  replyCount: number;
  likeCount: number;
}

export interface ForumReplyRecord {
  id: string;
  postId: string;
  authorId: string;
  content: string;
  imageUrl?: string | null;
  createdAt: string;
}

export interface ForumPostLikeRecord {
  postId: string;
  userId: string;
  createdAt: string;
}

/**
 * A registered push-notification device token. Keyed unique on `token` — a
 * given installation belongs to whichever account most recently registered
 * it (re-registering under a new account reassigns `userId`, it doesn't
 * duplicate the row). `platform` gates the provider: APNs for "ios", FCM for
 * "android".
 */
export interface DeviceRecord {
  id: string;
  userId: string;
  token: string;
  platform: "ios" | "android" | "web";
  /** Which Apple gateway last accepted this token. Unset until the first successful send. */
  apnsEnv?: "sandbox" | "production";
  updatedAt: string;
}

interface Snapshot {
  users: UserRecord[];
  neighborhoods: NeighborhoodRecord[];
  plans: PlanRecord[];
  participations: ParticipationRecord[];
  conversations: ConversationRecord[];
  messages: MessageRecord[];
  feedback: FeedbackRecord[];
  declines: DeclineRecord[];
  dropouts: DropoutRecord[];
  smsCodes: SmsCodeRecord[];
  logs: LogRecord[];
  reports: ReportRecord[];
  helpTickets: HelpTicketRecord[];
  planSuggestions: PlanSuggestionRecord[];
  notifications: NotificationRecord[];
  relationships: RelationshipRecord[];
  inviteCodes: InviteCodeRecord[];
  cardImages: CardImageRecord[];
  communities: CommunityRecord[];
  communityMembers: CommunityMemberRecord[];
  communityPosts: CommunityPostRecord[];
  communityPostLikes: CommunityPostLikeRecord[];
  interestForums: InterestForumRecord[];
  forumMemberships: ForumMembershipRecord[];
  forumPosts: ForumPostRecord[];
  forumReplies: ForumReplyRecord[];
  forumPostLikes: ForumPostLikeRecord[];
  devices: DeviceRecord[];
}

const DATA_PATH = resolve(process.cwd(), "data.json");

function emptySnapshot(): Snapshot {
  return {
    users: [],
    neighborhoods: [],
    plans: [],
    participations: [],
    conversations: [],
    messages: [],
    feedback: [],
    declines: [],
    dropouts: [],
    smsCodes: [],
    logs: [],
    reports: [],
    helpTickets: [],
    planSuggestions: [],
    notifications: [],
    relationships: [],
    inviteCodes: [],
    cardImages: [],
    communities: [],
    communityMembers: [],
    communityPosts: [],
    communityPostLikes: [],
    interestForums: [],
    forumMemberships: [],
    forumPosts: [],
    forumReplies: [],
    forumPostLikes: [],
    devices: [],
  };
}

// Crockford-style base32 alphabet — drops 0/O/I/L/U to keep codes legible when
// shared via text or read aloud at a launch event. 32^6 ≈ 1.07B values.
const INVITE_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTVWXYZ23456789";
const INVITE_CODE_LENGTH = 6;
export const INVITE_CODES_PER_USER = 5;

// Launch forums only for the highest-density interests (2.6) — everything
// else stays a feed filter until it earns a dedicated forum. "Join more
// forums" in Settings still surfaces the full ALL_INTERESTS set; picking one
// outside this subset just filters the feed, it doesn't spin up a forum.
export const FORUM_INTERESTS: InterestTag[] = [
  "coffee",
  "food",
  "drinks",
  "events",
  "night_out",
  "music",
  "books",
  "walks",
  "workouts",
  "new_to_philly",
];

function generateInviteCode(): string {
  let s = "";
  for (let i = 0; i < INVITE_CODE_LENGTH; i++) {
    s += INVITE_CODE_ALPHABET[Math.floor(Math.random() * INVITE_CODE_ALPHABET.length)];
  }
  return s;
}

/** Normalize user input — uppercase, strip whitespace + dashes. */
export function normalizeInviteCode(raw: string): string {
  return raw.toUpperCase().replace(/[\s-]/g, "");
}

/** Public /c/<slug> token. Stored on the community so renames don't break a printed QR. */
export function slugifyCommunityName(name: string): string {
  const base = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return base || "community";
}

function uniqueCommunitySlug(name: string): string {
  const base = slugifyCommunityName(name);
  const taken = new Set(
    snapshot.communities.map((c) => (c.slug ?? "").trim().toLowerCase()).filter(Boolean),
  );
  if (!taken.has(base)) return base;
  for (let n = 2; n < 100; n++) {
    const next = `${base}-${n}`;
    if (!taken.has(next)) return next;
  }
  return `${base}-${Date.now().toString(36)}`;
}

function load(): Snapshot {
  if (!existsSync(DATA_PATH)) return emptySnapshot();
  try {
    const raw = readFileSync(DATA_PATH, "utf8");
    const parsed = JSON.parse(raw) as Partial<Snapshot>;
    return {
      ...emptySnapshot(),
      ...parsed,
      planSuggestions: parsed.planSuggestions ?? [],
      notifications: parsed.notifications ?? [],
      relationships: parsed.relationships ?? [],
      inviteCodes: parsed.inviteCodes ?? [],
      dropouts: parsed.dropouts ?? [],
      cardImages: parsed.cardImages ?? [],
      communities: parsed.communities ?? [],
      communityMembers: parsed.communityMembers ?? [],
      communityPosts: parsed.communityPosts ?? [],
      communityPostLikes: parsed.communityPostLikes ?? [],
      interestForums: parsed.interestForums ?? [],
      forumMemberships: parsed.forumMemberships ?? [],
      forumPosts: parsed.forumPosts ?? [],
      forumReplies: parsed.forumReplies ?? [],
      forumPostLikes: parsed.forumPostLikes ?? [],
      devices: parsed.devices ?? [],
      reports: parsed.reports ?? [],
      helpTickets: parsed.helpTickets ?? [],
    };
  } catch {
    return emptySnapshot();
  }
}

let snapshot: Snapshot = load();
let logHook: ((entry: { event: string; payload: unknown; createdAt: string }) => void) | null = null;

// O(1) indexes — rebuilt on load and maintained on every write.
let userIndex = new Map<string, UserRecord>();
let messagesByConvIndex = new Map<string, MessageRecord[]>();
let messageIndex = new Map<string, MessageRecord>();

function rebuildIndexes(): void {
  userIndex = new Map(snapshot.users.map((u) => [u.id, u]));
  messagesByConvIndex = new Map();
  messageIndex = new Map();
  for (const m of snapshot.messages) {
    messageIndex.set(m.id, m);
    const bucket = messagesByConvIndex.get(m.conversationId);
    if (bucket) bucket.push(m);
    else messagesByConvIndex.set(m.conversationId, [m]);
  }
  for (const bucket of messagesByConvIndex.values()) {
    bucket.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
}

rebuildIndexes();

let persistDirty = false;
let persistTimer: ReturnType<typeof setTimeout> | null = null;
let persistWriting = false;

function writeSnapshotToDisk(): void {
  mkdirSync(dirname(DATA_PATH), { recursive: true });
  persistWriting = true;
  const payload = JSON.stringify(snapshot);
  writeFile(DATA_PATH, payload, (err) => {
    persistWriting = false;
    if (err) {
      persistDirty = true;
      console.error("[store] persist failed", err.message);
    }
    if (persistDirty) persist();
  });
}

/**
 * Disk backup of the in-memory snapshot. Pretty-printing the whole store
 * (chat images as data URLs) on every message blocked the Node process for
 * tens of seconds in large group chats — the HTTP send sat there until the
 * write finished, so the bubble never appeared until a refresh.
 *
 * Production already mirrors each row to Mongo; delay that backup. Local
 * data.json-only mode still writes, just coalesced onto the next tick.
 */
function persist(): void {
  persistDirty = true;
  if (persistTimer != null || persistWriting) return;
  persistTimer = setTimeout(
    () => {
      persistTimer = null;
      if (!persistDirty || persistWriting) return;
      persistDirty = false;
      try {
        writeSnapshotToDisk();
      } catch (err) {
        persistDirty = true;
        persistWriting = false;
        console.error("[store] persist failed", err instanceof Error ? err.message : err);
      }
    },
    isMongoConnected() ? 4000 : 200,
  );
}

export const store = {
  /**
   * Replace the snapshot WITHOUT persisting or mirroring. Used exclusively by
   * `hydrateSnapshotFromMongo` — Mongo already holds this state, so writing
   * data.json or re-mirroring would be wasted IO / writeback noise.
   */
  resetLocalOnly(next: Snapshot): void {
    snapshot = next;
    rebuildIndexes();
  },

  /** Attach photo bytes after slim hydrate. Memory only — Mongo already has them. */
  attachHydratedUserImages(
    rows: Array<{ id: string; avatarPhotoDataUrl?: string; profilePhotos?: string[] }>,
  ): void {
    for (const row of rows) {
      const user = userIndex.get(row.id);
      if (!user) continue;
      if (typeof row.avatarPhotoDataUrl === "string") user.avatarPhotoDataUrl = row.avatarPhotoDataUrl;
      if (Array.isArray(row.profilePhotos)) user.profilePhotos = row.profilePhotos;
    }
  },

  attachHydratedPlanImages(
    rows: Array<{ id: string; flyerDataUrl?: string; flyerAttachmentDataUrl?: string }>,
  ): void {
    for (const row of rows) {
      const plan = snapshot.plans.find((p) => p.id === row.id);
      if (!plan) continue;
      if (typeof row.flyerDataUrl === "string") plan.flyerDataUrl = row.flyerDataUrl;
      if (typeof row.flyerAttachmentDataUrl === "string") {
        plan.flyerAttachmentDataUrl = row.flyerAttachmentDataUrl;
      }
    }
  },

  attachHydratedCommunityCovers(rows: Array<{ id: string; coverImage?: string | null }>): void {
    for (const row of rows) {
      const community = snapshot.communities.find((c) => c.id === row.id);
      if (!community) continue;
      if (typeof row.coverImage === "string") community.coverImage = row.coverImage;
    }
  },

  attachHydratedCommunityPostImages(rows: Array<{ id: string; image?: string | null }>): void {
    for (const row of rows) {
      const post = snapshot.communityPosts.find((p) => p.id === row.id);
      if (!post) continue;
      if (typeof row.image === "string") post.image = row.image;
    }
  },

  listCommunityPostsForHydrate(): CommunityPostRecord[] {
    return [...snapshot.communityPosts];
  },

  /**
   * Idempotent neighborhood bootstrap. Called from the seed when the static
   * neighborhood list isn't yet present. Replaces only the neighborhoods
   * collection — never touches users/plans/etc., so seeding on a partially
   * populated Mongo doesn't wipe real data.
   */
  seedNeighborhoods(list: NeighborhoodRecord[]): void {
    snapshot.neighborhoods = list;
    persist();
    mongoMirror.replaceAllNeighborhoods(list);
  },

  isEmpty(): boolean {
    return snapshot.users.length === 0 && snapshot.plans.length === 0;
  },

  // Users
  listUsers(): UserRecord[] {
    return [...snapshot.users];
  },
  findUserById(id: string): UserRecord | undefined {
    return userIndex.get(id);
  },
  findUserByPhone(phoneNumber: string): UserRecord | undefined {
    return snapshot.users.find((u) => u.phoneNumber === phoneNumber);
  },
  createUser(
    phoneNumber: string,
    opts?: { accountSource?: "verify" | "seed" },
  ): UserRecord {
    const user: UserRecord = {
      id: randomUUID(),
      phoneNumber,
      accountSource: opts?.accountSource ?? "verify",
      firstName: "",
      neighborhoodId: null,
      neighborhoodIds: [] as string[],
      interests: [],
      avatarSeed: randomUUID(),
      avatarStyle: "avataaars",
      avatarPhotoDataUrl: undefined,
      onboardingComplete: false,
      createdAt: new Date().toISOString(),
      networkIds: [],
      dismissedNetworkPromptPlanIds: [],
    };
    snapshot.users.push(user);
    userIndex.set(user.id, user);
    persist();
    mongoMirror.upsertUser(user);
    return user;
  },
  updateUser(id: string, patch: Partial<Omit<UserRecord, "id" | "createdAt">>): UserRecord | undefined {
    const user = snapshot.users.find((u) => u.id === id);
    if (!user) return undefined;
    Object.assign(user, patch);
    persist();
    mongoMirror.upsertUser(user);
    return user;
  },

  /**
   * Hard-delete a user and clean up everything that references them. Hosted
   * plans are cancelled (not deleted) so other participants' history doesn't
   * vanish. Messages and feedback authored by the user are intentionally
   * preserved — the chat UI tolerates missing senders.
   */
  deleteUserCascade(userId: string): boolean {
    const user = snapshot.users.find((u) => u.id === userId);
    if (!user) return false;
    const nowIso = new Date().toISOString();

    // Cancel active plans the user was hosting.
    for (const plan of snapshot.plans) {
      if (plan.creatorId === userId && !plan.cancelledAt) {
        plan.cancelledAt = nowIso;
        mongoMirror.upsertPlan(plan);
      }
    }

    // Drop the user from any conversation participantIds.
    for (const conv of snapshot.conversations) {
      if (conv.participantIds.includes(userId)) {
        conv.participantIds = conv.participantIds.filter((id) => id !== userId);
        mongoMirror.upsertConversation(conv);
      }
    }

    // Drop the user from other users' networkIds.
    for (const u of snapshot.users) {
      if (u.id === userId) continue;
      if (u.networkIds?.includes(userId)) {
        u.networkIds = u.networkIds.filter((id) => id !== userId);
        mongoMirror.upsertUser(u);
      }
    }

    // Remove participations, notifications, invite codes, relationships, dropouts.
    snapshot.participations = snapshot.participations.filter((p) => p.userId !== userId);
    snapshot.notifications = snapshot.notifications.filter((n) => n.userId !== userId);
    snapshot.inviteCodes = snapshot.inviteCodes.filter((c) => c.ownerUserId !== userId);
    snapshot.relationships = snapshot.relationships.filter(
      (r) => r.userId !== userId && r.targetId !== userId,
    );
    snapshot.dropouts = snapshot.dropouts.filter((d) => d.userId !== userId);
    snapshot.devices = snapshot.devices.filter((d) => d.userId !== userId);
    mongoMirror.deleteParticipationsByUser(userId);
    mongoMirror.deleteNotificationsByUser(userId);
    mongoMirror.deleteInviteCodesByOwner(userId);
    mongoMirror.deleteRelationshipsTouching(userId);
    mongoMirror.deleteDropoutsByUser(userId);
    mongoMirror.deleteDevicesByUser(userId);

    // Drop the user's community memberships and recount those communities.
    // Communities they organized are left in place (transfer/delete are
    // organizer actions on the community itself); bulletin posts are
    // preserved — the UI tolerates a missing author.
    const affectedCommunityIds = new Set(
      snapshot.communityMembers.filter((m) => m.userId === userId).map((m) => m.communityId),
    );
    snapshot.communityMembers = snapshot.communityMembers.filter((m) => m.userId !== userId);
    mongoMirror.deleteCommunityMembersByUser(userId);
    for (const cid of affectedCommunityIds) this.recountCommunityMembers(cid);

    // Finally the user record itself.
    snapshot.users = snapshot.users.filter((u) => u.id !== userId);
    userIndex.delete(userId);
    mongoMirror.deleteUser(userId);

    persist();
    return true;
  },

  // ---- Blocking ----
  /**
   * Block `targetId` on behalf of `userId`. Best-effort cleanup: drops any
   * existing network connection both ways, and removes the blocked user from
   * any group chat `userId` hosts (their own plans' conversations) so the
   * block takes effect in chats immediately without touching chats hosted by
   * someone else.
   */
  blockUser(userId: string, targetId: string): UserRecord | undefined {
    const user = snapshot.users.find((u) => u.id === userId);
    if (!user) return undefined;
    const set = new Set(user.blockedUserIds ?? []);
    set.add(targetId);
    user.blockedUserIds = [...set];

    // Drop any existing mutual network connection.
    if (user.networkIds?.includes(targetId)) {
      user.networkIds = user.networkIds.filter((id) => id !== targetId);
    }
    const target = snapshot.users.find((u) => u.id === targetId);
    if (target?.networkIds?.includes(userId)) {
      target.networkIds = target.networkIds.filter((id) => id !== userId);
      mongoMirror.upsertUser(target);
    }
    this.deleteRelationship(userId, targetId, "network");
    this.deleteRelationship(targetId, userId, "network");

    // Drop pending network requests both ways so neither can accept later.
    if (user.incomingNetworkRequests?.includes(targetId)) {
      user.incomingNetworkRequests = user.incomingNetworkRequests.filter((id) => id !== targetId);
    }
    if (target?.incomingNetworkRequests?.includes(userId)) {
      target.incomingNetworkRequests = target.incomingNetworkRequests.filter((id) => id !== userId);
      mongoMirror.upsertUser(target);
    }

    // Remove each other from chats the other person hosts so neither can keep
    // a private thread going under a plan the other created.
    for (const plan of snapshot.plans) {
      if (plan.creatorId !== userId && plan.creatorId !== targetId) continue;
      const conv = snapshot.conversations.find((c) => c.planId === plan.id && c.type === "group");
      const dropId = plan.creatorId === userId ? targetId : userId;
      if (conv && conv.participantIds.includes(dropId)) {
        conv.participantIds = conv.participantIds.filter((id) => id !== dropId);
        mongoMirror.upsertConversation(conv);
      }
    }

    for (const conv of snapshot.conversations) {
      if (conv.type !== "dm") continue;
      if (!conv.participantIds.includes(userId) || !conv.participantIds.includes(targetId)) continue;
      conv.participantIds = conv.participantIds.filter((id) => id !== userId && id !== targetId);
      mongoMirror.upsertConversation(conv);
    }

    persist();
    mongoMirror.upsertUser(user);
    return user;
  },
  unblockUser(userId: string, targetId: string): UserRecord | undefined {
    const user = snapshot.users.find((u) => u.id === userId);
    if (!user) return undefined;
    if (!user.blockedUserIds?.includes(targetId)) return user;
    user.blockedUserIds = user.blockedUserIds.filter((id) => id !== targetId);
    persist();
    mongoMirror.upsertUser(user);
    return user;
  },
  listBlockedUserIds(userId: string): string[] {
    return snapshot.users.find((u) => u.id === userId)?.blockedUserIds ?? [];
  },
  isUserEjected(userId: string): boolean {
    return Boolean(snapshot.users.find((u) => u.id === userId)?.ejectedAt);
  },
  /** Cancel the member's plans, take down their posts, and lock the account. */
  ejectUser(userId: string): UserRecord | undefined {
    const user = snapshot.users.find((u) => u.id === userId);
    if (!user) return undefined;
    const now = new Date().toISOString();
    user.ejectedAt = now;
    for (const plan of snapshot.plans) {
      if (plan.creatorId === userId && !plan.cancelledAt) {
        plan.cancelledAt = now;
        mongoMirror.upsertPlan(plan);
      }
    }
    for (const post of snapshot.forumPosts) {
      if (post.authorId === userId && post.approvalStatus !== "rejected") {
        post.approvalStatus = "rejected";
        mongoMirror.upsertForumPost(post);
      }
    }
    for (const post of snapshot.communityPosts) {
      if (post.authorId === userId && !post.deletedAt) {
        post.approvalStatus = "rejected";
        post.deletedAt = now;
        mongoMirror.upsertCommunityPost(post);
      }
    }
    persist();
    mongoMirror.upsertUser(user);
    return user;
  },
  viewerReportedPlan(viewerId: string, planId: string): boolean {
    return snapshot.reports.some(
      (r) => r.reporterId === viewerId && r.planId === planId,
    );
  },
  viewerReportedContent(
    viewerId: string,
    contentKind: ReportContentKind,
    contentId: string,
  ): boolean {
    return snapshot.reports.some(
      (r) =>
        r.reporterId === viewerId &&
        r.contentKind === contentKind &&
        r.contentId === contentId,
    );
  },
  /** True when either user has blocked the other — used to gate visibility both ways. */
  isBlockedEitherWay(aId: string, bId: string): boolean {
    const a = snapshot.users.find((u) => u.id === aId);
    const b = snapshot.users.find((u) => u.id === bId);
    if (a?.blockedUserIds?.includes(bId)) return true;
    if (b?.blockedUserIds?.includes(aId)) return true;
    return false;
  },

  // ---- Muted conversations ----
  setConversationMuted(userId: string, conversationId: string, muted: boolean): UserRecord | undefined {
    const user = snapshot.users.find((u) => u.id === userId);
    if (!user) return undefined;
    const set = new Set(user.mutedConversationIds ?? []);
    if (muted) set.add(conversationId);
    else set.delete(conversationId);
    user.mutedConversationIds = [...set];
    persist();
    mongoMirror.upsertUser(user);
    return user;
  },
  isConversationMuted(userId: string, conversationId: string): boolean {
    return (snapshot.users.find((u) => u.id === userId)?.mutedConversationIds ?? []).includes(conversationId);
  },

  // ---- Pinned inbox conversations (most recently pinned first) ----
  setConversationPinned(userId: string, conversationId: string, pinned: boolean): UserRecord | undefined {
    const user = snapshot.users.find((u) => u.id === userId);
    if (!user) return undefined;
    const list = (user.pinnedConversationIds ?? []).filter((id) => id !== conversationId);
    if (pinned) list.unshift(conversationId);
    user.pinnedConversationIds = list;
    persist();
    mongoMirror.upsertUser(user);
    return user;
  },
  isConversationPinned(userId: string, conversationId: string): boolean {
    return (snapshot.users.find((u) => u.id === userId)?.pinnedConversationIds ?? []).includes(conversationId);
  },
  pinnedConversationIds(userId: string): string[] {
    return [...(snapshot.users.find((u) => u.id === userId)?.pinnedConversationIds ?? [])];
  },

  // ---- Left / hidden-from-inbox conversations ----
  setConversationLeft(userId: string, conversationId: string, left: boolean): UserRecord | undefined {
    const user = snapshot.users.find((u) => u.id === userId);
    if (!user) return undefined;
    const set = new Set(user.leftConversationIds ?? []);
    if (left) set.add(conversationId);
    else set.delete(conversationId);
    user.leftConversationIds = [...set];
    persist();
    mongoMirror.upsertUser(user);
    return user;
  },
  hasLeftConversation(userId: string, conversationId: string): boolean {
    return (snapshot.users.find((u) => u.id === userId)?.leftConversationIds ?? []).includes(
      conversationId,
    );
  },
  /** Filter out users who explicitly left this conversation (unless force-included). */
  filterNotLeft(conversationId: string, userIds: string[], forceInclude: string[] = []): string[] {
    const force = new Set(forceInclude);
    return userIds.filter(
      (id) => force.has(id) || !this.hasLeftConversation(id, conversationId),
    );
  },

  // Neighborhoods
  listNeighborhoods(): NeighborhoodRecord[] {
    return [...snapshot.neighborhoods];
  },
  findNeighborhoodById(id: string): NeighborhoodRecord | undefined {
    return snapshot.neighborhoods.find((n) => n.id === id);
  },
  /**
   * Resolve a neighborhood reference to the canonical UUID `id`.
   * Accepts the UUID itself, or a leftover Mongo `_id` string from older
   * writes that stored ObjectId instead of our pinned neighborhood UUID.
   */
  resolveNeighborhoodId(raw: string | null | undefined): string | undefined {
    if (raw == null) return undefined;
    const trimmed = String(raw).trim();
    if (!trimmed) return undefined;
    if (this.findNeighborhoodById(trimmed)) return trimmed;
    for (const n of snapshot.neighborhoods) {
      const oid = (n as { _id?: { toString(): string } | string })._id;
      if (oid != null && String(oid) === trimmed) return n.id;
    }
    return undefined;
  },
  /** Upsert one neighborhood by UUID id (does not wipe the collection). */
  ensureNeighborhood(record: NeighborhoodRecord): void {
    const clean: NeighborhoodRecord = {
      id: record.id,
      name: record.name,
      metro: record.metro,
      adjacent: [...record.adjacent],
      lat: record.lat,
      lng: record.lng,
    };
    const idx = snapshot.neighborhoods.findIndex((n) => n.id === clean.id);
    if (idx >= 0) {
      // Object.assign keeps any hydrated Mongo `_id` so legacy ObjectId
      // neighborhood refs on users can still be remapped at runtime.
      Object.assign(snapshot.neighborhoods[idx]!, clean);
    } else {
      snapshot.neighborhoods.push({ ...clean });
    }
    persist();
    mongoMirror.upsertNeighborhood(clean);
  },
  /** Nearest hood with coords — used when a plan has a venue but no explicit neighborhood. */
  nearestNeighborhoodId(lat: number, lng: number): string | undefined {
    // ~1° of lat/lng ≈ 60-70 miles. Threshold of 1.0 covers the Philly metro
    // area (NJ suburbs, Wilmington, Allentown) while excluding NYC, Long Island,
    // and other cities. Without this cap every user gets a Philly neighborhood
    // regardless of where on Earth they are.
    const MAX_DIST_SQ = 1.0;
    let bestId: string | undefined;
    let bestD = Infinity;
    for (const n of snapshot.neighborhoods) {
      if (typeof n.lat !== "number" || typeof n.lng !== "number") continue;
      const dLat = n.lat - lat;
      const dLng = n.lng - lng;
      const d = dLat * dLat + dLng * dLng;
      if (d < bestD) {
        bestD = d;
        bestId = n.id;
      }
    }
    return bestD <= MAX_DIST_SQ ? bestId : undefined;
  },
  // returns the user's neighborhood + adjacent neighborhood ids
  neighborhoodScope(neighborhoodId: string): string[] {
    const resolved = this.resolveNeighborhoodId(neighborhoodId) ?? neighborhoodId;
    const root = this.findNeighborhoodById(resolved);
    if (!root) return [];
    return [root.id, ...root.adjacent];
  },

  // Plans
  listPlans(): PlanRecord[] {
    return [...snapshot.plans].sort((a, b) => a.date.localeCompare(b.date));
  },
  listPlansByNeighborhoods(neighborhoodIds: string[]): PlanRecord[] {
    const set = new Set(neighborhoodIds);
    return this.listPlans().filter((p) => set.has(p.neighborhoodId));
  },
  listPlansByCreator(creatorId: string): PlanRecord[] {
    return this.listPlans().filter((p) => p.creatorId === creatorId);
  },
  findPlanById(id: string): PlanRecord | undefined {
    return snapshot.plans.find((p) => p.id === id);
  },
  /**
   * Plans-by-venue lookup keyed off the Google Places ID. Backs the
   * (post-launch) Spots grid + "people who went to X" venue history. Cheap
   * O(n) scan today — fine while the dataset is small, and the only callers
   * are admin/explore screens. Move to an index if it gets hot.
   */
  listPlansByPlaceId(placeId: string): PlanRecord[] {
    if (!placeId) return [];
    return snapshot.plans.filter((p) => p.location?.placeId === placeId);
  },
  /**
   * Aggregate plan counts per venue — feeds the Explore Spots grid when it
   * ships. Includes the latest venue snapshot (name/address/coords) so the
   * caller doesn't need to re-resolve from Google.
   */
  listVenueStats(): Array<{
    placeId: string;
    name: string;
    address: string;
    lat?: number;
    lng?: number;
    planCount: number;
    lastPlanAt: string;
  }> {
    const byPlace = new Map<
      string,
      {
        placeId: string;
        name: string;
        address: string;
        lat?: number;
        lng?: number;
        planCount: number;
        lastPlanAt: string;
      }
    >();
    for (const p of snapshot.plans) {
      const pid = p.location?.placeId;
      if (!pid) continue;
      const prev = byPlace.get(pid);
      if (prev) {
        prev.planCount += 1;
        if (p.createdAt > prev.lastPlanAt) {
          prev.lastPlanAt = p.createdAt;
          // Latest snapshot wins for the display fields so renames roll forward.
          prev.name = p.location.name;
          prev.address = p.location.address;
          prev.lat = p.location.lat;
          prev.lng = p.location.lng;
        }
      } else {
        byPlace.set(pid, {
          placeId: pid,
          name: p.location.name,
          address: p.location.address,
          lat: p.location.lat,
          lng: p.location.lng,
          planCount: 1,
          lastPlanAt: p.createdAt,
        });
      }
    }
    return Array.from(byPlace.values()).sort((a, b) => b.planCount - a.planCount);
  },
  createPlan(input: Omit<PlanRecord, "id" | "createdAt">): PlanRecord {
    const id = randomUUID();
    const plan: PlanRecord = {
      isFlexibleLocation: false,
      planKind: "standard",
      visibility: input.visibility ?? "everyone",
      visibilityCommunityTag: null,
      communityId: null,
      capacity: null,
      joinType: "open",
      isRecurring: false,
      seriesId: null,
      lockedAt: null,
      ...input,
      id,
      createdAt: new Date().toISOString(),
    };
    // Recurring posts get their own id as the series anchor unless the caller
    // explicitly passed a seriesId (future code that spawns child instances).
    if (plan.isRecurring && !plan.seriesId) {
      plan.seriesId = id;
    }
    snapshot.plans.push(plan);
    persist();
    mongoMirror.upsertPlan(plan);
    return plan;
  },

  updatePlan(id: string, patch: Partial<Omit<PlanRecord, "id" | "createdAt">>): PlanRecord | undefined {
    const plan = snapshot.plans.find((p) => p.id === id);
    if (!plan) return undefined;
    Object.assign(plan, patch);
    // Explicit undefined means "clear" — Object.assign leaves the key as
    // undefined, which JSON/Mongo would otherwise omit and leave stale.
    if ("flyerDataUrl" in patch && patch.flyerDataUrl === undefined) {
      delete plan.flyerDataUrl;
    }
    if ("flyerAttachmentDataUrl" in patch && patch.flyerAttachmentDataUrl === undefined) {
      delete plan.flyerAttachmentDataUrl;
    }
    persist();
    mongoMirror.upsertPlan(plan);
    return plan;
  },

  // Plan suggestions (“looking for” replies)
  listPlanSuggestions(planId: string): PlanSuggestionRecord[] {
    return snapshot.planSuggestions.filter((s) => s.planId === planId).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  },
  createPlanSuggestion(planId: string, userId: string, body: string): PlanSuggestionRecord {
    const row: PlanSuggestionRecord = {
      id: randomUUID(),
      planId,
      userId,
      body,
      createdAt: new Date().toISOString(),
    };
    snapshot.planSuggestions.push(row);
    persist();
    mongoMirror.upsertPlanSuggestion(row);
    return row;
  },

  // Participations
  listAllParticipations(): ParticipationRecord[] {
    return [...snapshot.participations];
  },
  listAllMessages(): MessageRecord[] {
    return [...snapshot.messages];
  },
  listAllConversations(): ConversationRecord[] {
    return [...snapshot.conversations];
  },
  listAllFeedback(): FeedbackRecord[] {
    return [...snapshot.feedback];
  },
  listAllPlanSuggestions(): PlanSuggestionRecord[] {
    return [...snapshot.planSuggestions];
  },
  listLogsRecent(limit: number): LogRecord[] {
    return [...snapshot.logs]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, Math.max(0, limit));
  },
  createReport(input: {
    reporterId: string;
    targetUserId: string;
    planId?: string | null;
    contentKind?: ReportContentKind | null;
    contentId?: string | null;
    source?: ReportSource;
    reason: ReportReason;
    details?: string;
  }): ReportRecord {
    const record: ReportRecord = {
      id: randomUUID(),
      reporterId: input.reporterId,
      targetUserId: input.targetUserId,
      planId: input.planId ?? null,
      contentKind: input.contentKind ?? null,
      contentId: input.contentId ?? null,
      source: input.source ?? "report",
      reason: input.reason,
      details: input.details,
      status: "open",
      createdAt: new Date().toISOString(),
      reviewedAt: null,
    };
    snapshot.reports.push(record);
    persist();
    mongoMirror.upsertReport(record);
    return record;
  },
  listReports(): ReportRecord[] {
    return [...snapshot.reports].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },
  findReportById(id: string): ReportRecord | undefined {
    return snapshot.reports.find((r) => r.id === id);
  },
  updateReportStatus(id: string, status: ReportStatus): ReportRecord | undefined {
    const row = this.findReportById(id);
    if (!row) return undefined;
    row.status = status;
    row.reviewedAt = status === "reviewed" ? new Date().toISOString() : null;
    persist();
    mongoMirror.upsertReport(row);
    return row;
  },
  createHelpTicket(input: { userId: string; section: HelpTicketSection; body: string }): HelpTicketRecord {
    const row: HelpTicketRecord = {
      id: randomUUID(),
      userId: input.userId,
      section: input.section,
      body: input.body,
      status: "open",
      reply: null,
      repliedAt: null,
      resolvedAt: null,
      createdAt: new Date().toISOString(),
    };
    snapshot.helpTickets.push(row);
    persist();
    mongoMirror.upsertHelpTicket(row);
    return row;
  },
  listHelpTickets(): HelpTicketRecord[] {
    return [...snapshot.helpTickets].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },
  listVisibleHelpTicketsForUser(userId: string): HelpTicketRecord[] {
    return this.listHelpTickets().filter((t) => t.userId === userId && helpTicketVisibleToUser(t));
  },
  findHelpTicketById(id: string): HelpTicketRecord | undefined {
    return snapshot.helpTickets.find((t) => t.id === id);
  },
  replyToHelpTicket(id: string, reply: string): HelpTicketRecord | undefined {
    const row = this.findHelpTicketById(id);
    if (!row || row.status === "resolved") return undefined;
    row.reply = reply;
    row.repliedAt = new Date().toISOString();
    row.status = "replied";
    persist();
    mongoMirror.upsertHelpTicket(row);
    return row;
  },
  resolveHelpTicket(id: string): HelpTicketRecord | undefined {
    const row = this.findHelpTicketById(id);
    if (!row || row.status === "resolved") return undefined;
    row.status = "resolved";
    row.resolvedAt = new Date().toISOString();
    persist();
    mongoMirror.upsertHelpTicket(row);
    return row;
  },
  listParticipationsForPlan(planId: string): ParticipationRecord[] {
    return snapshot.participations.filter((p) => p.planId === planId);
  },
  listParticipationsForUser(userId: string): ParticipationRecord[] {
    return snapshot.participations.filter((p) => p.userId === userId);
  },
  findParticipation(planId: string, userId: string): ParticipationRecord | undefined {
    return snapshot.participations.find((p) => p.planId === planId && p.userId === userId);
  },
  upsertParticipation(planId: string, userId: string, state: ParticipationState): ParticipationRecord {
    const existing = this.findParticipation(planId, userId);
    if (existing) {
      existing.state = state;
      existing.updatedAt = new Date().toISOString();
      // Backfill createdAt on legacy rows that never had one. After the
      // backfill the field is stable across future state changes.
      if (!existing.createdAt) existing.createdAt = existing.updatedAt;
      persist();
      mongoMirror.upsertParticipation(existing);
      return existing;
    }
    const now = new Date().toISOString();
    const record: ParticipationRecord = {
      id: randomUUID(),
      planId,
      userId,
      state,
      createdAt: now,
      updatedAt: now,
      attended: null,
    };
    snapshot.participations.push(record);
    persist();
    mongoMirror.upsertParticipation(record);
    return record;
  },
  /**
   * Set the post-plan attendance signal on a participation. Called from the
   * feedback POST — submitting feedback implicitly confirms you went. We never
   * write `false` from a flow (silence ≠ no-show), but callers can pass it
   * explicitly if a future "didn't go after all" path is added.
   */
  markAttended(planId: string, userId: string, attended: boolean): ParticipationRecord | undefined {
    const row = this.findParticipation(planId, userId);
    if (!row) return undefined;
    row.attended = attended;
    row.updatedAt = new Date().toISOString();
    persist();
    mongoMirror.upsertParticipation(row);
    return row;
  },
  deleteParticipation(planId: string, userId: string): void {
    snapshot.participations = snapshot.participations.filter(
      (p) => !(p.planId === planId && p.userId === userId)
    );
    persist();
    mongoMirror.deleteParticipation(planId, userId);
  },
  /**
   * Record an explicit drop-out event. Call from any endpoint that removes an
   * active RSVP (DELETE /participation, outgoing host on transfer). Cascade
   * deletes (account deletion) do NOT emit this — the user is gone.
   */
  recordDropOut(userId: string, planId: string, fromState: ParticipationState): DropoutRecord {
    const record: DropoutRecord = {
      id: randomUUID(),
      userId,
      planId,
      fromState,
      createdAt: new Date().toISOString(),
    };
    snapshot.dropouts.push(record);
    persist();
    mongoMirror.upsertDropout(record);
    return record;
  },
  listAllDropouts(): DropoutRecord[] {
    return [...snapshot.dropouts];
  },

  // Conversations + Messages
  findGroupConversationByPlan(planId: string): ConversationRecord | undefined {
    return this.listGroupConversationsByPlan(planId)[0];
  },
  listGroupConversationsByPlan(planId: string): ConversationRecord[] {
    return snapshot.conversations.filter((c) => c.planId === planId && c.type === "group");
  },
  listCommunityConversations(communityId: string): ConversationRecord[] {
    return snapshot.conversations.filter((c) => c.communityId === communityId);
  },
  /** Remove a plan's group thread and its messages. DMs on the plan stay. */
  deleteGroupConversation(planId: string): boolean {
    const conv = this.findGroupConversationByPlan(planId);
    if (!conv) return false;
    const toRemove = messagesByConvIndex.get(conv.id) ?? [];
    for (const m of toRemove) messageIndex.delete(m.id);
    messagesByConvIndex.delete(conv.id);
    snapshot.messages = snapshot.messages.filter((m) => m.conversationId !== conv.id);
    snapshot.conversations = snapshot.conversations.filter((c) => c.id !== conv.id);
    mongoMirror.deleteMessagesByConversation(conv.id);
    mongoMirror.deleteConversation(conv.id);
    persist();
    return true;
  },
  findDmInPlan(planId: string, a: string, b: string): ConversationRecord | undefined {
    return snapshot.conversations.find(
      (c) =>
        c.planId === planId &&
        c.type === "dm" &&
        c.participantIds.length === 2 &&
        c.participantIds.includes(a) &&
        c.participantIds.includes(b)
    );
  },
  ensureGroupConversation(
    planId: string,
    participantIds: string[],
    opts?: { rejoinIds?: string[] },
  ): ConversationRecord {
    const existing = this.findGroupConversationByPlan(planId);
    if (existing) {
      const toAdd = this.filterNotLeft(existing.id, participantIds, opts?.rejoinIds ?? []);
      existing.participantIds = Array.from(new Set([...existing.participantIds, ...toAdd]));
      persist();
      mongoMirror.upsertConversation(existing);
      return existing;
    }
    const conv: ConversationRecord = {
      id: randomUUID(),
      planId,
      type: "group",
      participantIds: Array.from(new Set(participantIds)),
      createdAt: new Date().toISOString(),
      lastMessageAt: new Date().toISOString(),
    };
    snapshot.conversations.push(conv);
    persist();
    mongoMirror.upsertConversation(conv);
    return conv;
  },
  /** Remove a single participant from a group conversation (explicit "leave
   *  chat"). Returns the updated conversation, or undefined if not found. */
  removeConversationParticipant(convId: string, userId: string): ConversationRecord | undefined {
    const conv = snapshot.conversations.find((c) => c.id === convId);
    if (!conv) return undefined;
    if (!conv.participantIds.includes(userId)) {
      this.setConversationLeft(userId, convId, true);
      return conv;
    }
    conv.participantIds = conv.participantIds.filter((id) => id !== userId);
    this.setConversationLeft(userId, convId, true);
    persist();
    mongoMirror.upsertConversation(conv);
    return conv;
  },
  findDirectDm(a: string, b: string): ConversationRecord | undefined {
    return snapshot.conversations.find(
      (c) =>
        c.type === "dm" &&
        c.planId === "" &&
        !c.communityId &&
        c.participantIds.length === 2 &&
        c.participantIds.includes(a) &&
        c.participantIds.includes(b),
    );
  },
  /** Network DM — not tied to a plan. Reopens the thread if the caller had left it. */
  listDirectDms(userId: string): ConversationRecord[] {
    return snapshot.conversations.filter(
      (c) => c.type === "dm" && c.planId === "" && !c.communityId && c.participantIds.includes(userId),
    );
  },
  ensureDirectDm(a: string, b: string): ConversationRecord {
    const existing = this.findDirectDm(a, b);
    if (existing) {
      this.setConversationLeft(a, existing.id, false);
      return existing;
    }
    const now = new Date().toISOString();
    const conv: ConversationRecord = {
      id: randomUUID(),
      planId: "",
      type: "dm",
      participantIds: [a, b],
      createdAt: now,
      lastMessageAt: now,
    };
    snapshot.conversations.push(conv);
    persist();
    mongoMirror.upsertConversation(conv);
    return conv;
  },
  /**
   * Network group chat — a group thread not tied to any plan or community,
   * started from Messages between people in the creator's network.
   */
  listNetworkGroups(userId: string): ConversationRecord[] {
    return snapshot.conversations.filter(
      (c) =>
        c.type === "group" &&
        c.planId === "" &&
        !c.communityId &&
        c.participantIds.includes(userId),
    );
  },
  createNetworkGroup(ownerId: string, memberIds: string[], name?: string): ConversationRecord {
    const now = new Date().toISOString();
    const participantIds = Array.from(new Set([ownerId, ...memberIds]));
    const conv: ConversationRecord = {
      id: randomUUID(),
      planId: "",
      type: "group",
      participantIds,
      createdAt: now,
      lastMessageAt: now,
      ownerId,
      ...(name ? { name } : {}),
    };
    snapshot.conversations.push(conv);
    persist();
    mongoMirror.upsertConversation(conv);
    return conv;
  },
  /** Hide or reveal a network DM for one participant. The thread stays intact. */
  setDmHiddenFrom(convId: string, userId: string, hidden: boolean): void {
    const conv = snapshot.conversations.find((c) => c.id === convId);
    if (!conv) return;
    const set = new Set(conv.hiddenFromUserIds ?? []);
    if (hidden) set.add(userId);
    else set.delete(userId);
    // Empty array, not undefined: the mongo mirror $sets the record, and a
    // missing field would leave the previous hide list in place.
    conv.hiddenFromUserIds = [...set];
    persist();
    mongoMirror.upsertConversation(conv);
  },
  /**
   * Both people are connected. Drop the hold on their network DM and report
   * who can see it now, plus the latest real message, so they can be pinged.
   */
  releaseHeldDmBetween(
    aId: string,
    bId: string,
  ): { conversationId: string; revealedTo: string[]; senderId: string; preview: string } | undefined {
    const conv = snapshot.conversations.find(
      (c) =>
        c.type === "dm" &&
        c.planId === "" &&
        !c.communityId &&
        c.participantIds.includes(aId) &&
        c.participantIds.includes(bId),
    );
    if (!conv) return undefined;
    const revealedTo = (conv.hiddenFromUserIds ?? []).filter((id) => id === aId || id === bId);
    if (revealedTo.length === 0) return undefined;
    const rest = (conv.hiddenFromUserIds ?? []).filter((id) => id !== aId && id !== bId);
    conv.hiddenFromUserIds = rest;
    persist();
    mongoMirror.upsertConversation(conv);
    const last = this.listMessagesForConversation(conv.id).filter((m) => m.kind !== "system").at(-1);
    if (!last) return undefined;
    return {
      conversationId: conv.id,
      revealedTo,
      senderId: last.senderId,
      preview: last.body.length <= 80 ? last.body : last.body.slice(0, 79) + "…",
    };
  },
  createDm(planId: string, a: string, b: string): ConversationRecord {
    if (this.isBlockedEitherWay(a, b)) {
      const existing = this.findDmInPlan(planId, a, b);
      if (existing) return existing;
      throw new Error("Can't message someone you've blocked");
    }
    const existing = this.findDmInPlan(planId, a, b);
    if (existing) return existing;
    const conv: ConversationRecord = {
      id: randomUUID(),
      planId,
      type: "dm",
      participantIds: [a, b],
      createdAt: new Date().toISOString(),
      lastMessageAt: new Date().toISOString(),
    };
    snapshot.conversations.push(conv);
    persist();
    mongoMirror.upsertConversation(conv);
    return conv;
  },
  findConversationById(id: string): ConversationRecord | undefined {
    return snapshot.conversations.find((c) => c.id === id);
  },
  listMessagesForConversation(conversationId: string): MessageRecord[] {
    return [...(messagesByConvIndex.get(conversationId) ?? [])];
  },
  peekLastMessage(conversationId: string): MessageRecord | undefined {
    return messagesByConvIndex.get(conversationId)?.at(-1);
  },
  conversationHasNonSystem(conversationId: string): boolean {
    return Boolean(messagesByConvIndex.get(conversationId)?.some((m) => m.kind !== "system"));
  },
  countHumanUnread(conversationId: string, userId: string): number {
    let n = 0;
    for (const m of messagesByConvIndex.get(conversationId) ?? []) {
      if (m.kind === "system" || m.senderId === userId || m.readBy.includes(userId)) continue;
      n++;
    }
    return n;
  },
  /** Opening a thread marks every message read so the inbox badge can drop. */
  markConversationRead(conversationId: string, userId: string): number {
    let count = 0;
    for (const m of messagesByConvIndex.get(conversationId) ?? []) {
      if (m.readBy.includes(userId)) continue;
      m.readBy.push(userId);
      mongoMirror.upsertMessage(m);
      count++;
    }
    if (count > 0) persist();
    return count;
  },
  /** Wipe a thread for every participant. The conversation row stays. */
  clearConversationMessages(conversationId: string): void {
    const toRemove = messagesByConvIndex.get(conversationId) ?? [];
    for (const m of toRemove) messageIndex.delete(m.id);
    messagesByConvIndex.delete(conversationId);
    snapshot.messages = snapshot.messages.filter((m) => m.conversationId !== conversationId);
    mongoMirror.deleteMessagesByConversation(conversationId);
    persist();
  },
  findMessageById(messageId: string): MessageRecord | undefined {
    return messageIndex.get(messageId);
  },
  /** Remove one message for every participant. Rewinds the inbox preview when it was the latest. */
  deleteMessage(messageId: string): boolean {
    const idx = snapshot.messages.findIndex((m) => m.id === messageId);
    if (idx < 0) return false;
    const [removed] = snapshot.messages.splice(idx, 1);
    messageIndex.delete(messageId);
    const convBucket = messagesByConvIndex.get(removed.conversationId);
    if (convBucket) {
      const bi = convBucket.findIndex((m) => m.id === messageId);
      if (bi >= 0) convBucket.splice(bi, 1);
    }
    const conv = snapshot.conversations.find((c) => c.id === removed.conversationId);
    if (conv) {
      const remaining = messagesByConvIndex.get(conv.id) ?? [];
      const latest = remaining.at(-1)?.createdAt ?? "";
      const nextAt = latest || conv.createdAt;
      if (conv.lastMessageAt !== nextAt) {
        conv.lastMessageAt = nextAt;
        mongoMirror.upsertConversation(conv);
      }
    }
    persist();
    mongoMirror.deleteMessage(removed.id);
    return true;
  },
  createMessage(
    conversationId: string,
    senderId: string,
    body: string,
    imageUrl?: string | null,
    replyToId?: string,
  ): MessageRecord {
    const message: MessageRecord = {
      id: randomUUID(),
      conversationId,
      senderId,
      body,
      createdAt: new Date().toISOString(),
      readBy: [senderId],
      kind: "user",
      ...(imageUrl ? { imageUrl } : {}),
      ...(replyToId ? { replyToId } : {}),
    };
    snapshot.messages.push(message);
    messageIndex.set(message.id, message);
    const bucket = messagesByConvIndex.get(conversationId);
    if (bucket) bucket.push(message);
    else messagesByConvIndex.set(conversationId, [message]);
    const conv = snapshot.conversations.find((c) => c.id === conversationId);
    if (conv) conv.lastMessageAt = message.createdAt;
    persist();
    mongoMirror.upsertMessage(message);
    if (conv) mongoMirror.upsertConversation(conv);
    return message;
  },

  createSystemMessage(conversationId: string, body: string): MessageRecord {
    const message: MessageRecord = {
      id: randomUUID(),
      conversationId,
      senderId: "__system__",
      body,
      createdAt: new Date().toISOString(),
      readBy: [],
      kind: "system",
    };
    snapshot.messages.push(message);
    messageIndex.set(message.id, message);
    const bucket = messagesByConvIndex.get(conversationId);
    if (bucket) bucket.push(message);
    else messagesByConvIndex.set(conversationId, [message]);
    const conv = snapshot.conversations.find((c) => c.id === conversationId);
    if (conv) conv.lastMessageAt = message.createdAt;
    persist();
    mongoMirror.upsertMessage(message);
    if (conv) mongoMirror.upsertConversation(conv);
    return message;
  },

  /**
   * Copy every message from one conversation into another (new ids, same
   * sender/body/timestamp/kind/reactions/poll). Used by "Do it again" so the
   * re-planned event's group chat carries the previous thread's history.
   * Returns how many messages were cloned.
   */
  cloneConversationMessages(fromConversationId: string, toConversationId: string): number {
    const src = [...(messagesByConvIndex.get(fromConversationId) ?? [])];
    let lastAt = "";
    for (const m of src) {
      const copy: MessageRecord = { ...m, id: randomUUID(), conversationId: toConversationId };
      snapshot.messages.push(copy);
      messageIndex.set(copy.id, copy);
      const bucket = messagesByConvIndex.get(toConversationId);
      if (bucket) bucket.push(copy);
      else messagesByConvIndex.set(toConversationId, [copy]);
      mongoMirror.upsertMessage(copy);
      if (m.createdAt > lastAt) lastAt = m.createdAt;
    }
    if (src.length > 0) {
      const conv = snapshot.conversations.find((c) => c.id === toConversationId);
      if (conv && lastAt > (conv.lastMessageAt ?? "")) {
        conv.lastMessageAt = lastAt;
        mongoMirror.upsertConversation(conv);
      }
      persist();
    }
    return src.length;
  },

  /**
   * Post a poll into a conversation. The poll question doubles as the message
   * `body` so inbox previews and notifications work without poll-specific
   * branching. Options get stable ids so votes survive edits.
   */
  createPollMessage(
    conversationId: string,
    senderId: string,
    question: string,
    optionTexts: string[],
  ): MessageRecord {
    const message: MessageRecord = {
      id: randomUUID(),
      conversationId,
      senderId,
      body: question,
      createdAt: new Date().toISOString(),
      readBy: [senderId],
      kind: "poll",
      poll: {
        question,
        options: optionTexts.map((text) => ({ id: randomUUID(), text })),
        votes: {},
        closed: false,
      },
    };
    snapshot.messages.push(message);
    messageIndex.set(message.id, message);
    const pollBucket = messagesByConvIndex.get(conversationId);
    if (pollBucket) pollBucket.push(message);
    else messagesByConvIndex.set(conversationId, [message]);
    const conv = snapshot.conversations.find((c) => c.id === conversationId);
    if (conv) conv.lastMessageAt = message.createdAt;
    persist();
    mongoMirror.upsertMessage(message);
    if (conv) mongoMirror.upsertConversation(conv);
    return message;
  },

  /**
   * Cast (or change) a user's vote on a poll. Single-choice: the user is first
   * removed from every option, then added to `optionId` — unless they tapped the
   * option they already held, which clears their vote (toggle off). No-op on a
   * closed poll or unknown option. Returns the updated message, or undefined if
   * the message isn't a votable poll.
   */
  votePoll(messageId: string, userId: string, optionId: string): MessageRecord | undefined {
    const message = messageIndex.get(messageId);
    if (!message || message.kind !== "poll" || !message.poll) return undefined;
    const poll = message.poll;
    if (poll.closed) return message;
    if (!poll.options.some((o) => o.id === optionId)) return undefined;

    const hadVote = (poll.votes[optionId] ?? []).includes(userId);
    const votes: Record<string, string[]> = {};
    for (const [oid, users] of Object.entries(poll.votes)) {
      const kept = users.filter((u) => u !== userId);
      if (kept.length) votes[oid] = kept;
    }
    if (!hadVote) votes[optionId] = [...(votes[optionId] ?? []), userId];
    poll.votes = votes;
    persist();
    mongoMirror.upsertMessage(message);
    return message;
  },

  /** Freeze a poll's results. Permission is enforced by the caller. */
  closePoll(messageId: string): MessageRecord | undefined {
    const message = messageIndex.get(messageId);
    if (!message || message.kind !== "poll" || !message.poll) return undefined;
    message.poll.closed = true;
    message.poll.closedAt = new Date().toISOString();
    persist();
    mongoMirror.upsertMessage(message);
    return message;
  },

  /** Re-open a closed poll so voting resumes. Permission is enforced by the caller. */
  reopenPoll(messageId: string): MessageRecord | undefined {
    const message = messageIndex.get(messageId);
    if (!message || message.kind !== "poll" || !message.poll) return undefined;
    message.poll.closed = false;
    delete message.poll.closedAt;
    persist();
    mongoMirror.upsertMessage(message);
    return message;
  },

  /**
   * Toggle a user's emoji reaction on a message. Adds the userId if absent,
   * removes it if present. Empty emoji buckets are pruned. Returns the updated
   * message (or undefined if not found).
   */
  toggleReaction(messageId: string, userId: string, emoji: string): MessageRecord | undefined {
    const message = messageIndex.get(messageId);
    if (!message) return undefined;
    const reactions: Record<string, string[]> = { ...(message.reactions ?? {}) };
    const current = new Set(reactions[emoji] ?? []);
    if (current.has(userId)) current.delete(userId);
    else current.add(userId);
    if (current.size === 0) delete reactions[emoji];
    else reactions[emoji] = [...current];
    message.reactions = reactions;
    persist();
    mongoMirror.upsertMessage(message);
    return message;
  },

  // Feedback
  createFeedback(input: Omit<FeedbackRecord, "id" | "createdAt">): FeedbackRecord {
    const record: FeedbackRecord = {
      id: randomUUID(),
      ...input,
      createdAt: new Date().toISOString(),
    };
    snapshot.feedback.push(record);
    persist();
    mongoMirror.upsertFeedback(record);
    return record;
  },
  listFeedbackForHost(hostId: string): FeedbackRecord[] {
    return snapshot.feedback.filter((f) => f.toHostId === hostId);
  },
  listFeedbackForPlan(planId: string): FeedbackRecord[] {
    return snapshot.feedback.filter((f) => f.planId === planId);
  },

  // Declines (used by recommendation algo)
  recordDecline(userId: string, planId: string): void {
    const record: DeclineRecord = {
      id: randomUUID(),
      userId,
      planId,
      createdAt: new Date().toISOString(),
    };
    snapshot.declines.push(record);
    persist();
    mongoMirror.upsertDecline(record);
  },
  recentDeclinesForUser(userId: string, sinceIso: string): DeclineRecord[] {
    return snapshot.declines.filter((d) => d.userId === userId && d.createdAt >= sinceIso);
  },
  listAllDeclines(): DeclineRecord[] {
    return [...snapshot.declines];
  },

  // SMS codes (mock Twilio)
  saveSmsCode(phoneNumber: string, code: string, ttlMs: number): SmsCodeRecord {
    snapshot.smsCodes = snapshot.smsCodes.filter((c) => c.phoneNumber !== phoneNumber);
    const record: SmsCodeRecord = {
      phoneNumber,
      code,
      expiresAt: new Date(Date.now() + ttlMs).toISOString(),
    };
    snapshot.smsCodes.push(record);
    persist();
    return record;
  },
  consumeSmsCode(phoneNumber: string, code: string): boolean {
    const record = snapshot.smsCodes.find((c) => c.phoneNumber === phoneNumber);
    if (!record) return false;
    if (record.code !== code) return false;
    if (new Date(record.expiresAt).getTime() < Date.now()) return false;
    snapshot.smsCodes = snapshot.smsCodes.filter((c) => c.phoneNumber !== phoneNumber);
    persist();
    return true;
  },

  // Comments — kept as messages on the group conversation in v2
  // (legacy `comments` collection removed)

  // Logs
  onLog(hook: (entry: { event: string; payload: unknown; createdAt: string }) => void): void {
    logHook = hook;
  },
  log(event: string, payload: unknown): void {
    const entry: LogRecord = {
      id: randomUUID(),
      event,
      payload,
      createdAt: new Date().toISOString(),
    };
    snapshot.logs.push(entry);
    persist();
    mongoMirror.upsertLog(entry);
    logHook?.({ event, payload, createdAt: entry.createdAt });
  },

  // Invite codes
  listInviteCodesForOwner(ownerUserId: string): InviteCodeRecord[] {
    return snapshot.inviteCodes.filter((c) => c.ownerUserId === ownerUserId);
  },
  listAllInviteCodes(): InviteCodeRecord[] {
    return [...snapshot.inviteCodes];
  },
  findInviteCodeByCode(raw: string): InviteCodeRecord | undefined {
    const norm = normalizeInviteCode(raw);
    return snapshot.inviteCodes.find((c) => c.code === norm);
  },
  createInviteCodesForUser(ownerUserId: string, count: number): InviteCodeRecord[] {
    const created: InviteCodeRecord[] = [];
    while (created.length < count) {
      const code = generateInviteCode();
      // Skip if collision against existing — astronomically unlikely with the
      // 32^6 keyspace and ~hundreds of users, but cheap to guard.
      if (snapshot.inviteCodes.some((c) => c.code === code)) continue;
      const row: InviteCodeRecord = {
        id: randomUUID(),
        code,
        ownerUserId,
        redeemedByUserId: null,
        redeemedAt: null,
        createdAt: new Date().toISOString(),
      };
      snapshot.inviteCodes.push(row);
      created.push(row);
      mongoMirror.upsertInviteCode(row);
    }
    persist();
    return created;
  },
  redeemInviteCode(raw: string, redeemerUserId: string): InviteCodeRecord | null {
    const row = this.findInviteCodeByCode(raw);
    if (!row) return null;
    if (row.redeemedByUserId) return row; // idempotent — return prior state
    if (row.ownerUserId === redeemerUserId) return null; // can't redeem your own
    row.redeemedByUserId = redeemerUserId;
    row.redeemedAt = new Date().toISOString();
    persist();
    mongoMirror.upsertInviteCode(row);
    return row;
  },

  // Relationships
  listRelationshipsForUser(userId: string): RelationshipRecord[] {
    return snapshot.relationships.filter((r) => r.userId === userId);
  },
  listAllRelationships(): RelationshipRecord[] {
    return [...snapshot.relationships];
  },
  upsertRelationship(input: {
    userId: string;
    targetId: string;
    kind: "network" | "community";
    source?: RelationshipRecord["source"];
    role?: CommunityRole;
    planId?: string | null;
  }): RelationshipRecord {
    const existing = snapshot.relationships.find(
      (r) => r.userId === input.userId && r.targetId === input.targetId && r.kind === input.kind,
    );
    if (existing) return existing;
    const row: RelationshipRecord = {
      id: randomUUID(),
      userId: input.userId,
      targetId: input.targetId,
      kind: input.kind,
      source: input.source ?? "other",
      role: input.kind === "community" ? (input.role ?? "member") : null,
      planId: input.kind === "network" ? (input.planId ?? null) : null,
      createdAt: new Date().toISOString(),
    };
    snapshot.relationships.push(row);
    persist();
    mongoMirror.upsertRelationship(row);
    return row;
  },
  /**
   * Promote/demote a community member. No-op for `network` edges. Returns the
   * updated row, or undefined if the relationship doesn't exist.
   */
  setCommunityRole(userId: string, communityId: string, role: CommunityRole): RelationshipRecord | undefined {
    const row = snapshot.relationships.find(
      (r) => r.userId === userId && r.targetId === communityId && r.kind === "community",
    );
    if (!row) return undefined;
    row.role = role;
    persist();
    mongoMirror.upsertRelationship(row);
    return row;
  },
  deleteRelationship(userId: string, targetId: string, kind: "network" | "community"): void {
    const before = snapshot.relationships.length;
    snapshot.relationships = snapshot.relationships.filter(
      (r) => !(r.userId === userId && r.targetId === targetId && r.kind === kind),
    );
    if (snapshot.relationships.length !== before) {
      persist();
      mongoMirror.deleteRelationship(userId, targetId, kind);
    }
  },

  // Notifications
  listNotificationsForUser(userId: string, limit = 50): NotificationRecord[] {
    return snapshot.notifications
      .filter((n) => n.userId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, Math.max(0, limit));
  },
  findUnreadJoinAlert(userId: string, planId: string, interested: boolean): NotificationRecord | undefined {
    return snapshot.notifications.find((n) => {
      if (n.userId !== userId || n.planId !== planId || n.kind !== "someoneJoinedYourPlan") return false;
      if (n.readAt !== null) return false;
      return /interested/i.test(n.body) === interested;
    });
  },
  updateNotification(row: NotificationRecord): void {
    const index = snapshot.notifications.findIndex((n) => n.id === row.id);
    if (index < 0) return;
    snapshot.notifications[index] = row;
    persist();
    mongoMirror.upsertNotification(row);
  },
  markNotificationOpened(userId: string, notificationId: string): NotificationRecord | null {
    const row = snapshot.notifications.find((n) => n.id === notificationId && n.userId === userId);
    if (!row) return null;
    if (!row.openedAt) {
      row.openedAt = new Date().toISOString();
      persist();
      mongoMirror.upsertNotification(row);
    }
    return row;
  },
  /** Insert a notification only if no record with the same dedupKey exists. */
  insertNotificationIfNew(input: Omit<NotificationRecord, "id" | "createdAt" | "readAt">): NotificationRecord | null {
    const existing = snapshot.notifications.find((n) => n.dedupKey === input.dedupKey);
    if (existing) return null;
    const row: NotificationRecord = {
      id: randomUUID(),
      ...input,
      createdAt: new Date().toISOString(),
      readAt: null,
      openedAt: null,
    };
    snapshot.notifications.push(row);
    persist();
    mongoMirror.upsertNotification(row);
    return row;
  },
  /** Clear message pings for a thread the user has now opened. */
  markMessageNotificationsRead(userId: string, conversationId: string): number {
    const now = new Date().toISOString();
    let count = 0;
    for (const n of snapshot.notifications) {
      if (n.userId !== userId || n.readAt !== null) continue;
      if (n.kind !== "newGroupChatMessage" || n.conversationId !== conversationId) continue;
      n.readAt = now;
      mongoMirror.upsertNotification(n);
      count++;
    }
    if (count > 0) persist();
    return count;
  },
  markAllNotificationsRead(userId: string): number {
    const now = new Date().toISOString();
    let count = 0;
    for (const n of snapshot.notifications) {
      if (n.userId === userId && n.readAt === null) {
        n.readAt = now;
        mongoMirror.upsertNotification(n);
        count++;
      }
    }
    if (count > 0) persist();
    return count;
  },
  deleteNotificationsByKind(userId: string, kind: NotificationRecord["kind"]): number {
    const doomed = snapshot.notifications.filter((n) => n.userId === userId && n.kind === kind);
    if (doomed.length === 0) return 0;
    const ids = new Set(doomed.map((n) => n.id));
    snapshot.notifications = snapshot.notifications.filter((n) => !ids.has(n.id));
    persist();
    for (const row of doomed) mongoMirror.deleteNotification(row.id);
    return doomed.length;
  },
  deleteNotification(userId: string, notificationId: string): boolean {
    const before = snapshot.notifications.length;
    snapshot.notifications = snapshot.notifications.filter(
      (n) => !(n.id === notificationId && n.userId === userId),
    );
    if (snapshot.notifications.length === before) return false;
    persist();
    mongoMirror.deleteNotification(notificationId);
    return true;
  },
  clearAllNotificationsForUser(userId: string): number {
    const before = snapshot.notifications.length;
    snapshot.notifications = snapshot.notifications.filter((n) => n.userId !== userId);
    const removed = before - snapshot.notifications.length;
    if (removed > 0) {
      persist();
      mongoMirror.deleteNotificationsByUser(userId);
    }
    return removed;
  },
  listAllNotifications(): NotificationRecord[] {
    return [...snapshot.notifications];
  },

  // ---- Event-card image library (admin-managed) ----
  listCardImages(): CardImageRecord[] {
    return [...snapshot.cardImages].sort((a, b) => a.sortOrder - b.sortOrder);
  },
  addCardImage(input: { url: string; label?: string; category?: string }): CardImageRecord {
    const maxOrder = snapshot.cardImages.reduce((m, c) => Math.max(m, c.sortOrder), -1);
    const row: CardImageRecord = {
      id: randomUUID(),
      url: input.url,
      label: input.label?.trim() || undefined,
      category: input.category?.trim() || undefined,
      sortOrder: maxOrder + 1,
      createdAt: new Date().toISOString(),
    };
    snapshot.cardImages.push(row);
    persist();
    mongoMirror.upsertCardImage(row);
    return row;
  },
  updateCardImage(
    id: string,
    patch: { label?: string | null; category?: string | null },
  ): CardImageRecord | undefined {
    const row = snapshot.cardImages.find((c) => c.id === id);
    if (!row) return undefined;
    if (patch.label !== undefined) row.label = patch.label?.trim() || undefined;
    if (patch.category !== undefined) row.category = patch.category?.trim() || undefined;
    persist();
    mongoMirror.upsertCardImage(row);
    return row;
  },
  removeCardImage(id: string): boolean {
    const before = snapshot.cardImages.length;
    snapshot.cardImages = snapshot.cardImages.filter((c) => c.id !== id);
    if (snapshot.cardImages.length === before) return false;
    persist();
    mongoMirror.deleteCardImage(id);
    return true;
  },

  // ---- Communities ----
  listCommunities(): CommunityRecord[] {
    return [...snapshot.communities];
  },
  listApprovedCommunities(): CommunityRecord[] {
    return snapshot.communities.filter((c) => c.creationStatus === "approved" && !c.hiddenAt);
  },
  listPendingCommunities(): CommunityRecord[] {
    return snapshot.communities
      .filter((c) => c.creationStatus === "pending")
      .sort((a, b) => a.submittedAt.localeCompare(b.submittedAt));
  },
  /**
   * Rewrite legacy 8-option community categories (run_club, book_club, …) to
   * the master InterestTag taxonomy. Idempotent — returns how many rows changed.
   */
  migrateCommunityCategories(): number {
    let migrated = 0;
    for (const community of snapshot.communities) {
      const categories = parseCommunityCategories(community.categories, community.category);
      const category = categories[0] ?? normalizeCommunityCategory(String(community.category ?? ""));
      const cats = categories.length > 0 ? categories : [category];
      const samePrimary = community.category === category;
      const sameList =
        Array.isArray(community.categories) &&
        community.categories.length === cats.length &&
        community.categories.every((c, i) => c === cats[i]);
      if (samePrimary && sameList) continue;
      this.updateCommunity(community.id, { category, categories: cats });
      migrated += 1;
    }
    return migrated;
  },
  findCommunityById(id: string): CommunityRecord | undefined {
    return snapshot.communities.find((c) => c.id === id);
  },
  listCommunitiesForOrganizer(organizerId: string): CommunityRecord[] {
    return snapshot.communities.filter((c) => c.organizerId === organizerId);
  },
  /**
   * Create a community and seed the organizer's active membership.
   * `member_count` starts at 1. User submissions pass `pending` and stay off
   * the feed until an admin approves. Admin founding and seeds pass `approved`.
   */
  createCommunity(input: {
    name: string;
    description: string;
    coverImage?: string | null;
    category: CommunityCategory;
    categories?: CommunityCategory[];
    organizerId: string;
    isFounding?: boolean;
    creationStatus?: CommunityCreationStatus;
    screeningQuestion?: string | null;
    city?: string | null;
    socialLinks?: CommunityRecord["socialLinks"];
    visibility?: CommunityAccessLevel;
    bulletinPermission?: CommunityPostingPermission;
    planPostingPermission?: CommunityPostingPermission;
    reviewedBy?: string | null;
  }): CommunityRecord {
    const now = new Date().toISOString();
    const creationStatus: CommunityCreationStatus = input.creationStatus ?? "approved";
    const approved = creationStatus === "approved";
    const categories = parseCommunityCategories(input.categories, input.category);
    const category = categories[0] ?? normalizeCommunityCategory(String(input.category ?? ""));
    const community: CommunityRecord = {
      id: randomUUID(),
      name: input.name,
      description: input.description,
      coverImage: input.coverImage ?? null,
      category,
      categories: categories.length > 0 ? categories : [category],
      organizerId: input.organizerId,
      memberCount: 1,
      creationStatus,
      isFounding: input.isFounding ?? false,
      hiddenAt: null,
      bulletinPermission: input.bulletinPermission ?? "members",
      planPostingPermission: input.planPostingPermission ?? "members",
      chatEnabled: true,
      bulletinEnabled: true,
      bulletinRequiresApproval: false,
      visibility: input.visibility ?? "everyone",
      screeningQuestion: input.screeningQuestion ?? null,
      city: input.city?.trim() ? input.city.trim().slice(0, 80) : null,
      slug: uniqueCommunitySlug(input.name),
      accessCode: null,
      socialLinks: input.socialLinks ?? null,
      rejectionNote: null,
      submittedAt: now,
      reviewedAt: approved ? now : null,
      reviewedBy: approved ? (input.reviewedBy ?? null) : null,
      createdAt: now,
    };
    snapshot.communities.push(community);
    const membership: CommunityMemberRecord = {
      id: randomUUID(),
      communityId: community.id,
      userId: input.organizerId,
      role: "organizer",
      status: "active",
      screeningAnswer: null,
      joinedAt: now,
    };
    snapshot.communityMembers.push(membership);
    persist();
    mongoMirror.upsertCommunity(community);
    mongoMirror.upsertCommunityMember(membership);
    return community;
  },
  updateCommunity(
    id: string,
    patch: Partial<Omit<CommunityRecord, "id" | "organizerId" | "createdAt">>,
  ): CommunityRecord | undefined {
    const community = snapshot.communities.find((c) => c.id === id);
    if (!community) return undefined;
    Object.assign(community, patch);
    persist();
    mongoMirror.upsertCommunity(community);
    return community;
  },

  /**
   * Hand organizer to an active member. Any other row still marked
   * `organizer` is demoted — a stale role was hiding that person from the
   * transfer picker. When `departingUserId` is set (the organizer leaving
   * as part of the handoff), that membership is removed instead of demoted
   * so a follow-up role write can't recreate them.
   */
  transferCommunityOrganizer(
    communityId: string,
    newOrganizerId: string,
    opts?: { departingUserId?: string },
  ): CommunityRecord | undefined {
    const community = snapshot.communities.find((c) => c.id === communityId);
    if (!community) return undefined;
    if (community.organizerId === newOrganizerId) return community;

    community.organizerId = newOrganizerId;
    mongoMirror.patchCommunity(community.id, { organizerId: newOrganizerId });

    const departingUserId = opts?.departingUserId;
    const incoming =
      snapshot.communityMembers.find(
        (m) =>
          m.communityId === communityId &&
          m.userId === newOrganizerId &&
          (m.status === "active" || m.status == null),
      ) ??
      snapshot.communityMembers.find(
        (m) => m.communityId === communityId && m.userId === newOrganizerId,
      );
    if (incoming) {
      incoming.role = "organizer";
      incoming.status = "active";
      mongoMirror.upsertCommunityMember(incoming);
    } else {
      this.upsertCommunityMembership({
        communityId,
        userId: newOrganizerId,
        role: "organizer",
        status: "active",
      });
    }

    for (const row of snapshot.communityMembers) {
      if (row.communityId !== communityId || row.userId === newOrganizerId) continue;
      if (departingUserId && row.userId === departingUserId) continue;
      if (row.role !== "organizer") continue;
      row.role = "member";
      mongoMirror.upsertCommunityMember(row);
    }

    persist();
    if (departingUserId && departingUserId !== newOrganizerId) {
      this.removeCommunityMembership(communityId, departingUserId);
    } else {
      this.recountCommunityMembers(communityId);
    }
    return community;
  },

  /**
   * Hard-delete a community and its memberships, bulletin posts, and group
   * chat. Cancels any still-active plans tagged with this communityId.
   * Returns cancelled plan ids so the route can notify participants.
   */
  deleteCommunity(communityId: string): { cancelledPlanIds: string[] } | undefined {
    const community = snapshot.communities.find((c) => c.id === communityId);
    if (!community) return undefined;

    const now = new Date().toISOString();
    const cancelledPlanIds: string[] = [];
    for (const plan of snapshot.plans) {
      if (plan.communityId === communityId && !plan.cancelledAt) {
        plan.cancelledAt = now;
        cancelledPlanIds.push(plan.id);
        mongoMirror.upsertPlan(plan);
      }
    }

    snapshot.communityMembers = snapshot.communityMembers.filter(
      (m) => m.communityId !== communityId,
    );
    mongoMirror.deleteCommunityMembersByCommunity(communityId);

    const removedPostIds = new Set(
      snapshot.communityPosts.filter((p) => p.communityId === communityId).map((p) => p.id),
    );
    snapshot.communityPosts = snapshot.communityPosts.filter(
      (p) => p.communityId !== communityId,
    );
    mongoMirror.deleteCommunityPostsByCommunity(communityId);
    if (removedPostIds.size > 0) {
      snapshot.communityPostLikes = snapshot.communityPostLikes.filter(
        (like) => !removedPostIds.has(like.postId),
      );
      for (const postId of removedPostIds) mongoMirror.deleteCommunityPostLikesByPost(postId);
    }

    const conv = this.findCommunityConversation(communityId);
    if (conv) {
      const toRemove = messagesByConvIndex.get(conv.id) ?? [];
      for (const m of toRemove) messageIndex.delete(m.id);
      messagesByConvIndex.delete(conv.id);
      snapshot.messages = snapshot.messages.filter((m) => m.conversationId !== conv.id);
      snapshot.conversations = snapshot.conversations.filter((c) => c.id !== conv.id);
      mongoMirror.deleteMessagesByConversation(conv.id);
      mongoMirror.deleteConversation(conv.id);
    }

    snapshot.communities = snapshot.communities.filter((c) => c.id !== communityId);
    mongoMirror.deleteCommunity(communityId);
    persist();
    return { cancelledPlanIds };
  },

  // ---- Community members ----
  listCommunityMembers(communityId: string): CommunityMemberRecord[] {
    return snapshot.communityMembers.filter((m) => m.communityId === communityId);
  },
  listActiveCommunityMembers(communityId: string): CommunityMemberRecord[] {
    return snapshot.communityMembers.filter(
      (m) => m.communityId === communityId && (m.status === "active" || m.status == null),
    );
  },
  listPendingCommunityMembers(communityId: string): CommunityMemberRecord[] {
    return snapshot.communityMembers
      .filter((m) => m.communityId === communityId && m.status === "pending")
      .sort((a, b) => a.joinedAt.localeCompare(b.joinedAt));
  },
  /**
   * Timestamps the dashboard can count: approved bulletin posts and replies,
   * non-system chat messages, and current event RSVPs.
   */
  listCommunityInteractions(communityId: string): { at: string; userId: string }[] {
    const events: { at: string; userId: string }[] = [];
    for (const post of snapshot.communityPosts) {
      if (post.communityId !== communityId || post.deletedAt) continue;
      if ((post.approvalStatus ?? "approved") !== "approved") continue;
      if (!post.authorId || !post.createdAt) continue;
      events.push({ at: post.createdAt, userId: post.authorId });
    }
    const conv = snapshot.conversations.find(
      (c) => c.communityId === communityId && c.type === "group",
    );
    if (conv) {
      for (const msg of messagesByConvIndex.get(conv.id) ?? []) {
        if (msg.kind === "system") continue;
        if (!msg.senderId || !msg.createdAt) continue;
        events.push({ at: msg.createdAt, userId: msg.senderId });
      }
    }
    const planIds = new Set(
      snapshot.plans
        .filter((p) => p.communityId === communityId && !p.cancelledAt)
        .map((p) => p.id),
    );
    if (planIds.size > 0) {
      for (const part of snapshot.participations) {
        if (!planIds.has(part.planId)) continue;
        if (part.state !== "going" && part.state !== "interested") continue;
        const at = part.updatedAt || part.createdAt;
        if (!at) continue;
        events.push({ at, userId: part.userId });
      }
    }
    return events;
  },
  listCommunityMembershipsForUser(userId: string): CommunityMemberRecord[] {
    return snapshot.communityMembers.filter((m) => m.userId === userId);
  },
  listAllCommunityMembers(): CommunityMemberRecord[] {
    return [...snapshot.communityMembers];
  },
  findCommunityMembership(communityId: string, userId: string): CommunityMemberRecord | undefined {
    return snapshot.communityMembers.find(
      (m) => m.communityId === communityId && m.userId === userId,
    );
  },
  /** Recompute + persist a community's denormalized active member count. */
  recountCommunityMembers(communityId: string): void {
    const community = snapshot.communities.find((c) => c.id === communityId);
    if (!community) return;
    community.memberCount = snapshot.communityMembers.filter(
      (m) => m.communityId === communityId && (m.status === "active" || m.status == null),
    ).length;
    mongoMirror.upsertCommunity(community);
  },
  upsertCommunityMembership(input: {
    communityId: string;
    userId: string;
    role?: CommunityMemberRole;
    status: CommunityMemberStatus;
    screeningAnswer?: string | null;
  }): CommunityMemberRecord {
    const matches = snapshot.communityMembers.filter(
      (m) => m.communityId === input.communityId && m.userId === input.userId,
    );
    if (matches.length > 0) {
      for (const existing of matches) {
        existing.status = input.status;
        if (input.role) existing.role = input.role;
        if (input.screeningAnswer !== undefined) existing.screeningAnswer = input.screeningAnswer;
        mongoMirror.upsertCommunityMember(existing);
      }
      this.recountCommunityMembers(input.communityId);
      persist();
      return matches[0]!;
    }
    const row: CommunityMemberRecord = {
      id: randomUUID(),
      communityId: input.communityId,
      userId: input.userId,
      role: input.role ?? "member",
      status: input.status,
      screeningAnswer: input.screeningAnswer ?? null,
      joinedAt: new Date().toISOString(),
    };
    snapshot.communityMembers.push(row);
    persist();
    mongoMirror.upsertCommunityMember(row);
    this.recountCommunityMembers(input.communityId);
    persist();
    return row;
  },
  removeCommunityMembership(communityId: string, userId: string): boolean {
    const before = snapshot.communityMembers.length;
    snapshot.communityMembers = snapshot.communityMembers.filter(
      (m) => !(m.communityId === communityId && m.userId === userId),
    );
    if (snapshot.communityMembers.length === before) return false;
    // Drop them from the community chat too, if one exists.
    const conv = this.findCommunityConversation(communityId);
    if (conv && conv.participantIds.includes(userId)) {
      conv.participantIds = conv.participantIds.filter((id) => id !== userId);
      mongoMirror.upsertConversation(conv);
    }
    persist();
    mongoMirror.deleteCommunityMember(communityId, userId);
    this.recountCommunityMembers(communityId);
    persist();
    return true;
  },

  // ---- Community bulletin posts ----
  listAllCommunityPosts(): CommunityPostRecord[] {
    return snapshot.communityPosts.filter((p) => !p.deletedAt);
  },
  listCommunityPosts(communityId: string): CommunityPostRecord[] {
    return snapshot.communityPosts
      .filter(
        (p) =>
          p.communityId === communityId &&
          !p.deletedAt &&
          !p.parentId &&
          (p.approvalStatus ?? "approved") === "approved",
      )
      .sort((a, b) => {
        // Pinned first, then reverse-chron.
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return b.createdAt.localeCompare(a.createdAt);
      });
  },
  listCommunityPostReplies(communityId: string, parentId: string): CommunityPostRecord[] {
    return snapshot.communityPosts
      .filter(
        (p) =>
          p.communityId === communityId &&
          p.parentId === parentId &&
          !p.deletedAt &&
          (p.approvalStatus ?? "approved") === "approved",
      )
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  },
  listPendingCommunityPosts(communityId: string): CommunityPostRecord[] {
    return snapshot.communityPosts
      .filter(
        (p) =>
          p.communityId === communityId &&
          !p.deletedAt &&
          !p.parentId &&
          p.approvalStatus === "pending",
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },
  findCommunityPostById(id: string): CommunityPostRecord | undefined {
    return snapshot.communityPosts.find((p) => p.id === id && !p.deletedAt);
  },
  createCommunityPost(input: {
    communityId: string;
    authorId: string;
    content: string;
    image?: string | null;
    approvalStatus?: "pending" | "approved";
    parentId?: string | null;
  }): CommunityPostRecord {
    const row: CommunityPostRecord = {
      id: randomUUID(),
      communityId: input.communityId,
      authorId: input.authorId,
      content: input.content,
      image: input.image ?? null,
      pinned: false,
      approvalStatus: input.approvalStatus ?? "approved",
      parentId: input.parentId ?? null,
      createdAt: new Date().toISOString(),
      deletedAt: null,
    };
    snapshot.communityPosts.push(row);
    persist();
    mongoMirror.upsertCommunityPost(row);
    return row;
  },
  updateCommunityPostContent(id: string, content: string): CommunityPostRecord | undefined {
    const row = snapshot.communityPosts.find((p) => p.id === id && !p.deletedAt);
    if (!row) return undefined;
    row.content = content;
    persist();
    mongoMirror.upsertCommunityPost(row);
    return row;
  },

  updateCommunityPost(
    id: string,
    patch: Partial<Pick<CommunityPostRecord, "image">>,
  ): CommunityPostRecord | undefined {
    const row = snapshot.communityPosts.find((p) => p.id === id);
    if (!row) return undefined;
    Object.assign(row, patch);
    persist();
    mongoMirror.upsertCommunityPost(row);
    return row;
  },
  setCommunityPostApprovalStatus(
    id: string,
    status: "approved" | "rejected",
  ): CommunityPostRecord | undefined {
    const row = snapshot.communityPosts.find((p) => p.id === id && !p.deletedAt);
    if (!row) return undefined;
    if (status === "rejected") {
      row.approvalStatus = "rejected";
      row.deletedAt = new Date().toISOString();
    } else {
      row.approvalStatus = "approved";
    }
    persist();
    mongoMirror.upsertCommunityPost(row);
    return row;
  },
  setCommunityPostPinned(id: string, pinned: boolean): CommunityPostRecord | undefined {
    const row = snapshot.communityPosts.find((p) => p.id === id);
    if (!row) return undefined;
    row.pinned = pinned;
    persist();
    mongoMirror.upsertCommunityPost(row);
    return row;
  },
  softDeleteCommunityPost(id: string): CommunityPostRecord | undefined {
    const row = snapshot.communityPosts.find((p) => p.id === id);
    if (!row) return undefined;
    const now = new Date().toISOString();
    row.deletedAt = now;
    for (const reply of snapshot.communityPosts.filter((p) => p.parentId === id && !p.deletedAt)) {
      reply.deletedAt = now;
      mongoMirror.upsertCommunityPost(reply);
    }
    persist();
    mongoMirror.upsertCommunityPost(row);
    this.clearCommunityPostLikes(id);
    return row;
  },
  communityPostLikeStats(postId: string, viewerId: string): { likeCount: number; likedByMe: boolean } {
    let likeCount = 0;
    let likedByMe = false;
    for (const like of snapshot.communityPostLikes) {
      if (like.postId !== postId) continue;
      likeCount += 1;
      if (like.userId === viewerId) likedByMe = true;
    }
    return { likeCount, likedByMe };
  },
  /** Toggle the viewer's like. Undefined when the post is missing or not live. */
  toggleCommunityPostLike(
    postId: string,
    userId: string,
  ): { likeCount: number; likedByMe: boolean } | undefined {
    const post = this.findCommunityPostById(postId);
    if (!post || (post.approvalStatus ?? "approved") !== "approved") return undefined;
    const existing = snapshot.communityPostLikes.find(
      (like) => like.postId === postId && like.userId === userId,
    );
    if (existing) {
      snapshot.communityPostLikes = snapshot.communityPostLikes.filter((like) => like !== existing);
      mongoMirror.deleteCommunityPostLike(postId, userId);
    } else {
      const like: CommunityPostLikeRecord = {
        postId,
        userId,
        createdAt: new Date().toISOString(),
      };
      snapshot.communityPostLikes.push(like);
      mongoMirror.upsertCommunityPostLike(like);
    }
    persist();
    return this.communityPostLikeStats(postId, userId);
  },
  clearCommunityPostLikes(postId: string): void {
    const ids = new Set(
      snapshot.communityPosts
        .filter((post) => post.id === postId || post.parentId === postId)
        .map((post) => post.id),
    );
    ids.add(postId);
    if (!snapshot.communityPostLikes.some((like) => ids.has(like.postId))) return;
    snapshot.communityPostLikes = snapshot.communityPostLikes.filter((like) => !ids.has(like.postId));
    for (const id of ids) mongoMirror.deleteCommunityPostLikesByPost(id);
    persist();
  },

  // ---- Community chat (persistent group thread, not tied to a plan) ----
  findCommunityConversation(communityId: string): ConversationRecord | undefined {
    return snapshot.conversations.find(
      (c) => c.communityId === communityId && c.type === "group",
    );
  },
  ensureCommunityConversation(
    communityId: string,
    participantIds: string[],
    opts?: { rejoinIds?: string[] },
  ): ConversationRecord {
    const existing = this.findCommunityConversation(communityId);
    if (existing) {
      const toAdd = this.filterNotLeft(existing.id, participantIds, opts?.rejoinIds ?? []);
      existing.participantIds = Array.from(new Set([...existing.participantIds, ...toAdd]));
      persist();
      mongoMirror.upsertConversation(existing);
      return existing;
    }
    const now = new Date().toISOString();
    const conv: ConversationRecord = {
      id: randomUUID(),
      planId: "",
      communityId,
      type: "group",
      participantIds: Array.from(new Set(participantIds)),
      createdAt: now,
      lastMessageAt: now,
    };
    snapshot.conversations.push(conv);
    persist();
    mongoMirror.upsertConversation(conv);
    return conv;
  },

  // ---- Interest Forums (V1) ----

  listForums(): InterestForumRecord[] {
    return [...snapshot.interestForums];
  },
  findForumByTag(tag: InterestTag): InterestForumRecord | undefined {
    return snapshot.interestForums.find((f) => f.interestTag === tag);
  },
  /** Idempotent bootstrap — one forum row per launched interest, created on demand. */
  ensureForumsForInterests(): void {
    let changed = false;
    for (const tag of FORUM_INTERESTS) {
      if (this.findForumByTag(tag)) continue;
      const row: InterestForumRecord = {
        id: randomUUID(),
        interestTag: tag,
        createdAt: new Date().toISOString(),
      };
      snapshot.interestForums.push(row);
      mongoMirror.upsertInterestForum(row);
      changed = true;
    }
    if (changed) persist();
  },
  findForumMembership(userId: string, tag: InterestTag): ForumMembershipRecord | undefined {
    return snapshot.forumMemberships.find((m) => m.userId === userId && m.interestTag === tag);
  },
  /** Active (not-left) memberships for a user. */
  listActiveForumMemberships(userId: string): ForumMembershipRecord[] {
    return snapshot.forumMemberships.filter((m) => m.userId === userId && m.leftAt === null);
  },
  /** Join (or re-join) a forum. Idempotent — a no-op if already active. */
  joinForum(userId: string, tag: InterestTag): ForumMembershipRecord {
    const existing = this.findForumMembership(userId, tag);
    if (existing) {
      if (existing.leftAt !== null) {
        existing.leftAt = null;
        existing.joinedAt = new Date().toISOString();
        persist();
        mongoMirror.upsertForumMembership(existing);
      }
      return existing;
    }
    const row: ForumMembershipRecord = {
      userId,
      interestTag: tag,
      joinedAt: new Date().toISOString(),
      leftAt: null,
    };
    snapshot.forumMemberships.push(row);
    persist();
    mongoMirror.upsertForumMembership(row);
    return row;
  },
  /**
   * Leave a forum. Does NOT touch the user's profile `interests` — membership
   * is intentionally decoupled so leaving a forum isn't the same as dropping
   * the interest.
   */
  leaveForum(userId: string, tag: InterestTag): ForumMembershipRecord | undefined {
    const existing = this.findForumMembership(userId, tag);
    if (!existing || existing.leftAt !== null) return existing;
    existing.leftAt = new Date().toISOString();
    persist();
    mongoMirror.upsertForumMembership(existing);
    return existing;
  },
  /**
   * Auto-join every forum matching the user's current interests. Called from
   * onboarding completion and the interests settings save. Only ever adds
   * memberships — never auto-leaves when an interest is removed, since a user
   * may still want to follow a forum they no longer list as an interest.
   */
  syncForumMembershipsFromInterests(userId: string, interests: InterestTag[]): void {
    this.ensureForumsForInterests();
    for (const tag of interests) {
      if (!FORUM_INTERESTS.includes(tag)) continue;
      this.joinForum(userId, tag);
    }
  },
  /**
   * Active memberships for a user, each with a lightweight preview of the
   * forum's latest approved post (used by the Messages → Interests tab).
   */
  listForumsForUser(
    userId: string,
  ): Array<{
    interestTag: InterestTag;
    joinedAt: string;
    latestPost: { authorId: string; content: string; createdAt: string } | null;
  }> {
    return this.listActiveForumMemberships(userId)
      .sort((a, b) => b.joinedAt.localeCompare(a.joinedAt))
      .map((m) => {
        const latest = this.listPosts(m.interestTag, "recent")[0];
        return {
          interestTag: m.interestTag,
          joinedAt: m.joinedAt,
          latestPost: latest
            ? {
                authorId: latest.authorId,
                content: latest.content || (latest.imageUrl ? "📷 Photo" : ""),
                createdAt: latest.createdAt,
              }
            : null,
        };
      });
  },
  listAllForumPosts(): ForumPostRecord[] {
    return [...snapshot.forumPosts];
  },
  listAllForumReplies(): ForumReplyRecord[] {
    return [...snapshot.forumReplies];
  },
  /** Public feed for a forum — approved posts only, sponsored included once approved. */
  listPosts(tag: InterestTag, sort: ForumSort = "recent"): ForumPostRecord[] {
    const posts = snapshot.forumPosts.filter(
      (p) => p.interestTag === tag && p.approvalStatus === "approved",
    );
    if (sort === "popular") {
      // Recency-weighted like_count: likes decay with age so a fresh post
      // with a few likes can outrank a stale high-like post.
      const now = Date.now();
      const score = (p: ForumPostRecord) => {
        const ageHours = Math.max(0, (now - Date.parse(p.createdAt)) / 3_600_000);
        return p.likeCount / Math.pow(ageHours + 2, 1.5);
      };
      return posts.sort((a, b) => {
        const diff = score(b) - score(a);
        if (diff !== 0) return diff;
        return b.createdAt.localeCompare(a.createdAt);
      });
    }
    return posts.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },
  findForumPostById(id: string): ForumPostRecord | undefined {
    return snapshot.forumPosts.find((p) => p.id === id);
  },
  createPost(input: {
    interestTag: InterestTag;
    authorId: string;
    content: string;
    imageUrl?: string | null;
    isSponsored?: boolean;
    sponsorName?: string | null;
  }): ForumPostRecord {
    const isSponsored = input.isSponsored ?? false;
    const row: ForumPostRecord = {
      id: randomUUID(),
      interestTag: input.interestTag,
      authorId: input.authorId,
      content: input.content,
      imageUrl: input.imageUrl ?? null,
      isSponsored,
      sponsorName: isSponsored ? input.sponsorName ?? null : null,
      // Sponsored posts wait for admin approval; everything else is live immediately.
      approvalStatus: isSponsored ? "pending" : "approved",
      createdAt: new Date().toISOString(),
      replyCount: 0,
      likeCount: 0,
    };
    snapshot.forumPosts.push(row);
    persist();
    mongoMirror.upsertForumPost(row);
    return row;
  },
  deleteForumPost(id: string): boolean {
    const before = snapshot.forumPosts.length;
    snapshot.forumPosts = snapshot.forumPosts.filter((p) => p.id !== id);
    if (snapshot.forumPosts.length === before) return false;
    snapshot.forumReplies = snapshot.forumReplies.filter((r) => r.postId !== id);
    snapshot.forumPostLikes = snapshot.forumPostLikes.filter((l) => l.postId !== id);
    persist();
    mongoMirror.deleteForumPost(id);
    mongoMirror.deleteForumRepliesByPost(id);
    mongoMirror.deleteForumPostLikesByPost(id);
    return true;
  },
  listReplies(postId: string): ForumReplyRecord[] {
    return snapshot.forumReplies
      .filter((r) => r.postId === postId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  },
  createReply(
    postId: string,
    authorId: string,
    content: string,
    imageUrl?: string | null,
  ): ForumReplyRecord | undefined {
    const post = this.findForumPostById(postId);
    if (!post) return undefined;
    const row: ForumReplyRecord = {
      id: randomUUID(),
      postId,
      authorId,
      content,
      imageUrl: imageUrl ?? null,
      createdAt: new Date().toISOString(),
    };
    snapshot.forumReplies.push(row);
    post.replyCount += 1;
    persist();
    mongoMirror.upsertForumReply(row);
    mongoMirror.upsertForumPost(post);
    return row;
  },
  hasLikedPost(postId: string, userId: string): boolean {
    return snapshot.forumPostLikes.some((l) => l.postId === postId && l.userId === userId);
  },
  /** Toggle the viewer's like on a post. Returns the updated post, or undefined if not found. */
  toggleLike(postId: string, userId: string): ForumPostRecord | undefined {
    const post = this.findForumPostById(postId);
    if (!post) return undefined;
    const already = this.hasLikedPost(postId, userId);
    if (already) {
      snapshot.forumPostLikes = snapshot.forumPostLikes.filter(
        (l) => !(l.postId === postId && l.userId === userId),
      );
      post.likeCount = Math.max(0, post.likeCount - 1);
      mongoMirror.deleteForumPostLike(postId, userId);
    } else {
      const like: ForumPostLikeRecord = {
        postId,
        userId,
        createdAt: new Date().toISOString(),
      };
      snapshot.forumPostLikes.push(like);
      post.likeCount += 1;
      mongoMirror.upsertForumPostLike(like);
    }
    persist();
    mongoMirror.upsertForumPost(post);
    return post;
  },
  // ---- Admin: sponsored forum post review ----
  listPendingForumPosts(): ForumPostRecord[] {
    return snapshot.forumPosts
      .filter((p) => p.approvalStatus === "pending")
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  },
  setForumPostApprovalStatus(
    id: string,
    status: ForumPostApprovalStatus,
  ): ForumPostRecord | undefined {
    const post = this.findForumPostById(id);
    if (!post) return undefined;
    post.approvalStatus = status;
    persist();
    mongoMirror.upsertForumPost(post);
    return post;
  },

  // ---- Devices (push notification tokens) ----
  listDevicesForUser(userId: string): DeviceRecord[] {
    return snapshot.devices.filter((d) => d.userId === userId);
  },
  listAllDevices(): DeviceRecord[] {
    return [...snapshot.devices];
  },
  /**
   * Register (or reassign) a device token. Tokens are unique per
   * installation — re-registering under a different account (sign out/in on
   * the same device) moves the existing row rather than creating a duplicate.
   */
  registerDevice(
    userId: string,
    token: string,
    platform: DeviceRecord["platform"],
  ): DeviceRecord {
    const existing = snapshot.devices.find((d) => d.token === token);
    const now = new Date().toISOString();
    if (existing) {
      existing.userId = userId;
      existing.platform = platform;
      existing.updatedAt = now;
      persist();
      mongoMirror.upsertDevice(existing);
      return existing;
    }
    const row: DeviceRecord = { id: randomUUID(), userId, token, platform, updatedAt: now };
    snapshot.devices.push(row);
    persist();
    mongoMirror.upsertDevice(row);
    return row;
  },
  unregisterDevice(userId: string, token: string): boolean {
    const before = snapshot.devices.length;
    snapshot.devices = snapshot.devices.filter((d) => !(d.userId === userId && d.token === token));
    if (snapshot.devices.length === before) return false;
    persist();
    mongoMirror.deleteDeviceByToken(token);
    return true;
  },
  /** Remember which Apple gateway accepted this installation so the next send doesn't guess. */
  setDeviceApnsEnv(token: string, apnsEnv: "sandbox" | "production"): void {
    const row = snapshot.devices.find((d) => d.token === token);
    if (!row || row.apnsEnv === apnsEnv) return;
    row.apnsEnv = apnsEnv;
    row.updatedAt = new Date().toISOString();
    persist();
    mongoMirror.upsertDevice(row);
  },
  /** Drop a token regardless of owner — used when APNs reports it as dead (410). */
  unregisterDeviceByToken(token: string): boolean {
    const before = snapshot.devices.length;
    snapshot.devices = snapshot.devices.filter((d) => d.token !== token);
    if (snapshot.devices.length === before) return false;
    persist();
    mongoMirror.deleteDeviceByToken(token);
    return true;
  },
};
