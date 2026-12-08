import { deviceOs } from "./platform";

// Store destinations for the "get the app" prompt after web onboarding.
// iPhone uses VITE_APP_STORE_URL (unset until the App Store listing is live).
// Android must not fall through to that Apple link — it opens Google Play.
const PLAY_PACKAGE = "com.oncommons.mvp";

function envUrl(raw: unknown): string | null {
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null;
}

export const APP_STORE_URL: string | null = envUrl(import.meta.env.VITE_APP_STORE_URL);

export const PLAY_STORE_URL: string =
  envUrl(import.meta.env.VITE_PLAY_STORE_URL) ??
  `https://play.google.com/store/apps/details?id=${PLAY_PACKAGE}`;

export function downloadDestination(): { href: string | null; label: string; soon: string } {
  if (deviceOs() === "android") {
    return {
      href: PLAY_STORE_URL,
      label: "Get it on Google Play",
      soon: "Android app coming soon — we'll text you the link.",
    };
  }
  return {
    href: APP_STORE_URL,
    label: "Download for iPhone",
    soon: "iPhone app coming soon — we'll text you the link.",
  };
}
