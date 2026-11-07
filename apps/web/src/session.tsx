// Who is logged in (D-038). On boot: GET /api/me, then the browser time zone
// once per tab, then back to the protected page requested before the login.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { navigate } from "wouter/use-browser-location";
import {
  getMe,
  isApiError,
  logout as apiLogout,
  putTimeZone,
  type User,
} from "./api";
import { takeReturnTo } from "./return-to";

export type SessionState =
  | { status: "loading" }
  | { status: "anon" }
  | { status: "error" }
  | { status: "user"; user: User };

type SessionValue = {
  session: SessionState;
  logout: () => Promise<void>;
  // The session is no longer valid (an API call answered 401): back to the
  // logged-out state, so protected pages show the login gate again.
  expire: () => void;
};

const SessionContext = createContext<SessionValue | null>(null);

const TZ_SYNCED_PREFIX = "tz-synced:";

function browserTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

// PUT /api/me with the browser zone, once per tab and user. The key is set
// before the request, so a second boot in the same tab does not send again.
function syncTimeZoneOnce(userId: string): void {
  const key = `${TZ_SYNCED_PREFIX}${userId}`;
  const timezone = browserTimeZone();
  if (timezone === undefined || sessionStorage.getItem(key) !== null) {
    return;
  }
  sessionStorage.setItem(key, "1");
  putTimeZone(timezone).catch(() => {
    // Try again on the next boot of the tab.
    sessionStorage.removeItem(key);
  });
}

// After the login the Worker redirects to "/": open the saved page instead.
function resumeReturnTo(): void {
  const target = takeReturnTo();
  if (target !== null && window.location.pathname === "/") {
    navigate(target, { replace: true });
  }
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<SessionState>({ status: "loading" });

  useEffect(() => {
    let active = true;
    getMe().then(
      (user) => {
        if (!active) {
          return;
        }
        if (user === null) {
          setSession({ status: "anon" });
          return;
        }
        syncTimeZoneOnce(user.id);
        resumeReturnTo();
        setSession({ status: "user", user });
      },
      () => {
        if (active) {
          setSession({ status: "error" });
        }
      },
    );
    return () => {
      active = false;
    };
  }, []);

  const logout = useCallback(async () => {
    await apiLogout();
    setSession({ status: "anon" });
    navigate("/");
  }, []);

  const expire = useCallback(() => {
    setSession({ status: "anon" });
  }, []);

  const value = useMemo(
    () => ({ session, logout, expire }),
    [session, logout, expire],
  );
  return (
    <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
  );
}

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (value === null) {
    throw new Error("useSession outside SessionProvider");
  }
  return value;
}

// Calls expire() when `error` is a 401 of the API. Returns true in that case,
// so the caller can skip its own error message.
export function useExpireOnUnauthorized(): (error: unknown) => boolean {
  const { expire } = useSession();
  return useCallback(
    (error: unknown) => {
      if (isApiError(error, 401)) {
        expire();
        return true;
      }
      return false;
    },
    [expire],
  );
}

// For data loaded by a page: expire the session on a 401.
export function useExpireOnLoadError(error: unknown): void {
  const expireOn401 = useExpireOnUnauthorized();
  useEffect(() => {
    if (error !== undefined) {
      expireOn401(error);
    }
  }, [error, expireOn401]);
}
