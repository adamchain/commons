import { useEffect, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Calendar, MapPin } from "lucide-react";
import { api, parseApiError } from "../api/http";
import {
  formatPhoneInput,
  formatPlanWhenLine,
  formatVenueAddressLine,
  formatVenueName,
  isValidPhoneInput,
  planHeadline,
} from "../lib/format";
import { openInCommons } from "../lib/appStore";
import { type PublicPlanDTO } from "../types/shared";
import { LoadingScreen } from "../components/LoadingScreen";
import { IdeaCoverFallback } from "../components/CoverThumb";
import wordmark from "../assets/wordmark.png";

// Public, unauthenticated landing for a shared plan link. Someone with COMMONS
// installed should open the app from the link itself. This page is the fallback
// when the link opened Safari: show the event, offer Open in COMMONS, and
// convert with number → onboarding → download the app.
export function PublicEventPage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  void searchParams; // retained for future query params

  const [plan, setPlan] = useState<PublicPlanDTO | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [coverFailed, setCoverFailed] = useState(false);
  const [askPhone, setAskPhone] = useState(false);
  const [phoneNumber, setPhoneNumber] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setPlan(null);
    setLoadError(false);
    setCoverFailed(false);
    api<PublicPlanDTO>(`/api/plans/${id}/public`, { credentials: "omit" })
      .then((p) => active && setPlan(p))
      .catch(() => active && setLoadError(true));
    return () => {
      active = false;
    };
  }, [id]);

  async function join() {
    if (!phoneNumber || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await api<{ phoneNumber: string; smsConfigured: boolean; authMode?: "verify" | "dev" }>(
        "/api/auth/request-code",
        { method: "POST", body: JSON.stringify({ phoneNumber }) },
      );
      navigate("/onboarding", {
        state: {
          eventRef: true,
          redirect: `/plans/${id}`,
          phoneNumber: result.phoneNumber,
          authMode: result.authMode ?? (result.smsConfigured ? "verify" : "dev"),
          smsConfigured: result.smsConfigured,
        },
      });
    } catch (e) {
      setError(parseApiError(e));
      setBusy(false);
    }
  }

  if (loadError) {
    return (
      <div className="public-event public-event--message">
        <img className="public-event-wordmark" src={wordmark} alt="Commons" />
        <p>This plan isn't available anymore.</p>
        <a className="btn-primary" href="/welcome">
          Explore Commons
        </a>
      </div>
    );
  }
  if (!plan) return <LoadingScreen simple tagline="Loading the plan…" />;

  const whenLine = plan.detailsHidden
    ? plan.dayLabel ||
      formatPlanWhenLine(plan.date, "", true, {
        isFlexibleDate: plan.isFlexibleDate,
        isThisWeek: plan.isThisWeek,
        isFlexibleLocation: true,
      })
    : formatPlanWhenLine(plan.date, plan.time, plan.isFlexibleTime, {
        isFlexibleDate: plan.isFlexibleDate,
        isThisWeek: plan.isThisWeek,
        isFlexibleLocation: plan.isFlexibleLocation,
      });
  const venue = plan.detailsHidden
    ? null
    : plan.isFlexibleLocation
      ? "Flexible"
      : formatVenueName(plan.locationName) || plan.locationName || null;
  const venueAddress =
    !plan.detailsHidden && !plan.isFlexibleLocation
      ? formatVenueAddressLine(plan.locationName, plan.locationAddress)
      : "";
  const showCover = Boolean(plan.coverImage) && !coverFailed;

  const goingLabel = `${plan.goingCount} going`;

  return (
    <div className="public-event">
      <div className="public-event-frame">
        <header className="public-event-top">
          <img className="public-event-wordmark" src={wordmark} alt="Commons" />
          <button type="button" className="public-event-app" onClick={() => openInCommons(`/plans/${plan.id}`)}>
            Open in COMMONS
          </button>
        </header>

        <article className="public-event-card">
          <div className={`public-event-hero ${showCover ? "" : "public-event-hero--empty"}`}>
            {showCover ? (
              <img
                className="public-event-hero-img"
                src={plan.coverImage}
                alt=""
                referrerPolicy="no-referrer"
                onError={() => setCoverFailed(true)}
              />
            ) : (
              <IdeaCoverFallback seed={plan.id} />
            )}
          </div>

          <div className="public-event-body">
            {plan.communityName ? <span className="public-event-community">{plan.communityName}</span> : null}
            <h1 className="public-event-title">{planHeadline(plan.title)}</h1>
            <div className="public-event-line">
              <Calendar size={16} strokeWidth={1.8} aria-hidden="true" />
              <span>{whenLine}</span>
            </div>
            {venue ? (
              <div className="public-event-line public-event-line--place">
                <MapPin size={16} strokeWidth={1.8} aria-hidden="true" />
                <span>
                  <span className="public-event-venue">{venue}</span>
                  {venueAddress ? <span className="public-event-address">{venueAddress}</span> : null}
                </span>
              </div>
            ) : null}
            <div className="public-event-people">
              <span className="public-event-avatars" aria-hidden="true">
                <span />
                <span />
                <span />
              </span>
              <span>
                Hosted by {plan.hostFirstName} · {goingLabel}
              </span>
            </div>
            {plan.description ? <p className="public-event-desc">{plan.description}</p> : null}
            {plan.cancelled ? <div className="public-event-cancelled">This plan was cancelled by the host.</div> : null}
          </div>
        </article>

        {!plan.cancelled && (
          <div className="public-event-join">
            {askPhone ? (
              <>
                <label className="public-event-join-label">Enter your number to RSVP</label>
                <input
                  className="onboarding-input"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  placeholder="(555) 555-0100"
                  value={phoneNumber}
                  onChange={(e) => setPhoneNumber(formatPhoneInput(e.target.value))}
                  onKeyDown={(e) => e.key === "Enter" && join()}
                />
                {error && <div className="onboarding-error">{error}</div>}
                <button className="btn-primary btn-block" disabled={busy || !isValidPhoneInput(phoneNumber)} onClick={join}>
                  {busy ? "Sending…" : "Join this plan"}
                </button>
              </>
            ) : (
              <button type="button" className="btn-primary btn-block" onClick={() => setAskPhone(true)}>
                Join this plan
              </button>
            )}
          </div>
        )}

        <p className="public-event-foot">
          Links open the app when it's installed. COMMONS is a plans and communities app for women in Philly. Free on iPhone and web.
        </p>
      </div>
    </div>
  );
}
