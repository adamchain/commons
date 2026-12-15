import { useEffect, useRef, useState } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import type { CSSProperties, ReactNode } from "react";
import { ArrowLeft, Check, Coffee, Flame, MapPin, Star, Wine, type LucideIcon } from "lucide-react";
import { api, parseApiError } from "../api/http";
import { formatPhoneInput, isValidPhoneInput } from "../lib/format";
import { downloadDestination } from "../lib/appStore";
import { withoutMarkedDemoPlans } from "../lib/demoPlans";
import { setAuthToken } from "../api/authToken";
import { Avatar } from "../components/Avatar";
import { AvatarCropModal } from "../components/AvatarCropModal";
import { useAuth } from "../context/AuthContext";
import { fileToResizedDataUrl } from "../lib/imageResize";
import { pickPhotoNative } from "../lib/photoPicker";
import { clientPlatform, isNative } from "../lib/platform";
import { getCurrentCoords } from "../lib/geolocate";
import { signupAttributionPayload } from "../lib/attribution";
import { hasOnboardingPhoto, needsOnboarding, safePostAuthPath } from "../lib/onboarding";
import { trackAppStoreClick, trackSignup } from "../lib/pixels";
import { LoadingScreen } from "../components/LoadingScreen";
import { LegalContent } from "../components/LegalContent";
import { BottomSheet } from "../components/ui/BottomSheet";
import { WebAppPrompt } from "../components/WebAppPrompt";
import { Button } from "../components/ui/Button";
import { LEGAL_DOCS } from "../content/legal";
import wordmark from "../assets/wordmark.png";
import phillySkyline from "../assets/philly-skyline.jpg";
import { interestVisual } from "../lib/interestIcons";
import {
  ALL_INTERESTS,
  INTEREST_LABELS,
  AGE_RANGE_LABELS,
  ALL_AGE_RANGES,
  type AgeRange,
  type AvatarStyle,
  type InterestTag,
  type MeDTO,
  type PlanDTO,
} from "../types/shared";

const AGE_ERA_ICONS: Record<AgeRange, LucideIcon> = {
  "18_24": Flame,
  "25_35": Coffee,
  "35_50": Wine,
  "50_plus": Star,
};

// Mark welcome seen so back-navigation never re-shows it mid-session.
function welcomeSeenKey(userId: string): string {
  return `commons_welcome_seen_${userId}`;
}
function markWelcomeSeen(userId: string): void {
  if (typeof window !== "undefined") localStorage.setItem(welcomeSeenKey(userId), "1");
}

type Step =
  | "phone"
  | "code"
  | "admin_choice"
  | "location"
  | "interests"
  | "profile"
  | "age"
  | "survey"
  | "legal"
  | "welcome";

/**
 * Handoff from the public event page (PublicEventPage). When a logged-out
 * visitor enters their number on a shared plan link, we request the code there
 * and route into onboarding pre-advanced to the code step with a redirect back
 * to the event once setup finishes.
 */
interface OnboardingNavState {
  eventRef?: boolean;
  redirect?: string;
  phoneNumber?: string;
  authMode?: "verify" | "dev";
  smsConfigured?: boolean;
  communityCode?: string;
  heardPrefill?: string;
}

