/**
 * Meta, Google, and TikTok pixels for the public site. The Meta Pixel ID is
 * shipped with the site (index.html) and can be overridden with META_PIXEL_ID.
 * Google and TikTok still come from the server. The native app does not load
 * these; iOS sign-ups go through the Meta SDK instead.
 */

import { registerPlugin } from "@capacitor/core";
import { api } from "../api/http";
import { isNative } from "./platform";

/** COMMONS Website pixel. Public by design — it is in the page source. */
export const DEFAULT_META_PIXEL_ID = "1549893153826243";

type MetaEventsPlugin = {
  logCompleteRegistration: (opts?: { eventId?: string }) => Promise<void>;
};

const MetaEvents = registerPlugin<MetaEventsPlugin>("MetaEvents");

type PixelConfig = {
  metaPixelId: string | null;
  gaMeasurementId: string | null;
  tiktokPixelId: string | null;
};

const FIRED = "commons_pixel_signup_fired";

let started = false;
let ready = false;
let pendingSignup = false;
let pendingEventId: string | undefined;
let metaId: string | null = null;
let gaId: string | null = null;
let tiktokId: string | null = null;

function win(): Record<string, unknown> {
  return window as unknown as Record<string, unknown>;
}

function isMetaId(id: string): boolean {
  return /^[0-9]{5,20}$/.test(id);
}
function isGaId(id: string): boolean {
  return /^G-[A-Z0-9]+$/i.test(id);
}
function isTikTokId(id: string): boolean {
  return /^[A-Za-z0-9]{10,40}$/.test(id);
}

function loadScript(src: string): void {
  const script = document.createElement("script");
  script.async = true;
  script.src = src;
  document.head.appendChild(script);
}

function callPixel(name: "fbq" | "gtag" | "ttq", args: unknown[]): void {
  const fn = win()[name];
  if (typeof fn === "function") fn(...args);
}

function installMeta(id: string): void {
  const w = win();
  if (w.__commonsMetaInited === id) return;
  if (typeof w.fbq !== "function") {
    const queue: unknown[][] = [];
    const fbq = (...args: unknown[]) => {
      queue.push(args);
    };
    (fbq as unknown as { queue: unknown[][]; loaded: boolean }).queue = queue;
    (fbq as unknown as { loaded: boolean }).loaded = true;
    w.fbq = fbq;
    w._fbq = fbq;
  }
  loadScript("https://connect.facebook.net/en_US/fbevents.js");
  callPixel("fbq", ["init", id]);
  callPixel("fbq", ["track", "PageView"]);
  w.__commonsMetaInited = id;
}

function installGoogle(id: string): void {
  const w = win();
  const dataLayer = (Array.isArray(w.dataLayer) ? w.dataLayer : []) as unknown[];
  w.dataLayer = dataLayer;
  w.gtag = (...args: unknown[]) => {
    dataLayer.push(args);
  };
  callPixel("gtag", ["js", new Date()]);
  callPixel("gtag", ["config", id]);
  loadScript(`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(id)}`);
}

function installTikTok(id: string): void {
  const w = win();
  w.TiktokAnalyticsObject = "ttq";
  // The TikTok snippet queues calls on an array until events.js replaces it.
  const ttq = (Array.isArray(w.ttq) ? w.ttq : []) as unknown[] & Record<string, unknown>;
  w.ttq = ttq;
  const methods = ["page", "track", "identify", "instances", "debug", "on", "off", "once", "ready", "alias", "group", "enableCookie", "disableCookie"];
  ttq.methods = methods;
  ttq.setAndDefer = (target: Record<string, unknown>, method: string) => {
    target[method] = (...args: unknown[]) => {
      (target as unknown as { push: (entry: unknown[]) => void }).push([method, ...args]);
    };
  };
  const defer = ttq.setAndDefer as (target: Record<string, unknown>, method: string) => void;
  for (const method of methods) defer(ttq, method);
  ttq.load = (pixelId: string) => {
    loadScript(`https://analytics.tiktok.com/i18n/pixel/events.js?sdkid=${encodeURIComponent(pixelId)}&lib=ttq`);
  };
  (ttq.load as (pixelId: string) => void)(id);
  (ttq.page as () => void)();
}

/** The public site only. Railway preview URLs and localhost are not ours. */
export function isPublicPixelHost(): boolean {
  if (typeof window === "undefined") return false;
  const host = window.location.hostname;
  return host === "oncommons.co" || host === "www.oncommons.co";
}

function flushSignup(): void {
  if (!pendingSignup || !ready) return;
  pendingSignup = false;
  const eventId = pendingEventId;
  pendingEventId = undefined;
  if (metaId) {
    callPixel("fbq", [
      "track",
      "CompleteRegistration",
      {},
      eventId ? { eventID: eventId } : {},
    ]);
  }
  if (gaId) callPixel("gtag", ["event", "sign_up"]);
  if (tiktokId) {
    const pixel = win().ttq as { track?: (event: string) => void } | undefined;
    if (typeof pixel?.track === "function") pixel.track("CompleteRegistration");
  }
}

/** Load whatever pixels the server has configured. No-op inside the iOS app. */
export function installSignupPixels(): void {
  if (typeof window === "undefined" || isNative() || started) return;
  if (!isPublicPixelHost()) return;
  started = true;
  void api<PixelConfig>("/api/app/pixels")
    .then((config) => {
      const fromPage = win().__commonsMetaInited;
      const fromServer = config.metaPixelId && isMetaId(config.metaPixelId) ? config.metaPixelId : null;
      metaId =
        (typeof fromPage === "string" && isMetaId(fromPage) ? fromPage : null) ??
        fromServer ??
        DEFAULT_META_PIXEL_ID;
      gaId = config.gaMeasurementId && isGaId(config.gaMeasurementId) ? config.gaMeasurementId : null;
      tiktokId = config.tiktokPixelId && isTikTokId(config.tiktokPixelId) ? config.tiktokPixelId : null;
      if (metaId) installMeta(metaId);
      if (gaId) installGoogle(gaId);
      if (tiktokId) installTikTok(tiktokId);
    })
    .catch(() => {
      metaId = DEFAULT_META_PIXEL_ID;
      installMeta(metaId);
    })
    .finally(() => {
      ready = true;
      flushSignup();
    });
}

/** Another PageView after a client-side route change. The first one is the base pixel. */
export function trackPageView(): void {
  if (isNative() || !isPublicPixelHost()) return;
  callPixel("fbq", ["track", "PageView"]);
}

/** App Store badge / download button. No personal data. */
export function trackAppStoreClick(): void {
  if (isNative() || !isPublicPixelHost()) return;
  callPixel("fbq", ["track", "Lead", { content_name: "app_store_click" }]);
}

/**
 * Fire once when someone finishes signup (profile, age, and terms), not when
 * the phone code is accepted. Web uses the Pixel on oncommons.co. iOS uses
 * the Meta SDK. `eventId` matches the server Conversions API event.
 */
export function trackSignup(eventId?: string): void {
  if (!isNative() && !isPublicPixelHost()) return;
  try {
    if (sessionStorage.getItem(FIRED)) return;
    sessionStorage.setItem(FIRED, "1");
  } catch {
    /* ignore */
  }
  if (isNative()) {
    void MetaEvents.logCompleteRegistration(eventId ? { eventId } : undefined).catch(() => undefined);
    return;
  }
  pendingEventId = eventId;
  pendingSignup = true;
  flushSignup();
}
