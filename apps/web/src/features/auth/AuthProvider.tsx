// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { AuthUser, LoginInput, RegisterInput } from "@gctp/shared/auth";
import * as api from "../../lib/api.js";
import {
  accountEpoch,
  assertSameEpoch,
  startAccountEpoch,
} from "../../lib/account-epoch.js";
import {
  clearAccountCopies,
  clearAccountSettings,
  hasAccountSettings,
  setSettingsOwner,
  settingsOwner,
} from "../../lib/local-data.js";

/** React Query key for the `GET /auth/me` session probe. */
export const AUTH_ME_QUERY_KEY = ["auth", "me"] as const;

// The last principal we saw, mirrored to localStorage. A cold *offline* launch
// (e.g. the installed PWA opened in the field) can't reach `/auth/me`; without a
// fallback the probe errors, the app treats the user as logged out, and the `/`
// guard bounces to a login that can't complete offline — trapping them before
// their cached tours (FR-W3). Storing the user's own identity on their own
// device matches the privacy posture already accepted for the saved-tour SW
// cache (ADR-0028). Cleared on a clean sign-out.
const CACHED_USER_KEY = "gctp:auth:last-user";

function readCachedUser(): AuthUser | null {
  try {
    const raw = localStorage.getItem(CACHED_USER_KEY);
    return raw ? (JSON.parse(raw) as AuthUser) : null;
  } catch {
    return null;
  }
}

function writeCachedUser(user: AuthUser | null): void {
  try {
    if (user) localStorage.setItem(CACHED_USER_KEY, JSON.stringify(user));
    else localStorage.removeItem(CACHED_USER_KEY);
  } catch {
    /* storage unavailable (private mode, quota) — best effort */
  }
}

const notMe = (query: { queryKey: readonly unknown[] }): boolean =>
  query.queryKey[0] !== AUTH_ME_QUERY_KEY[0];

export type AuthStatus = "pending" | "authenticated" | "unauthenticated";

export interface AuthContextValue {
  /** The signed-in principal, or null when anonymous. */
  user: AuthUser | null;
  /**
   * "pending" while the initial `/auth/me` probe is in flight, and while the
   * previous account's state is being reset: nothing with account data is
   * mounted then.
   */
  status: AuthStatus;
  isAuthenticated: boolean;
  login: (input: LoginInput) => Promise<void>;
  register: (input: RegisterInput, turnstileToken?: string) => Promise<void>;
  logout: () => Promise<void>;
  /** The server refused a call: the session is over. */
  sessionEnded: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/**
 * Auth context backed by `GET /auth/me` (auth design §12). The session cookie is
 * the source of truth; this query just mirrors it into React so routes and the
 * header can react to sign-in / sign-out without a page reload.
 *
 * Client state belongs to the signed-in account. Every answer about who that
 * is — sign-in, sign-up, sign-out, a refused call, a page load, another tab —
 * goes through `settle`, which resets that state before a different answer
 * becomes visible.
 */
export function AuthProvider({
  children,
}: {
  children: ReactNode;
}): JSX.Element {
  const qc = useQueryClient();
  const [resetting, setResetting] = useState(false);
  /** The account last settled on; undefined until the server first answered. */
  const settled = useRef<string | null | undefined>(undefined);
  /** One change at a time: each waits for the one before it. */
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  /** Settings from a version that didn't record whose they are. */
  const [unknownSettings] = useState(
    () =>
      settingsOwner() === null &&
      readCachedUser() === null &&
      hasAccountSettings(),
  );

  const settle = useCallback(
    (next: AuthUser | null, askedIn?: number): Promise<void> => {
      const run = async (): Promise<void> => {
        // Asked before the latest change: the answer is about the past.
        if (askedIn !== undefined) assertSameEpoch(askedIn);
        const owner = settingsOwner() ?? readCachedUser()?.id ?? null;
        // Now, not after the reset: deleting the account may wipe it meanwhile.
        if (owner !== null) setSettingsOwner(owner);
        const before = settled.current;
        const nextId = next?.id ?? null;
        const first = before === undefined;
        // The owner counts too: a page load with another account's session.
        const changed = first
          ? nextId === null || nextId !== owner
          : nextId !== before;
        if (changed) {
          // At once, not at React's next chance: what shows account data is
          // unmounted before its data goes. Signed out, nothing shows any.
          flushSync(() => {
            if (before !== null) setResetting(true);
            startAccountEpoch();
          });
          await qc.cancelQueries({ predicate: notMe });
          await clearAccountCopies();
          // Settings outlive a sign-out, but not a different account. `before`:
          // this tab may have stored some after another tab changed the owner.
          const theirs = owner === null ? unknownSettings : owner !== nextId;
          if (nextId !== null && (theirs || before))
            await clearAccountSettings();
          qc.removeQueries({ predicate: notMe });
          qc.getMutationCache().clear();
        }
        if (nextId !== null) setSettingsOwner(nextId);
        writeCachedUser(next);
        settled.current = nextId;
        qc.setQueryData(AUTH_ME_QUERY_KEY, next);
        setResetting(false);
      };
      const done = queue.current.then(run);
      queue.current = done.catch(() => {});
      return done;
    },
    [qc, unknownSettings],
  );

  const meQuery = useQuery({
    queryKey: AUTH_ME_QUERY_KEY,
    queryFn: async () => {
      const askedIn = accountEpoch();
      const user = await api.fetchMe();
      await settle(user, askedIn);
      return user;
    },
    // A clean "logged out" (null) is a valid answer, not a failure to retry.
    retry: false,
    staleTime: 5 * 60_000,
  });

  // Another tab signed out or in: ask the server who it is now.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === CACHED_USER_KEY)
        void qc.invalidateQueries({ queryKey: AUTH_ME_QUERY_KEY });
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [qc]);

  const login = useCallback(
    async (input: LoginInput) => settle(await api.login(input)),
    [settle],
  );

  const register = useCallback(
    async (input: RegisterInput, turnstileToken?: string) =>
      settle(await api.register(input, turnstileToken)),
    [settle],
  );

  const logout = useCallback(async () => {
    await api.logout();
    await settle(null);
  }, [settle]);

  const sessionEnded = useCallback(
    () =>
      settle(null, accountEpoch()).catch(() => {
        /* the account changed first, so this session was over already */
      }),
    [settle],
  );

  const value = useMemo<AuthContextValue>(() => {
    const liveUser = meQuery.data ?? null;
    // Offline + the probe errored before any answer this session (cold launch):
    // restore the last principal we saw rather than treating the failure as a
    // sign-out. Gate ONLY on `isError`, never on `online`: a clean 401 returns
    // `null` (not an error) so a genuine logout still becomes "unauthenticated",
    // while an errored probe keeps the cached user. Critically this must NOT
    // depend on `online` — otherwise the periodic `/api/health` probe flipping
    // online during a flaky startup would drop the fallback, flip status to
    // unauthenticated, bounce `/`→`/welcome`, and tear the map down mid-startup.
    const fallbackUser = meQuery.isError ? readCachedUser() : null;
    const user = resetting ? null : (liveUser ?? fallbackUser);
    const status: AuthStatus =
      meQuery.isPending || resetting
        ? "pending"
        : user
          ? "authenticated"
          : "unauthenticated";
    return {
      user,
      status,
      isAuthenticated: status === "authenticated",
      login,
      register,
      logout,
      sessionEnded,
    };
  }, [
    resetting,
    meQuery.data,
    meQuery.isPending,
    meQuery.isError,
    login,
    register,
    logout,
    sessionEnded,
  ]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within an AuthProvider");
  return ctx;
}