export function OnboardingPage() {
  const { user, refreshUser, setUser } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const nav = (location.state ?? null) as OnboardingNavState | null;
  // Event-referred signups bypass the invite-only launch gate and, on finish,
  // route back to the event they came from instead of the home feed.
  const redirectTo = safePostAuthPath(
    nav?.redirect && nav.redirect.startsWith("/") ? nav.redirect : "/",
  );
  const searchParams = new URLSearchParams(location.search);
  const communityCode = (nav?.communityCode || searchParams.get("code") || "").trim();
  const heardPrefill =
    nav?.heardPrefill || (/gather/i.test(communityCode) ? "Gather" : "");
  const [finishPath, setFinishPath] = useState(redirectTo);
  const [phoneNumber, setPhoneNumber] = useState(nav?.phoneNumber ?? "");
  const [countryCode, setCountryCode] = useState("1");
  /** E.164 number the code was actually sent to. The field stays the national number. */
  const [sentPhone, setSentPhone] = useState(nav?.phoneNumber ?? "");
  const [smsConfigured, setSmsConfigured] = useState<boolean | null>(nav?.smsConfigured ?? null);
  /** Set after requesting a code; drives code length rules (Verify vs local dev). */
  const [authMode, setAuthMode] = useState<"verify" | "dev" | null>(nav?.authMode ?? null);
  // Start on the code step when the public event page already sent the SMS.
  const [step, setStep] = useState<Step>(() =>
    nav?.phoneNumber ? "code" : pickInitial(user),
  );
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [codeHint, setCodeHint] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [holdAutofill, setHoldAutofill] = useState(() => Boolean(nav?.phoneNumber));
  const lastAutoSubmittedCode = useRef<string | null>(null);
  const verifyInFlight = useRef(false);
  const verified = useRef(false);
  const requestInFlight = useRef(false);
  const userEditedCode = useRef(false);
  const sendGen = useRef(0);
  const codeFilledAt = useRef(0);
  const hasSentCode = useRef(Boolean(nav?.phoneNumber));
  const armedInitial = useRef(false);

  // If a logged-in, already-onboarded user lands here, move them on (to the
  // event they came from, or home). Skip on the "welcome" step — that's the
  // one-time final screen, which navigates on its own.
  useEffect(() => {
    if (user && !needsOnboarding(user) && step !== "welcome")
      navigate(redirectTo, { replace: true });
  }, [user, step, redirectTo, navigate]);

  useEffect(() => {
    if (!user) return;
    if (step !== "phone" && step !== "code") return;
    if (user.canAccessAdmin && sessionStorage.getItem("commons_pending_admin_choice") === "1") {
      setStep("admin_choice");
      return;
    }
    setStep(pickInitial(user));
  }, [user, step]);

  useEffect(() => {
    if (countryCode !== "1") return;
    const formatted = formatPhoneInput(phoneNumber);
    if (formatted !== phoneNumber) {
      setPhoneNumber(formatted);
    }
  }, [phoneNumber, countryCode]);

  useEffect(() => {
    if (step !== "code" || busy || holdAutofill || verified.current) return;
    if (code.length !== 6) {
      lastAutoSubmittedCode.current = null;
      return;
    }
    if (lastAutoSubmittedCode.current === code) return;
    lastAutoSubmittedCode.current = code;
    void verifyCode();
  }, [step, code, busy, holdAutofill]);

  function armFreshCode() {
    const gen = ++sendGen.current;
    const started = Date.now();
    userEditedCode.current = false;
    lastAutoSubmittedCode.current = null;
    codeFilledAt.current = 0;
    setCode("");
    setHoldAutofill(true);
    // The keyboard can drop the previous text's code in immediately, and
    // checking that canceled code is what comes back as "expired." A real
    // text takes longer than this, so only clear a value that landed too fast.
    window.setTimeout(() => {
      if (sendGen.current !== gen) return;
      const filledAt = codeFilledAt.current;
      const stale = filledAt > 0 && filledAt - started < 400 && !userEditedCode.current;
      if (stale) {
        lastAutoSubmittedCode.current = null;
        codeFilledAt.current = 0;
        setCode("");
      }
      setHoldAutofill(false);
    }, 450);
  }

  useEffect(() => {
    if (armedInitial.current || !nav?.phoneNumber) return;
    armedInitial.current = true;
    armFreshCode();
  }, [nav?.phoneNumber]);

  async function requestCode() {
    if (requestInFlight.current) return;
    requestInFlight.current = true;
    setError(null);
    setBusy(true);
    try {
      const result = await api<{
        phoneNumber: string;
        smsConfigured: boolean;
        authMode?: "verify" | "dev";
        reused?: boolean;
      }>("/api/auth/request-code", {
        method: "POST",
        body: JSON.stringify({
          phoneNumber: step === "code" && sentPhone ? sentPhone : composePhone(countryCode, phoneNumber),
        }),
      });
      setSentPhone(result.phoneNumber);
      setSmsConfigured(result.smsConfigured);
      setAuthMode(result.authMode ?? (result.smsConfigured ? "verify" : "dev"));
      if (result.reused) {
        setCodeHint("Use the code in the text we already sent. Asking again would cancel it.");
      } else if (hasSentCode.current) {
        setCodeHint("Sent a new code. Use the latest text.");
        armFreshCode();
      } else {
        setCodeHint(null);
        armFreshCode();
      }
      hasSentCode.current = true;
      setStep("code");
    } catch (e) {
      setError(formatError(e));
    } finally {
      requestInFlight.current = false;
      setBusy(false);
    }
  }

  async function verifyCode() {
    if (verifyInFlight.current || verified.current) return;
    verifyInFlight.current = true;
    setError(null);
    setBusy(true);
    try {
      const result = await api<MeDTO & { token?: string }>("/api/auth/verify-code", {
        method: "POST",
        body: JSON.stringify({
          phoneNumber: sentPhone || phoneNumber,
          code,
          attribution: signupAttributionPayload(),
          platform: clientPlatform(),
        }),
      });
      verified.current = true;
      const { token, ...me } = result;
      if (token) await setAuthToken(token);
      setUser(me);
      if (me.canAccessAdmin) {
        sessionStorage.setItem("commons_pending_admin_choice", "1");
        setStep("admin_choice");
      } else {
        setStep(pickInitial(me));
      }
    } catch (e) {
      if (!verified.current) setError(formatError(e));
    } finally {
      verifyInFlight.current = false;
      setBusy(false);
    }
  }

  async function patchMe(
    patch: Partial<MeDTO> & {
      ageConfirmed?: boolean;
      location?: { lat: number; lng: number } | null;
      locationSharing?: false;
      signupSurveyAnswered?: boolean;
    },
  ) {
    const me = await api<MeDTO>("/api/auth/me", {
      method: "PATCH",
      body: JSON.stringify(patch),
    });
    setUser(me);
    return me;
  }

  if (step === "phone") {
    const phoneValid = isValidPhoneInput(composePhone(countryCode, phoneNumber));
    const digitsOnly = phoneNumber.replace(/\D/g, "");
    // Only flag a finished number. Showing this after the first few digits
    // reads as a failure while the person is still typing.
    const showInvalidPhone = digitsOnly.length >= (countryCode === "1" ? 10 : 6) && !phoneValid;
    return (
      <OnboardingShell
        landing
        title=""
        subtitle="A place for plans meant to be shared."
      >
        <WebAppPrompt />
        <div className="onboarding-phone-row">
          <label className="onboarding-country">
            <span aria-hidden="true">+</span>
            <input
              className="onboarding-country-input"
              type="text"
              inputMode="numeric"
              autoComplete="tel-country-code"
              maxLength={3}
              aria-label="Country code"
              value={countryCode}
              onChange={(e) => {
                const next = e.target.value.replace(/\D/g, "").slice(0, 3);
                setCountryCode(next);
                if (next !== "1") setPhoneNumber(phoneNumber.replace(/\D/g, ""));
                else setPhoneNumber(formatPhoneInput(phoneNumber));
                setError(null);
              }}
            />
          </label>
          <input
            className="onboarding-input"
            type="tel"
            inputMode="tel"
            autoComplete="tel-national"
            placeholder={countryCode === "1" ? "(555) 555-0100" : "Phone number"}
            value={phoneNumber}
            onChange={(e) => {
              const raw = e.target.value;
              setPhoneNumber(countryCode === "1" ? formatPhoneInput(raw) : raw.replace(/\D/g, "").slice(0, 14));
              setError(null);
            }}
          />
        </div>
        {showInvalidPhone && (
          <div className="onboarding-error">Enter a valid phone number.</div>
        )}
        {error && <div className="onboarding-error">{error}</div>}
        <button
          type="button"
          className="btn-primary btn-block"
          disabled={busy || !phoneValid}
          onClick={() => void requestCode()}
        >
          {busy ? "Sending…" : "Get started"}
        </button>
        <p className="onboarding-fineprint">
          {authMode === "dev" && import.meta.env.DEV
            ? "Local dev: the server prints the code in its terminal — check the API console."
            : smsConfigured === true || authMode === "verify"
              ? "You'll get a text with your verification code (Twilio Verify). Message rates may apply."
              : "We'll text a code."}
        </p>
      </OnboardingShell>
    );
  }
  if (step === "code") {
    return (
      <OnboardingShell title="Check your texts." subtitle={`Sent to ${formatPhoneInput(sentPhone) || sentPhone}`}>
        <input
          className="onboarding-input onboarding-input-code"
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={authMode === "dev" ? 6 : 10}
          placeholder={authMode === "dev" ? "123456" : "Code"}
          value={code}
          onKeyDown={() => {
            userEditedCode.current = true;
          }}
          onPaste={() => {
            userEditedCode.current = true;
          }}
          onChange={(e) => {
            const next = e.target.value.replace(/\D/g, "");
            codeFilledAt.current = next ? Date.now() : 0;
            setCode(next);
            if (error) setError(null);
          }}
        />
        {error && <div className="onboarding-error">{error}</div>}
        {codeHint && !error && <p className="onboarding-fineprint">{codeHint}</p>}
        {authMode === "dev" && import.meta.env.DEV && (
          <p className="onboarding-fineprint">Use the code from the server terminal (local dev).</p>
        )}
        <button
          type="button"
          className="btn-primary btn-block"
          disabled={
            busy ||
            holdAutofill ||
            (authMode === "dev" ? code.length !== 6 : code.length < 4 || code.length > 10)
          }
          onClick={() => void verifyCode()}
        >
          {busy ? "Verifying…" : "Verify"}
        </button>
        <button type="button" className="btn-link" disabled={busy} onClick={() => void requestCode()}>
          Resend code
        </button>
        <button className="btn-link" onClick={() => setStep("phone")} type="button">
          Wrong number?
        </button>
      </OnboardingShell>
    );
  }
  if (step === "admin_choice" && user?.canAccessAdmin) {
    return (
      <OnboardingShell title="Admin access" subtitle="You signed in with a number that can open the Commons admin dashboard.">
        <p className="onboarding-fineprint" style={{ textAlign: "center", marginBottom: "1rem" }}>
          Use <strong>Commons as a member</strong> for plans and chat, or <strong>Admin</strong> for metrics and user tools.
        </p>
        <button
          className="btn-primary btn-block"
          type="button"
          onClick={() => {
            sessionStorage.removeItem("commons_pending_admin_choice");
            setStep(pickInitial(user));
          }}
        >
          Continue as member
        </button>
        <button
          className="btn-secondary btn-block"
          type="button"
          style={{ marginTop: "0.75rem" }}
          onClick={() => {
            sessionStorage.removeItem("commons_pending_admin_choice");
            navigate("/admin", { replace: true });
          }}
        >
          Open admin dashboard
        </button>
      </OnboardingShell>
    );
  }
  if (!user) {
    return <LoadingScreen simple tagline="A place for plans meant to be shared." />;
  }
  if (step === "location") {
    return (
      <LocationStep
        onSave={async (shared) => {
          setStep("interests");
          try {
            if (shared) await patchMe({ location: shared });
            else await patchMe({ location: null });
          } catch {
            /* Interests can still load if the location save is slow or fails. */
          }
        }}
      />
    );
  }
  if (step === "interests") {
    return (
      <InterestsStep
        me={user}
        onSave={async (interests) => {
          await patchMe({ interests });
          setStep("profile");
        }}
        onBack={() => setStep("location")}
      />
    );
  }
  if (step === "profile") {
    return (
      <ProfileStep
        me={user}
        onSave={async (firstName, lastName, avatarSeed, avatarStyle, avatarPhotoDataUrl, avatarParams) => {
          await patchMe({
            firstName,
            lastName,
            avatarSeed,
            avatarStyle,
            avatarPhotoDataUrl: avatarPhotoDataUrl ?? undefined,
            avatarParams: avatarParams ?? undefined,
          });
          setStep("age");
        }}
        onPhoto={async (avatarPhotoDataUrl) => {
          const me = await api<MeDTO>("/api/auth/me", {
            method: "PATCH",
            body: JSON.stringify({ avatarPhotoDataUrl, avatarParams: null }),
          });
          setUser(me);
        }}
        onBack={() => setStep("interests")}
      />
    );
  }
  if (step === "age") {
    return (
      <AgeStep
        me={user}
        onSave={async (ageRange) => {
          await patchMe({ ageRange, ageConfirmed: true });
          setStep("survey");
        }}
        onBack={() => setStep("profile")}
      />
    );
  }
  if (step === "survey") {
    return (
      <HearAboutStep
        me={user}
        initialHeard={heardPrefill}
        onSave={async (heardAbout) => {
          await patchMe({
            heardAbout,
            signupSurveyAnswered: true,
          });
          setStep("legal");
        }}
        onBack={() => setStep("age")}
      />
    );
  }
  if (step === "legal") {
    return (
      <LegalConsentStep
        onBack={() => setStep("survey")}
        onAgree={async () => {
          // Terms, Privacy, and the community guidelines are all accepted on this
          // one screen now, so stamp every consent flag and finish onboarding in a
          // single request. termsAccepted/privacyAccepted/guidelinesAcknowledged are
          // server-side action flags (they stamp *AcceptedAt), not MeDTO fields.
          const eventId =
            typeof crypto !== "undefined" && "randomUUID" in crypto
              ? crypto.randomUUID()
              : `reg_${Date.now()}`;
          const ads = signupAttributionPayload();
          await api<MeDTO>("/api/auth/me", {
            method: "PATCH",
            body: JSON.stringify({
              termsAccepted: true,
              privacyAccepted: true,
              guidelinesAcknowledged: true,
              onboardingComplete: true,
              registrationEventId: eventId,
              metaFbp: ads?.fbp,
              metaFbc: ads?.fbc,
            }),
          });
          trackSignup(eventId);
          let next = redirectTo;
          if (communityCode) {
            try {
              const redeemed = await api<{ communityId?: string | null }>("/api/auth/redeem-code", {
                method: "POST",
                body: JSON.stringify({ code: communityCode }),
              });
              if (redeemed.communityId) next = `/communities/${redeemed.communityId}`;
            } catch {
              /* A bad code shouldn't block the rest of signup. */
            }
          }
          setFinishPath(next);
          // Set the step BEFORE refreshUser resolves so the completion guard
          // above sees "welcome" and doesn't redirect out from under it.
          const uid = user?.id;
          if (uid) {
            setStep("welcome");
            await refreshUser();
          } else {
            await refreshUser();
            navigate(next, { replace: true });
          }
        }}
      />
    );
  }
  if (step === "welcome") {
    if (!user) return null;
    return (
      <WelcomeStep
        user={user}
        redirectTo={finishPath}
        onContinue={() => {
          markWelcomeSeen(user.id);
          navigate(finishPath, { replace: true });
        }}
      />
    );
  }
  return null;
}

