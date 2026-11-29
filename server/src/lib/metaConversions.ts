/**
 * Meta Conversions API. The browser pixel misses people who block it.
 * This sends the same CompleteRegistration from the server, with a shared
 * event id so Meta counts the signup once when both arrive.
 *
 * Stays quiet until META_CAPI_ACCESS_TOKEN is set. Test sites (localhost,
 * Railway preview URLs, anything that is not oncommons.co) are skipped so
 * they do not show up as extra domains.
 */

import { createHash } from "node:crypto";

const PIXEL_ID = () => process.env.META_PIXEL_ID?.trim() || "1549893153826243";

export type RegistrationAds = {
  eventId: string;
  platform: "web" | "ios" | "android" | null;
  phoneNumber: string;
  userId: string;
  origin?: string;
  ip?: string;
  userAgent?: string;
  fbp?: string;
  fbc?: string;
  sourceUrl?: string;
};

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function hashPhone(phone: string): string | null {
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 8) return null;
  return sha256(digits);
}

/** www.oncommons.co and oncommons.co. App schemes are not websites. */
export function isPublicWebOrigin(origin: string | undefined): boolean {
  if (!origin) return false;
  try {
    const url = new URL(origin);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    const host = url.hostname.toLowerCase();
    return host === "oncommons.co" || host === "www.oncommons.co";
  } catch {
    return false;
  }
}

/** Any other http(s) host: localhost, a Railway URL, a preview. */
export function isNonPublicWebOrigin(origin: string | undefined): boolean {
  if (!origin) return false;
  try {
    const url = new URL(origin);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    return !isPublicWebOrigin(origin);
  } catch {
    return false;
  }
}

export function capiConfigured(): boolean {
  return Boolean(process.env.META_CAPI_ACCESS_TOKEN?.trim());
}

export async function sendCompleteRegistration(ads: RegistrationAds): Promise<void> {
  const token = process.env.META_CAPI_ACCESS_TOKEN?.trim();
  if (!token || !/^[0-9]{5,20}$/.test(PIXEL_ID())) return;
  if (isNonPublicWebOrigin(ads.origin)) return;

  const phone = hashPhone(ads.phoneNumber);
  const userData: Record<string, unknown> = {
    external_id: [sha256(ads.userId)],
  };
  if (phone) userData.ph = [phone];
  if (ads.ip && ads.ip !== "127.0.0.1" && ads.ip !== "::1") userData.client_ip_address = ads.ip;
  if (ads.userAgent) userData.client_user_agent = ads.userAgent.slice(0, 512);
  if (ads.fbp) userData.fbp = ads.fbp;
  if (ads.fbc) userData.fbc = ads.fbc;

  const fromWebsite = isPublicWebOrigin(ads.origin);
  const event: Record<string, unknown> = {
    event_name: "CompleteRegistration",
    event_time: Math.floor(Date.now() / 1000),
    event_id: ads.eventId,
    action_source: fromWebsite ? "website" : "other",
    user_data: userData,
  };
  if (fromWebsite) {
    event.event_source_url = "https://www.oncommons.co/onboarding";
  }

  const url = `https://graph.facebook.com/v21.0/${PIXEL_ID()}/events?access_token=${encodeURIComponent(token)}`;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data: [event] }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      console.error("[meta] conversions api failed", res.status);
    }
  } catch (err) {
    console.error("[meta] conversions api unreachable", err instanceof Error ? err.message : "");
  }
}
