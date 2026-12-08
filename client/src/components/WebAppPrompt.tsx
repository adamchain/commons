import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import appStoreBadge from "../assets/app-store-badge.png";
import wordmark from "../assets/wordmark.png";
import { downloadDestination } from "../lib/appStore";
import { deviceOs, isNative } from "../lib/platform";
import { trackAppStoreClick } from "../lib/pixels";

const STORAGE_KEY = "commons.webAppPrompt.auth";

/**
 * Web-only gate on the phone sign-in screen. The App Store is the main
 * action. Continue in browser dismisses it for the rest of the session.
 */
export function WebAppPrompt() {
  const [open, setOpen] = useState(() => {
    if (isNative() || typeof sessionStorage === "undefined") return false;
    return sessionStorage.getItem(STORAGE_KEY) !== "1";
  });

  useEffect(() => {
    if (!open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [open]);

  if (!open) return null;

  const store = downloadDestination();
  const android = deviceOs() === "android";

  function continueInBrowser() {
    sessionStorage.setItem(STORAGE_KEY, "1");
    setOpen(false);
  }

  return createPortal(
    <div className="web-app-prompt" role="presentation">
      <div
        className="web-app-prompt-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="web-app-prompt-title"
      >
        <img className="web-app-prompt-mark" src={wordmark} alt="Commons" />
        <div className="web-app-prompt-body">
          <h2 id="web-app-prompt-title" className="web-app-prompt-title">
            {android ? "Get the Android app" : "Get the iPhone app"}
          </h2>
          <p className="web-app-prompt-copy">
            Plans, messages, and communities are built for the app.
          </p>
          {android ? (
            <a
              className="btn-primary btn-block"
              href={store.href}
              target="_blank"
              rel="noopener noreferrer"
            >
              {store.label}
            </a>
          ) : (
            <a
              className="web-app-prompt-store"
              href={store.href}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => trackAppStoreClick()}
            >
              <img src={appStoreBadge} alt="Download on the App Store" />
            </a>
          )}
        </div>
        <button type="button" className="web-app-prompt-continue" onClick={continueInBrowser}>
          Continue in browser
        </button>
      </div>
    </div>,
    document.body,
  );
}
