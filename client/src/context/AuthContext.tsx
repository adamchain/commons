import { createContext, useContext, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { api, isAuthFailure } from "../api/http";
import { prefetchFeedPlans } from "../lib/feedPrefetch";
import { ensurePushRegistered } from "../lib/push";
import type { MeDTO } from "../types/shared";

interface AuthContextValue {
  user: MeDTO | null;
  loading: boolean;
  refreshUser: () => Promise<void>;
  setUser: (user: MeDTO | null) => void;
}

const AuthContext = createContext<AuthContextValue>({
  user: null,
  loading: true,
  refreshUser: async () => undefined,
  setUser: () => undefined,
});

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<MeDTO | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshUser = async () => {
    try {
      const me = await api<MeDTO>("/api/auth/me");
      setUser(me);
      void ensurePushRegistered();
    } catch (err) {
      // Only clear the session on a real auth failure (401). Transient errors
      // like a 503 during server boot must not log the user out — their token
      // is still valid and the server will be ready within ~50 seconds.
      if (isAuthFailure(err)) setUser(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    // Same moment as the session check, so the home feed is usually ready
    // when the splash comes down instead of starting a second wait.
    prefetchFeedPlans();
    void refreshUser();
  }, []);

  useEffect(() => {
    const onExpired = () => {
      setUser(null);
      setLoading(false);
    };
    window.addEventListener("commons:session-expired", onExpired);
    return () => window.removeEventListener("commons:session-expired", onExpired);
  }, []);

  const value = useMemo(() => ({ user, loading, refreshUser, setUser }), [user, loading]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  return useContext(AuthContext);
}
