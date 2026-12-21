import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { Bell, Search, Settings } from "lucide-react";
import wordmark from "../assets/wordmark.png";
import { api } from "../api/http";
import { Avatar } from "./Avatar";
import { useAuth } from "../context/AuthContext";
import type { NotificationDTO } from "../types/shared";

/**
 * AppHeader — wordmark left, Bell, settings, and your photo right.
 * Padding 16h / 14 top / 10 bottom; icons 18px stroke 1.6 muted; gap 14px.
 * Hairline rule below (margin 0 20px).
 */
export function TopBar() {
  const { pathname } = useLocation();
  const { user } = useAuth(); // still needed for otherProfile check
  const [hasUnread, setHasUnread] = useState(false);

  // Other-user profiles own their chrome (back + •••). Hide even before `user`
  // hydrates — otherwise the wordmark/bell cover those controls for a beat
  // (and on some loads, for the whole visit).
  const otherProfile = /^\/profile\/([^/]+)$/.exec(pathname);
  const isOtherUserProfile = Boolean(otherProfile && otherProfile[1] !== user?.id);

  const hide =
    pathname === "/new" ||
    pathname.startsWith("/welcome") ||
    pathname.startsWith("/legal") ||
    pathname.startsWith("/onboarding") ||
    pathname.startsWith("/login") ||
    pathname.startsWith("/admin") ||
    pathname === "/plans/new" ||
    pathname === "/communities/new" ||
    pathname.startsWith("/settings") ||
    pathname.startsWith("/forums/") ||
    pathname.startsWith("/notifications") ||
    pathname.startsWith("/search") ||
    /^\/plans\/[^/]+(\/chat)?$/.test(pathname) ||
    /^\/plans\/[^/]+\/edit$/.test(pathname) ||
    /^\/communities\/[^/]+(\/.*)?$/.test(pathname) ||
    /^\/dm\/[^/]+$/.test(pathname) ||
    /^\/chats\/[^/]+$/.test(pathname) ||
    pathname === "/helpchat" ||
    isOtherUserProfile;

  useEffect(() => {
    if (!user || hide) {
      setHasUnread(false);
      return;
    }
    let cancelled = false;
    const load = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      void api<{ notifications: NotificationDTO[] }>("/api/notifications")
        .then((r) => {
          if (!cancelled) setHasUnread(r.notifications.some((n) => n.readAt === null));
        })
        .catch(() => undefined);
    };
    load();
    const t = setInterval(load, 60000);
    const onVisible = () => {
      if (!document.hidden) load();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("commons:notifications-changed", load);
    return () => {
      cancelled = true;
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("commons:notifications-changed", load);
    };
  }, [user?.id, pathname, hide]);

  if (hide) return null;

  return (
    <header className={`top-bar${pathname === "/" ? " top-bar--home" : ""}`} aria-label="Top navigation">
      <Link
        to="/"
        className="top-bar-brand"
        aria-label="Commons home"
        onClick={(e) => {
          if (pathname === "/") {
            e.preventDefault();
            window.dispatchEvent(new CustomEvent("commons:home-refresh"));
          }
        }}
      >
        <img src={wordmark} alt="COMMONS" className="top-bar-brand-img" />
      </Link>
      <div className="top-bar-actions">
        <Link to="/search" className="top-bar-icon-btn" aria-label="Search events">
          <Search size={22} strokeWidth={1.7} />
        </Link>
        <Link
          to="/notifications"
          className="top-bar-icon-btn"
          aria-label={hasUnread ? "Notifications, unread" : "Notifications"}
        >
          <Bell size={22} strokeWidth={1.7} />
          {hasUnread && <span className="top-bar-bell-dot" aria-hidden="true" />}
        </Link>
        <Link to="/settings" className="top-bar-icon-btn" aria-label="Settings">
          <Settings size={22} strokeWidth={1.7} />
        </Link>
        {user && (
          <Link
            to={`/profile/${user.id}`}
            className="top-bar-icon-btn top-bar-icon-btn--avatar"
            aria-label="Your profile"
          >
            <Avatar
              seed={user.avatarSeed}
              style={user.avatarStyle}
              photoDataUrl={user.avatarPhotoDataUrl}
              params={user.avatarParams}
              name={user.firstName || undefined}
              size="sm"
            />
          </Link>
        )}
      </div>
      {pathname === "/" ? null : <div className="top-bar-rule" aria-hidden="true" />}
    </header>
  );
}
