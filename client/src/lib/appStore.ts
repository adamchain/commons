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

/** Update and download links. Android never falls through to the App Store. */
export function storeUrlForDevice(serverUrl?: string | null): string {
  if (deviceOs() === "android") {
    if (serverUrl && !/apple\.com|itunes/i.test(serverUrl)) return serverUrl;
    return PLAY_STORE_URL;
  }
  return serverUrl || APP_STORE_URL;
}