/**
 * The one final screen after onboarding: "You're in." plus, on web, the
 * App Store nudge. Previously a second "You're in." / "Get the app." screen
 * followed this one.
 */
function WelcomeStep({
  user,
  redirectTo,
  onContinue,
}: {
  user: MeDTO;
  redirectTo: string;
  onContinue: () => void;
}) {
  const [stat, setStat] = useState<string | null>(null);
  const goingToEvent = redirectTo.startsWith("/plans/");
  const nearYou = Boolean(user.location);
  const store = downloadDestination();

  useEffect(() => {
    void api<PlanDTO[]>("/api/plans")
      .then((plans) => {
        const live = withoutMarkedDemoPlans(plans);
        if (live.length > 0) setStat(`${live.length} plan${live.length === 1 ? "" : "s"} near you`);
      })
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="onboarding-location-hero onboarding-location-hero--welcome">
      <img src={phillySkyline} alt="" className="onboarding-location-hero-img" />
      <div className="onboarding-location-hero-gradient" aria-hidden="true" />
      <p className="onboarding-location-city">
        <MapPin size={12} strokeWidth={2.4} aria-hidden="true" />
        Philadelphia
      </p>
      <div className="onboarding-location-sheet">
        <img src={wordmark} alt="COMMONS" className="onboarding-brand-img" />
        <div className="welcome-hero">
          <h2 className="welcome-headline">You&apos;re in.</h2>
          <p className="welcome-body">
            Welcome to COMMONS — a city full of women who actually do things
            {nearYou ? " near you" : ""}.
          </p>
          {stat && <span className="welcome-stat-chip">{stat}</span>}
        </div>
        {isNative() ? (
          <button type="button" className="btn-primary btn-block" onClick={onContinue}>
            Explore the app
          </button>
        ) : (
          <div className="download-app">
            <a
              className="btn-primary btn-block"
              href={store.href}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => trackAppStoreClick()}
            >
              {store.label}
            </a>
            <button className="btn-link btn-block" type="button" onClick={onContinue}>
              {goingToEvent ? "Continue to the event on web →" : "Continue on the web →"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function pickInitial(user: MeDTO | null): Step {
  if (!user) return "phone";
  if (!needsOnboarding(user)) return "phone";
  const answeredLocation = Boolean(user.locationPromptAnsweredAt) || Boolean(user.location);
  const hoods =
    user.neighborhoodIds?.length ? user.neighborhoodIds : user.neighborhoodId ? [user.neighborhoodId] : [];
  if (!answeredLocation && hoods.length === 0) return "location";
  if (user.interests.length < 1) return "interests";
  // Photo is required — don't let Path B (cleared local data / partial server
  // profile) jump past "Put a face to your name" just because firstName exists.
  if (!user.firstName.trim() || !hasOnboardingPhoto(user)) return "profile";
  if (!user.ageConfirmedAt) return "age";
  if (!user.signupSurveyAnsweredAt) return "survey";
  // Terms, Privacy, and community-guidelines consent are all captured on the one
  // combined "legal" step, so any missing consent flag routes back to it.
  if (!user.termsAcceptedAt || !user.privacyAcceptedAt || !user.guidelinesAcknowledgedAt)
    return "legal";
  return "legal";
}

function formatError(e: unknown): string {
  const msg = parseApiError(e);
  if (msg === "Failed to fetch" || msg === "Load failed" || msg === "Network request failed") {
    return "Couldn't reach Commons. Check your connection and try again.";
  }
  return msg || "Something went wrong";
}

/** Country code plus the national number, as the server expects it. */
function composePhone(countryCode: string, national: string): string {
  const cc = countryCode.replace(/\D/g, "");
  const digits = national.replace(/\D/g, "");
  if (!cc || !digits) return "";
  return `+${cc}${digits}`;
}

/** Floating activity icons — same vocabulary as LoadingScreen to make sign-in feel continuous. */
const ONBOARDING_ICONS: Array<{
  key: string;
  top: string;
  left: string;
  size: number;
  delay: string;
  duration: string;
  rotate: string;
  svg: ReactNode;
}> = [
  {
    key: "coffee", top: "10%", left: "7%", size: 52, delay: "0s", duration: "5.5s", rotate: "-8deg",
    svg: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="M17 8h1a4 4 0 1 1 0 8h-1" /><path d="M3 8h14v9a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4Z" />
        <path d="M6 2v3" /><path d="M10 2v3" /><path d="M14 2v3" />
      </svg>
    ),
  },
  {
    key: "mountain", top: "18%", left: "82%", size: 64, delay: "0.6s", duration: "6.4s", rotate: "12deg",
    svg: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="m8 3 4 8 5-5 5 15H2L8 3z" />
      </svg>
    ),
  },
  {
    key: "music", top: "72%", left: "12%", size: 50, delay: "0.3s", duration: "5.2s", rotate: "-14deg",
    svg: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" />
      </svg>
    ),
  },
  {
    key: "pizza", top: "78%", left: "78%", size: 56, delay: "1.8s", duration: "6.8s", rotate: "16deg",
    svg: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="m2 16 20 6-6-20A20 20 0 0 0 2 16" /><path d="M5.71 17.11a17.04 17.04 0 0 1 11.4-11.4" />
      </svg>
    ),
  },
  {
    key: "pin", top: "44%", left: "90%", size: 38, delay: "1.4s", duration: "5.8s", rotate: "-6deg",
    svg: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" /><circle cx="12" cy="10" r="3" />
      </svg>
    ),
  },
  {
    key: "wine", top: "42%", left: "4%", size: 40, delay: "0.4s", duration: "5.4s", rotate: "10deg",
    svg: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="M8 22h8" /><path d="M12 11v11" /><path d="M19 3H5l1.4 7.5a6 6 0 0 0 11.2 0Z" />
      </svg>
    ),
  },
];

