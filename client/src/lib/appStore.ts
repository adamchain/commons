import { deviceOs } from "./platform";

// Live App Store listing. VITE_APP_STORE_URL overrides this if it is set.
const LIVE_APP_STORE_URL =
  "https://apps.apple.com/us/app/commons-plans-communities/id6785627674#productRatings";

const PLAY_PACKAGE = "com.oncommons.mvp";

function envUrl(raw: unknown): string | null {
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null;
}

export const APP_STORE_URL: string =
  envUrl(import.meta.env.VITE_APP_STORE_URL) ?? LIVE_APP_STORE_URL;

export const PLAY_STORE_URL: string =
  envUrl(import.meta.env.VITE_PLAY_STORE_URL) ??
  `https://play.google.com/store/apps/details?id=${PLAY_PACKAGE}`;

export function downloadDestination(): { href: string; label: string } {
  if (deviceOs() === "android") {
    return { href: PLAY_STORE_URL, label: "Get it on Google Play" };
  }
  return { href: APP_STORE_URL, label: "Download for iPhone" };
}

/**
 * Open this path in the installed app. iPhone uses the commons:// scheme, then
 * the App Store. Android uses an intent that falls through to Play.
 */
export function openInCommons(path: string): void {
  const store = downloadDestination().href;
  const os = deviceOs();
  const clean = path.replace(/^\//, "");
  if (os === "android") {
    const fallback = encodeURIComponent(store);
    window.location.href = `intent://${clean}#Intent;scheme=commons;package=com.oncommons.mvp;S.browser_fallback_url=${fallback};end`;
    return;
  }
  if (os === "ios") {
    const started = Date.now();
    window.location.href = `commons://${clean}`;
    window.setTimeout(() => {
      if (document.visibilityState === "hidden") return;
      if (Date.now() - started < 2000) window.location.href = store;
    }, 1400);
    return;
  }
  window.location.href = store;
}

/** Update and download links. Android never falls through to the App Store. */
export function storeUrlForDevice(serverUrl?: string | null): string {
  if (deviceOs() === "android") {
    if (serverUrl && !/apple\.com|itunes/i.test(serverUrl)) return serverUrl;
    return PLAY_STORE_URL;
  }
  return serverUrl || APP_STORE_URL;
}
