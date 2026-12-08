import { Capacitor } from "@capacitor/core";

export function isNative(): boolean {
  return Capacitor.isNativePlatform();
}

/** Where this session is running. Sent once, when the account is created. */
export function clientPlatform(): "ios" | "android" | "web" {
  const platform = Capacitor.getPlatform();
  if (platform === "ios" || platform === "android") return platform;
  return "web";
}

/** Phone OS, including a mobile browser. Capacitor reports "web" there, so the UA is the fallback. */
export function deviceOs(): "ios" | "android" | "other" {
  const cap = Capacitor.getPlatform();
  if (cap === "android") return "android";
  if (cap === "ios") return "ios";
  if (typeof navigator === "undefined") return "other";
  const ua = navigator.userAgent || "";
  if (/Android/i.test(ua)) return "android";
  if (/iPhone|iPad|iPod/i.test(ua)) return "ios";
  return "other";
}

const PUBLIC_SITE = "https://www.oncommons.co";

/** A real public site, not the API host and not the app's localhost webview. */
function isPublicSite(url: string): boolean {
  try {
    const host = new URL(url.trim()).hostname;
    return host === "oncommons.co" || host === "www.oncommons.co";
  } catch {
    return false;
  }
}

/** Origin for links people send (plans, invites, profiles). Never the API host. */
export function getPublicWebOrigin(): string {
  const fromEnv = import.meta.env.VITE_PUBLIC_WEB_ORIGIN;
  if (typeof fromEnv === "string" && isPublicSite(fromEnv)) {
    return fromEnv.trim().replace(/\/$/, "");
  }
  // Desktop dev can share localhost links. The installed app is also served
  // from localhost (capacitor://localhost) — those links have to use the
  // public site or nobody else can open them.
  if (!isNative() && typeof window !== "undefined") {
    const host = window.location.hostname;
    if (host === "localhost" || host === "127.0.0.1") return window.location.origin;
  }
  return PUBLIC_SITE;
}