function OnboardingShell({
  title,
  subtitle,
  children,
  landing = false,
  onBack,
  compact = false,
}: {
  title: string;
  subtitle: string;
  children?: React.ReactNode;
  /** Login/phone-entry styling — floating icons + big wordmark, like LoadingScreen. */
  landing?: boolean;
  /** When provided, renders a back arrow to return to the previous step. */
  onBack?: () => void;
  /** Tighter top spacing for dense grids (e.g. interests). */
  compact?: boolean;
}) {
  return (
    <div className={`onboarding-shell ${landing ? "onboarding-shell--landing" : ""}`}>
      {landing && (
        <div className="loader-icons" aria-hidden="true">
          {ONBOARDING_ICONS.map((icon) => {
            const style: CSSProperties & { ["--rot"]?: string } = {
              top: icon.top,
              left: icon.left,
              width: icon.size,
              height: icon.size,
              animationDelay: icon.delay,
              animationDuration: icon.duration,
              ["--rot"]: icon.rotate,
            };
            return (
              <span key={icon.key} className="loader-icon" style={style}>
                {icon.svg}
              </span>
            );
          })}
        </div>
      )}
      <div
        className={`onboarding-card ${landing ? "onboarding-card--landing" : ""} ${
          onBack ? "onboarding-card--has-nav" : ""
        } ${compact ? "onboarding-card--compact" : ""}`}
      >
        {onBack && (
          <button type="button" className="onboarding-back" onClick={onBack} aria-label="Back">
            <ArrowLeft size={18} strokeWidth={2} aria-hidden="true" />
          </button>
        )}
        {landing ? (
          <h1 className="loader-wordmark">COMMONS</h1>
        ) : (
          <img src={wordmark} alt="COMMONS" className="onboarding-brand-img" />
        )}
        {title && <h2 className="onboarding-title">{title}</h2>}
        {subtitle && <p className="onboarding-subtitle">{subtitle}</p>}
        <div className="onboarding-body">{children}</div>
      </div>
    </div>
  );
}

