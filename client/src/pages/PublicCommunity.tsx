import { useEffect, useState } from "react";
import { Navigate, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, parseApiError } from "../api/http";
import { useAuth } from "../context/AuthContext";
import { formatPhoneInput, isValidPhoneInput } from "../lib/format";
import { openInCommons } from "../lib/appStore";
import { LoadingScreen } from "../components/LoadingScreen";
import wordmark from "../assets/wordmark.png";

interface PublicCommunityDTO {
  id: string | null;
  slug: string;
  name: string;
  description: string;
  city: string | null;
  memberCount: number;
  coverImage: string | null;
  accessCode: string | null;
  available: boolean;
}

// Public page for a community QR or link (/c/<slug>). Same job as the plan
// page: show the real community, then number → onboarding with the code filled in.
export function PublicCommunityPage() {
  const { slug = "" } = useParams();
  const { user } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [community, setCommunity] = useState<PublicCommunityDTO | null>(null);
  const [missing, setMissing] = useState(false);
  const [coverFailed, setCoverFailed] = useState(false);
  const [phoneNumber, setPhoneNumber] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setCommunity(null);
    setMissing(false);
    setCoverFailed(false);
    api<PublicCommunityDTO>(`/api/communities/public/${encodeURIComponent(slug)}`, { credentials: "omit" })
      .then((row) => {
        if (!active) return;
        setCommunity(row);
        if (user?.onboardingComplete && row.accessCode) {
          void api("/api/auth/redeem-code", {
            method: "POST",
            body: JSON.stringify({ code: row.accessCode }),
          }).catch(() => undefined);
        }
      })
      .catch(() => active && setMissing(true));
    return () => {
      active = false;
    };
  }, [slug, user?.onboardingComplete]);

  async function join() {
    if (!community || !phoneNumber || busy) return;
    setBusy(true);
    setError(null);
    const code =
      searchParams.get("code")?.trim() ||
      community.accessCode ||
      (community.slug === "gather" ? "GATHER" : "");
    const fromGather = /gather/i.test(`${community.slug} ${searchParams.get("from") ?? ""} ${code}`);
    try {
      const result = await api<{ phoneNumber: string; smsConfigured: boolean; authMode?: "verify" | "dev" }>(
        "/api/auth/request-code",
        { method: "POST", body: JSON.stringify({ phoneNumber }) },
      );
      navigate("/onboarding", {
        state: {
          redirect: community.id ? `/communities/${community.id}` : `/c/${community.slug}`,
          phoneNumber: result.phoneNumber,
          authMode: result.authMode ?? (result.smsConfigured ? "verify" : "dev"),
          smsConfigured: result.smsConfigured,
          communityCode: code || undefined,
          heardPrefill: fromGather ? "Gather" : undefined,
        },
      });
    } catch (e) {
      setError(parseApiError(e));
      setBusy(false);
    }
  }

  if (missing) {
    return (
      <div className="public-event public-event--message">
        <img className="public-event-wordmark" src={wordmark} alt="Commons" />
        <p>This community isn't available.</p>
        <a className="btn-primary" href="/welcome">
          Explore Commons
        </a>
      </div>
    );
  }
  if (!community) return <LoadingScreen simple tagline="Loading the community…" />;
  if (user?.onboardingComplete && community.id) {
    return <Navigate to={`/communities/${community.id}`} replace />;
  }

  const showCover = Boolean(community.coverImage) && !coverFailed;

  return (
    <div className="public-event">
      <div className="public-event-card">
        <div className={`public-event-hero ${showCover ? "" : "public-event-hero--empty"}`}>
          {showCover ? (
            <img
              className="public-event-hero-img"
              src={community.coverImage ?? ""}
              alt=""
              referrerPolicy="no-referrer"
              onError={() => setCoverFailed(true)}
            />
          ) : null}
        </div>
        <div className="public-event-body">
          <div className="public-event-brand">
            <img className="public-event-wordmark" src={wordmark} alt="Commons" />
            <span className="public-event-invited">You're invited</span>
          </div>
          <h1 className="public-event-title">{community.name}</h1>
          {community.city ? <div className="public-event-meta">{community.city}</div> : null}
          {community.memberCount > 0 ? (
            <div className="public-event-meta">
              {community.memberCount} {community.memberCount === 1 ? "member" : "members"}
            </div>
          ) : null}
          {community.description ? <p className="public-event-meta">{community.description}</p> : null}
          {community.accessCode ? (
            <div className="public-event-attendance">Code {community.accessCode}</div>
          ) : null}
          {user?.onboardingComplete ? (
            <a className="btn-primary btn-block" href="/communities">
              Back to communities
            </a>
          ) : (
          <div className="public-event-join">
            <label className="public-event-join-label">Enter your number to join</label>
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
              {busy ? "Sending…" : "Join"}
            </button>
            <button type="button" className="public-event-open" onClick={() => openInCommons(`/c/${community.slug}${window.location.search}`)}>
              Open in COMMONS
            </button>
            <p className="onboarding-fineprint">Links open the app when it's installed. No app yet? We'll send you to the store.</p>
          </div>
          )}
        </div>
      </div>
    </div>
  );
}
