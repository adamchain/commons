import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { isNative } from "./platform";

const APP_ID = "6785627674";

/**
 * Safari's Smart App Banner. If a universal link opened Safari, OPEN on this
 * banner launches the installed app and turns universal links back on for
 * oncommons.co. app-argument carries the page the person was looking at.
 */
export function useSmartAppBanner(): void {
  const location = useLocation();
  useEffect(() => {
    if (isNative()) return;
    if (typeof document === "undefined") return;

    let meta = document.querySelector('meta[name="apple-itunes-app"]');
    if (!(meta instanceof HTMLMetaElement)) {
      meta = document.createElement("meta");
      meta.setAttribute("name", "apple-itunes-app");
      document.head.appendChild(meta);
    }
    meta.setAttribute("content", `app-id=${APP_ID}, app-argument=${window.location.href}`);
  }, [location.pathname, location.search, location.hash]);
}
