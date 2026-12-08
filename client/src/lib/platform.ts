import { Capacitor } from "@capacitor/core";

export function isNative(): boolean {
  return Capacitor.isNativePlatform();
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

export function getPublicWebOrigin(): string {
  const fromEnv = import.meta.env.VITE_PUBLIC_WEB_ORIGIN;
  if (typeof fromEnv === "string" && fromEnv.length > 0) return fromEnv.replace(/\/$/, "");
  if (typeof window !== "undefined" && window.location?.origin && !isNative()) {
    return window.location.origin;
  }
  return "https://commons.app";
}