function LocationStep({
  onSave,
  onBack,
}: {
  onSave: (shared: { lat: number; lng: number } | null) => Promise<void>;
  onBack?: () => void;
}) {
  const [phase, setPhase] = useState<"ask" | "asking" | "denied">("ask");
  const [error, setError] = useState<string | null>(null);

  async function shareLocation() {
    setPhase("asking");
    setError(null);
    const shared = await getCurrentCoords({ timeoutMs: 8000 });
    if (!shared) {
      setPhase("denied");
      return;
    }
    try {
      await onSave(shared);
    } catch (e) {
      setError(formatError(e));
      setPhase("ask");
    }
  }

  if (phase === "asking") {
    return <OnboardingShell title="Getting your location…" subtitle="" onBack={onBack} />;
  }

  return (
    <div className="onboarding-location-hero">
      <img src={phillySkyline} alt="" className="onboarding-location-hero-img" />
      <div className="onboarding-location-hero-gradient" aria-hidden="true" />
      {onBack && (
        <button type="button" className="onboarding-back onboarding-back--on-photo" onClick={onBack} aria-label="Back">
          <ArrowLeft size={18} strokeWidth={2} aria-hidden="true" />
        </button>
      )}
      <p className="onboarding-location-city">
        <MapPin size={12} strokeWidth={2.4} aria-hidden="true" />
        Philadelphia
      </p>
      <div className="onboarding-location-sheet">
        <img src={wordmark} alt="COMMONS" className="onboarding-brand-img" />
        <h2 className="onboarding-title">Share your location</h2>
        <p className="onboarding-subtitle">
          {phase === "denied"
            ? "We couldn't get your location. Plans within 15 miles show up first once you share it."
            : "Plans within 15 miles of you show up first."}
        </p>
        {error && <p className="error-text">{error}</p>}
        <button className="btn-primary btn-block" type="button" onClick={() => void shareLocation()}>
          {phase === "denied" ? "Try again" : "Allow location access"}
        </button>
        <button className="btn-link" type="button" onClick={() => void onSave(null)}>
          Continue without location
        </button>
      </div>
    </div>
  );
}

