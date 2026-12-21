import { App as CapacitorApp } from "@capacitor/app";
import { noteAppLanding } from "./attribution";
import { isNative } from "./platform";

type DeepLinkNavigate = (path: string, opts?: { replace?: boolean }) => void;

/** Latest router navigate. Updated on every listen call so route changes do not resubscribe. */
let navigateTo: DeepLinkNavigate = () => undefined;
/** Capacitor keeps lastURL for the whole process; read it only on the first listen. */
let launchUrlConsumed = false;
let listenerStarted = false;

function currentAppPath(): string {
  if (typeof window === "undefined") return "";
  return `${window.location.pathname}${window.location.search}${window.location.hash}`;
}

/**
 * Turns a deep-link URL (universal link like `https://www.oncommons.co/plans/xyz?invite=ABC`,
 * or a custom scheme like `commons://plans/xyz?invite=ABC`) into an in-app
 * route react-router can navigate to. Returns null for URLs we can't parse.
 */
export function pathFromDeepLinkUrl(raw: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  // http(s) universal links carry the route in pathname/search directly.
  if (parsed.protocol === "http:" || parsed.protocol === "https:") {
    const path = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    return path || "/";
  }
  // Custom schemes (e.g. commons://plans/xyz) put the first path segment in
  // `host` rather than `pathname` — stitch them back together.
  const host = parsed.host ? `/${parsed.host}` : "";
  const path = `${host}${parsed.pathname}${parsed.search}${parsed.hash}`;
  return path || "/";
}

function openDeepLink(raw: string, replace = false) {
  const path = pathFromDeepLinkUrl(raw);
  if (!path) return;
  noteAppLanding(path);
  if (currentAppPath() === path) return;
  navigateTo(path, replace ? { replace: true } : undefined);
}

/**
 * Wires up Capacitor's `appUrlOpen` (tapping a link while the app is running
 * or backgrounded) plus `getLaunchUrl` (cold start from a link) so a shared
 * plan link opens the app straight to that plan/invite instead of the feed.
 * No-ops on web — deep links there are just normal page loads.
 *
 * The listener stays mounted for the JS process. Re-running this on every
 * route change used to call `getLaunchUrl()` again; iOS still returns the
 * original universal link, which snapped the user back to that plan and made
 * footer taps look dead.
 */
export function listenForDeepLinks(navigate: DeepLinkNavigate): () => void {
  navigateTo = navigate;
  if (!isNative()) return () => undefined;
  if (listenerStarted) return () => undefined;
  listenerStarted = true;

  let cancelled = false;
  let removeListener: (() => void) | undefined;

  void CapacitorApp.addListener("appUrlOpen", (event) => {
    openDeepLink(event.url);
  }).then((handle) => {
    if (cancelled) {
      void handle.remove();
      return;
    }
    removeListener = () => {
      void handle.remove();
    };
  });

  if (!launchUrlConsumed) {
    launchUrlConsumed = true;
    void CapacitorApp.getLaunchUrl()
      .then((launch) => {
        if (!launch?.url) return;
        openDeepLink(launch.url, true);
      })
      .catch(() => undefined);
  }

  return () => {
    cancelled = true;
    removeListener?.();
    listenerStarted = false;
  };
}