/**
 * Scroll-to-bottom consent gate for Terms and Privacy. Each document opens in a
 * modal; the agree chip stays disabled until both are read to the bottom.
 */
function LegalConsentStep({
  onAgree,
  onBack,
}: {
  onAgree: () => Promise<void>;
  onBack?: () => void;
}) {
  const [read, setRead] = useState<{ terms: boolean; privacy: boolean }>({
    terms: false,
    privacy: false,
  });
  const [openDoc, setOpenDoc] = useState<"terms" | "privacy" | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);

  const bothRead = read.terms && read.privacy;

  return (
    <OnboardingShell
      title="Before you join."
      subtitle="Read our community guidelines, Terms, and Privacy Policy."
      onBack={onBack}
    >
      <h3 className="guidelines-heading">Community guidelines</h3>
      <ul className="guidelines-list">
        <li>
          <span className="guidelines-icon" aria-hidden="true">🛡️</span>
          <div>
            <strong>Zero tolerance.</strong>
            <p>
              There is no tolerance for objectionable content or abusive users. Flag anything that
              feels off. Block anyone who crosses a line — they leave your feed immediately, and
              we review every report within 24 hours.
            </p>
          </div>
        </li>
        <li>
          <span className="guidelines-icon" aria-hidden="true">💛</span>
          <div>
            <strong>Built for women.</strong>
            <p>
              COMMONS is a women-forward community, built for finding your people and making real
              plans in the city.
            </p>
          </div>
        </li>
        <li>
          <span className="guidelines-icon" aria-hidden="true">🤝</span>
          <div>
            <strong>Show up kindly.</strong>
            <p>Respect the people you meet and the city you’re in. No harassment, hate, or bigotry.</p>
          </div>
        </li>
        <li>
          <span className="guidelines-icon" aria-hidden="true">📅</span>
          <div>
            <strong>Show up when you say you will.</strong>
            <p>If something comes up, drop out early — don’t ghost. Someone else might want your spot.</p>
          </div>
        </li>
        <li>
          <span className="guidelines-icon" aria-hidden="true">📍</span>
          <div>
            <strong>Keep it real.</strong>
            <p>Be yourself. Plans, photos, and profiles should reflect the actual you.</p>
          </div>
        </li>
        <li>
          <span className="guidelines-icon" aria-hidden="true">🛟</span>
          <div>
            <strong>Look out for each other.</strong>
            <p>Meet in public for first plans. Report anything that feels off. Be 18+ and keep it legal.</p>
          </div>
        </li>
        <li>
          <span className="guidelines-icon" aria-hidden="true">🏙️</span>
          <div>
            <strong>Love the city.</strong>
            <p>Support local spots, tip well, and leave places better than you found them.</p>
          </div>
        </li>
      </ul>

      <p className="legal-consent-intro">
        {bothRead
          ? "Both read — you’re good to go."
          : "You must read both documents before you can agree."}
      </p>
      <div className="legal-consent-openers">
        {(["terms", "privacy"] as const).map((slug) => (
          <button
            key={slug}
            type="button"
            className={`legal-consent-opener ${read[slug] ? "is-read" : ""}`}
            onClick={() => setOpenDoc(slug)}
          >
            {read[slug] && (
              <span className="legal-consent-tab-check" aria-hidden="true">
                ✓
              </span>
            )}
            {LEGAL_DOCS[slug].title}
            {!read[slug] && <span className="legal-consent-opener-hint">Read required</span>}
          </button>
        ))}
      </div>

      {!bothRead && (
        <p className="legal-consent-status">
          {read.terms
            ? "Now read the Privacy Policy."
            : read.privacy
              ? "Now read the Terms of Service."
              : "Open each, scroll to the bottom."}
        </p>
      )}

      <button
        type="button"
        className={`legal-agree-chip ${agreed ? "is-active" : ""}`}
        disabled={!bothRead}
        role="checkbox"
        aria-checked={agreed}
        onClick={() => {
          if (bothRead) setAgreed((v) => !v);
        }}
      >
        <span className="legal-agree-chip-check" aria-hidden="true">
          {agreed ? "✓" : ""}
        </span>
        <span>
          I have read and agree to the Commons Community Guidelines, Terms of Service, and Privacy
          Policy. I understand COMMONS has no tolerance for objectionable content or abusive users.
        </span>
      </button>

      <button
        type="button"
        className="btn-primary btn-block"
        disabled={busy || !bothRead || !agreed}
        onClick={async () => {
          setBusy(true);
          try {
            await onAgree();
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? "One sec…" : "Agree & continue"}
      </button>

      {openDoc && (
        <LegalDocModal
          doc={LEGAL_DOCS[openDoc]}
          onClose={() => setOpenDoc(null)}
          onReadComplete={() => setRead((r) => ({ ...r, [openDoc]: true }))}
        />
      )}
    </OnboardingShell>
  );
}

function LegalDocModal({
  doc,
  onClose,
  onReadComplete,
}: {
  doc: (typeof LEGAL_DOCS)[keyof typeof LEGAL_DOCS];
  onClose: () => void;
  onReadComplete: () => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [atBottom, setAtBottom] = useState(false);

  function markIfAtBottom() {
    const el = panelRef.current;
    if (!el) return;
    const bottom = el.scrollHeight - el.scrollTop <= el.clientHeight + 28;
    setAtBottom(bottom);
  }

  useEffect(() => {
    const el = panelRef.current;
    if (!el) return;
    el.scrollTop = 0;
    setAtBottom(false);
    const id = window.setTimeout(markIfAtBottom, 60);
    return () => window.clearTimeout(id);
  }, [doc.slug]);

  return (
    <BottomSheet onClose={onClose} labelledBy="legal-modal-title">
        <div className="legal-modal-header">
          <h3 id="legal-modal-title" className="legal-modal-title">{doc.title}</h3>
          <button type="button" className="legal-modal-close" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <div className="legal-modal-panel" ref={panelRef} onScroll={markIfAtBottom}>
          <LegalContent doc={doc} hideTitle />
          {!atBottom && <div className="legal-consent-scrollhint">Scroll to continue ↓</div>}
        </div>
        <div className="sheet-actions">
          <Button
            variant="primary"
            block
            disabled={!atBottom}
            onClick={() => {
              onReadComplete();
              onClose();
            }}
          >
            {atBottom ? "I've read this" : "Scroll to the bottom"}
          </Button>
        </div>
    </BottomSheet>
  );
}

function InterestsStep({ me, onSave, onBack }: { me: MeDTO; onSave: (interests: InterestTag[]) => Promise<void>; onBack?: () => void }) {
  const [picked, setPicked] = useState<InterestTag[]>(me.interests);
  const [busy, setBusy] = useState(false);

  function toggle(t: InterestTag) {
    if (picked.includes(t)) {
      setPicked(picked.filter((x) => x !== t));
    } else {
      setPicked([...picked, t]);
    }
  }

  return (
    <OnboardingShell title="What are you into?" subtitle="What you're into. The feed does the rest." onBack={onBack} compact>
      <div className="interest-grid">
        {ALL_INTERESTS.map((t) => {
          const isPicked = picked.includes(t);
          const { Icon, iconColor, tint } = interestVisual(t);
          return (
            <button
              key={t}
              type="button"
              className={`interest-tile ${isPicked ? "is-picked" : ""}`}
              onClick={() => toggle(t)}
            >
              {isPicked && <span className="interest-tile-dot" aria-hidden="true" />}
              <span
                className="interest-tile-icon"
                style={{ background: tint, color: iconColor }}
                aria-hidden="true"
              >
                <Icon size={20} strokeWidth={1.8} />
              </span>
              <span className="interest-label">{INTEREST_LABELS[t]}</span>
            </button>
          );
        })}
      </div>
      <button
        className="btn-primary btn-block"
        disabled={busy || picked.length < 1}
        onClick={async () => { setBusy(true); await onSave(picked); }}
      >
        Next · {picked.length} picked
      </button>
    </OnboardingShell>
  );
}

function ProfileStep({
  me,
  onSave,
  onPhoto,
  onBack,
}: {
  me: MeDTO;
  onSave: (
    firstName: string,
    lastName: string,
    seed: string,
    style: AvatarStyle,
    photoDataUrl: string | null,
    avatarParams: string | null,
  ) => Promise<void>;
  onPhoto?: (photoDataUrl: string) => Promise<void>;
  onBack?: () => void;
}) {
  const [firstName, setFirstName] = useState(me.firstName);
  const [lastName, setLastName] = useState(me.lastName ?? "");
  const [photo, setPhoto] = useState<string | null>(me.avatarPhotoDataUrl ?? null);
  const [avatarParams, setAvatarParams] = useState<string | null>(me.avatarParams ?? null);
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // Raw, uncropped image waiting on the crop+confirm step. Nothing is committed
  // to `photo` until the user confirms the crop.
  const [cropSrc, setCropSrc] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // A real photo is the only way to set a picture now; clear any legacy preset
  // avatar the moment one is chosen.
  function pickPhoto(dataUrl: string) {
    setPhoto(dataUrl);
    setAvatarParams(null);
  }

  // Tapping the circle opens the photo library. On native we get a data URL
  // straight back; on web we trigger the hidden file input. Either way the raw
  // image goes through the crop modal before it's locked in.
  async function openPhotoPicker() {
    if (isNative()) {
      try {
        const dataUrl = await pickPhotoNative({ maxPx: 1024, quality: 0.92 });
        if (dataUrl) setCropSrc(dataUrl);
      } catch {
        /* user canceled */
      }
    } else {
      fileInputRef.current?.click();
    }
  }

  const canContinue = Boolean(firstName.trim() && lastName.trim() && photo);

  return (
    <OnboardingShell title="Put a face to your name." subtitle="That's all we need." onBack={onBack}>
      <div className="profile-avatar-preview">
        <button
          type="button"
          className="profile-avatar-edit"
          onClick={() => void openPhotoPicker()}
          aria-label={photo ? "Change photo" : "Add a photo"}
        >
          {photo ? (
            <>
              <Avatar
                seed={me.avatarSeed}
                style={me.avatarStyle}
                photoDataUrl={photo}
                params={avatarParams ?? undefined}
                size="xl"
              />
              <span className="profile-avatar-camera" aria-hidden="true">
                <CameraIcon />
              </span>
            </>
          ) : (
            <span className="profile-avatar-empty" aria-hidden="true">
              <CameraIcon />
            </span>
          )}
        </button>
        <span className="profile-avatar-hint">{photo ? "Tap to change photo" : "Tap to add a photo"}</span>
        {/* Hidden web file input — opened via the circle button above. */}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          style={{ display: "none" }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            void fileToResizedDataUrl(f, 1024, 0.92).then(setCropSrc).catch(() => undefined);
            e.target.value = "";
          }}
        />
      </div>

      <input
        className="onboarding-input"
        placeholder="First name"
        value={firstName}
        onChange={(e) => setFirstName(e.target.value)}
      />
      <input
        className="onboarding-input"
        placeholder="Last name"
        value={lastName}
        onChange={(e) => setLastName(e.target.value)}
      />

      <button
        type="button"
        className="btn-primary btn-block"
        disabled={busy || !canContinue}
        onClick={async () => {
          setBusy(true);
          setSaveError(null);
          try {
            await onSave(firstName.trim(), lastName.trim(), me.avatarSeed, me.avatarStyle, photo, avatarParams);
          } catch (e) {
            setSaveError(formatError(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? "Saving…" : "Finish"}
      </button>
      {saveError && <p className="error-text">{saveError}</p>}
      {!canContinue && (
        <p className="onboarding-fineprint">
          {!firstName.trim() || !lastName.trim()
            ? "First and last, please."
            : "A real picture — not a placeholder."}
        </p>
      )}

      {cropSrc && (
        <AvatarCropModal
          src={cropSrc}
          onCancel={() => setCropSrc(null)}
          onConfirm={(dataUrl) => {
            pickPhoto(dataUrl);
            setCropSrc(null);
            void onPhoto?.(dataUrl);
          }}
        />
      )}
    </OnboardingShell>
  );
}

const HEAR_OPTIONS = [
  "Instagram",
  "TikTok",
  "Facebook",
  "A friend",
  "An event",
  "Gather",
  "A plan or community link",
  "Google",
  "Other",
] as const;

function HearAboutStep({
  me,
  initialHeard,
  onSave,
  onBack,
}: {
  me: MeDTO | null;
  initialHeard?: string;
  onSave: (heardAbout: string) => Promise<void>;
  onBack?: () => void;
}) {
  const [heard, setHeard] = useState(me?.heardAbout || initialHeard || "");
  const [other, setOther] = useState(() =>
    me?.heardAbout && !HEAR_OPTIONS.includes(me.heardAbout as (typeof HEAR_OPTIONS)[number])
      ? me.heardAbout
      : "",
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pickedOther = heard === "Other" || (heard !== "" && !HEAR_OPTIONS.includes(heard as (typeof HEAR_OPTIONS)[number]));
  const heardValue = heard === "Other" ? other.trim() : heard.trim();

  return (
    <OnboardingShell
      title="How did you hear about COMMONS?"
      subtitle="Required. It helps us see what's working."
      onBack={onBack}
    >
      <div className="hear-options">
        {HEAR_OPTIONS.map((option) => {
          const selected = option === "Other" ? pickedOther : heard === option;
          return (
            <button
              key={option}
              type="button"
              className={`hear-option ${selected ? "is-selected" : ""}`}
              onClick={() => {
                setHeard(option);
                setError(null);
              }}
              aria-pressed={selected}
            >
              {option}
            </button>
          );
        })}
      </div>
      {pickedOther && (
        <input
          className="onboarding-input"
          type="text"
          maxLength={80}
          placeholder="Where from?"
          value={other}
          onChange={(e) => setOther(e.target.value)}
        />
      )}
      {error && <div className="onboarding-error">{error}</div>}
      <button
        type="button"
        className="btn-primary btn-block"
        disabled={busy || !heardValue}
        onClick={async () => {
          if (!heardValue) {
            setError("Pick how you heard about Commons");
            return;
          }
          setBusy(true);
          setError(null);
          try {
            await onSave(heardValue);
          } catch (e) {
            setError(formatError(e));
            setBusy(false);
          }
        }}
      >
        {busy ? "Saving…" : "Continue"}
      </button>
    </OnboardingShell>
  );
}

function AgeStep({
  me,
  onSave,
  onBack,
}: {
  me: MeDTO;
  onSave: (ageRange: AgeRange) => Promise<void>;
  onBack?: () => void;
}) {
  const [confirmed, setConfirmed] = useState(Boolean(me.ageConfirmedAt));
  const [ageRange, setAgeRange] = useState<AgeRange | null>(me.ageRange ?? null);
  const [busy, setBusy] = useState(false);

  return (
    <OnboardingShell
      title="Quick age check."
      subtitle="COMMONS is for adults. Pick your era."
      onBack={onBack}
    >
      <div className="age-era-grid">
        {ALL_AGE_RANGES.map((r) => {
          const Icon = AGE_ERA_ICONS[r];
          const selected = ageRange === r;
          return (
            <button
              key={r}
              type="button"
              className={`age-era-tile ${selected ? "is-selected" : ""}`}
              onClick={() => setAgeRange(r)}
              aria-pressed={selected}
            >
              <Icon size={18} strokeWidth={1.8} aria-hidden="true" />
              <span className="age-era-label">{AGE_RANGE_LABELS[r]}</span>
            </button>
          );
        })}
      </div>

      <button
        type="button"
        className={`age-confirm-row ${confirmed ? "is-active" : ""}`}
        onClick={() => setConfirmed((v) => !v)}
        aria-pressed={confirmed}
      >
        <span className={`age-confirm-box ${confirmed ? "is-checked" : ""}`} aria-hidden="true">
          {confirmed && <Check size={11} strokeWidth={2.8} color="#fff" />}
        </span>
        <span>I confirm I am 18 years or older.</span>
      </button>

      <button
        type="button"
        className="btn-primary btn-block"
        disabled={busy || !confirmed || !ageRange}
        onClick={async () => {
          if (!ageRange) return;
          setBusy(true);
          try {
            await onSave(ageRange);
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? "Saving…" : "Continue"}
      </button>
    </OnboardingShell>
  );
}

function CameraIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
      <circle cx="12" cy="13" r="4" />
    </svg>
  );
}

