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
  addDeletedNote,
  assertSameEpoch,
  deletedAccounts,
  removeDeletedNote,
  startAccountEpoch,
} from "../../lib/account-epoch.js";
import {
  DELETED_KEY,
  LAST_USER_KEY,
  SESSION_OVER_KEY,
  readStored,
  setCurrentAccount,
  writeStored,
  type StoredKey,
} from "../../lib/account-storage.js";
import {
  clearAccountCopies,
  labelStoredData,
  removeAccountData,
  tellServiceWorker,
  timeLimit,
} from "../../lib/local-data.js";
import { keepSharedBatchesOf } from "../../lib/shared-files.js";

/** React Query key for the `GET /auth/me` session probe. */
export const AUTH_ME_QUERY_KEY = ["auth", "me"] as const;

// The last principal we saw, mirrored to localStorage. A cold *offline* launch
// (e.g. the installed PWA opened in the field) can't reach `/auth/me`; without a
// fallback the probe errors, the app treats the user as logged out, and the `/`
// guard bounces to a login that can't complete offline — trapping them before
// their cached tours (FR-W3). Storing the user's own identity on their own
// device matches the privacy posture already accepted for the saved-tour SW
// cache (ADR-0028). Cleared on a clean sign-out.
function readCachedUser(): AuthUser | null {
  try {
    const raw = readStored(LAST_USER_KEY);
    return raw ? (JSON.parse(raw) as AuthUser) : null;
  } catch {
    return null;
  }
}

function writeCachedUser(user: AuthUser | null): void {
  writeStored(LAST_USER_KEY, user && JSON.stringify(user));
}

/** A `storage` event in the other tabs; nothing stays stored. */
function tellTabs(key: StoredKey, value: string): void {
  writeStored(key, value);
  writeStored(key, null);
}

const storedLastId = (): string | null => readCachedUser()?.id ?? null;

/** The moment a question to the server was asked. */
interface Asked {
  epoch: number;
  /** The last user in storage at that moment. */
  last: string | null;
}

/** A check without an answer after this long counts as failed. */
const CHECK_TIMEOUT_MS = 15_000;

const notMe = (query: { queryKey: readonly unknown[] }): boolean =>
  query.queryKey[0] !== AUTH_ME_QUERY_KEY[0];

export type AuthStatus = "pending" | "authenticated" | "unauthenticated";

/**
 * The server said that the session is over; a sign-out is not that. "share"
 * when a shared file waited: it is gone, and the person shares it again.
 */
export type SessionOver = "ended" | "share";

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
  /** The session has ended, and the person hasn't read that yet. */
  sessionOver: SessionOver | null;
  /** The person read it, and went on. */
  sessionOverSeen: () => void;
  login: (input: LoginInput) => Promise<void>;
  register: (input: RegisterInput, turnstileToken?: string) => Promise<void>;
  logout: () => Promise<void>;
  /** The server refused a call: the session is over. */
  sessionEnded: () => Promise<void>;
  /** The account was deleted: nothing of it stays in this browser. */
  accountDeleted: () => Promise<void>;
  /**
   * The server doesn't know the account of this session any more. The next
   * visit ends the session and removes what is left of the account.
   */
  accountMissing: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/**
 * Auth context backed by `GET /auth/me` (auth design §12). The session cookie is
 * the source of truth; this query just mirrors it into React so routes and the
 * header can react to sign-in / sign-out without a page reload.
 *
 * Client state belongs to the signed-in account. Every answer about who that
 * is — sign-in, sign-up, sign-out, a refused call, a page load, another tab —
 * goes through `settle`, and without an answer through `followLastUser`. Both
 * change the account only with `workAs`, which resets that state before a
 * different account becomes visible.
 */
export function AuthProvider({
  children,
}: {
  children: ReactNode;
}): JSX.Element {
  const qc = useQueryClient();
  const [resetting, setResetting] = useState(false);
  const [sessionOver, setSessionOver] = useState<SessionOver | null>(null);
  /** A sign-out is under way: what the server refuses now is because of it. */
  const signingOut = useRef(false);
  /** The check that waits for its answer. */
  const check = useRef<AbortController | null>(null);
  /** The account this tab works as; undefined until it is first known. */
  const working = useRef<string | null | undefined>(undefined);
  /** The last user in storage when this tab last looked. */
  const seenLast = useRef<string | null>(null);
  /** One change at a time: each waits for the one before it. */
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const inTurn = useCallback(<T,>(run: () => Promise<T>): Promise<T> => {
    const done = queue.current.then(run);
    queue.current = done.catch(() => {});
    return done;
  }, []);

  /**
   * The only place where the account of this tab changes. Runs in turn.
   * `updatedAt`: when the server confirmed it. `alsoReset`: more to do before
   * the change is visible; it hears whether a shared file of the previous
   * account was still waiting.
   */
  const workAs = useCallback(
    async (
      next: AuthUser | null,
      updatedAt = Date.now(),
      alsoReset?: (fileLost: boolean) => Promise<void> | void,
    ): Promise<void> => {
      const soon = timeLimit();
      const before = working.current;
      const nextId = next?.id ?? null;
      const first = before === undefined;
      const last = storedLastId();
      if (first) await soon(labelStoredData(last));
      let fileLost = false;
      // The last user counts too: a page load with another account's session.
      const changed = first
        ? nextId === null || nextId !== last
        : nextId !== before;
      if (changed) {
        // At once, not at React's next chance: what shows account data is
        // unmounted before its data goes. Signed out, nothing shows any.
        flushSync(() => {
          if (before !== null) setResetting(true);
          startAccountEpoch();
          setCurrentAccount(null);
        });
        await qc.cancelQueries({ predicate: notMe });
        await soon(clearAccountCopies());
        fileLost =
          (await soon(keepSharedBatchesOf(nextId, before ?? last))) ?? false;
        qc.removeQueries({ predicate: notMe });
        qc.getMutationCache().clear();
      }
      await soon(Promise.resolve(alsoReset?.(fileLost)));
      await soon(tellServiceWorker(nextId));
      working.current = nextId;
      setCurrentAccount(nextId);
      qc.setQueryData(AUTH_ME_QUERY_KEY, next, { updatedAt });
      setResetting(false);
    },
    [qc],
  );

  /**
   * The server's answer about who is signed in. False when it can't be used,
   * because another tab changed the account after `asked`: ask again.
   */
  const settle = useCallback(
    (next: AuthUser | null, asked?: Asked): Promise<boolean> =>
      inTurn(async () => {
        if (asked) {
          // Asked before the latest change: the answer is about the past.
          assertSameEpoch(asked.epoch);
          const last = storedLastId();
          if (last !== asked.last && last !== (next?.id ?? null)) return false;
        }
        const before =
          working.current === undefined ? storedLastId() : working.current;
        await workAs(next, undefined, (fileLost) => {
          if (next) setSessionOver(null);
          // `asked`: the server says it. Nobody was signed in: nothing ended.
          else if (asked && before) {
            const over = fileLost ? "share" : "ended";
            setSessionOver(over);
            // Before they hear below that the last user is gone.
            tellTabs(SESSION_OVER_KEY, over);
          }
        });
        writeCachedUser(next);
        seenLast.current = storedLastId();
        return true;
      }),
    [inTurn, workAs],
  );

  /**
   * Without an answer from the server: go on as the last user. That is also how
   * a sign-out or sign-in in another tab reaches this one. When nobody changed
   * the last user, this changes nothing: a failed check signs nobody out.
   * `stored` is the service worker's stored answer, for a page that opens.
   */
  const followLastUser = useCallback(
    (stored: AuthUser | null = null): Promise<void> =>
      inTurn(async () => {
        const opening = working.current === undefined;
        const last = readCachedUser() ?? (opening ? stored : null);
        if (opening ? !last : storedLastId() === seenLast.current) return;
        // Not confirmed, so out of date from the start.
        await workAs(last, 1);
        seenLast.current = storedLastId();
      }),
    [inTurn, workAs],
  );

  /** Accounts that `removeDeleted` found; a session of one has to end. */
  const gone = useRef(new Set<string>());
  /**
   * Accounts that the server deleted while no page was there for the answer:
   * nothing of them stays in this browser, and it doesn't open as one of them.
   */
  const removeDeleted = useCallback(
    () =>
      inTurn(async () => {
        const remove = async () => {
          for (const id of await deletedAccounts()) {
            if (id === storedLastId()) {
              writeCachedUser(null);
              await clearAccountCopies();
            }
            await removeAccountData(id);
            tellTabs(DELETED_KEY, id);
            gone.current.add(id);
            await removeDeletedNote(id);
          }
        };
        // Cache Storage unavailable: nothing was noted either.
        await timeLimit()(remove());
      }),
    [inTurn],
  );

  /** How many checks in a row got no answer from the server. */
  const failed = useRef(0);
  const meQuery = useQuery({
    queryKey: AUTH_ME_QUERY_KEY,
    queryFn: async () => {
      const now = (): Asked => ({
        epoch: accountEpoch(),
        last: storedLastId(),
      });
      if (working.current === undefined) await removeDeleted();
      try {
        for (;;) {
          let asked = now();
          let user: AuthUser | null;
          const stop = (check.current = new AbortController());
          const first =
            working.current === undefined && (await api.fetchMe(stop.signal));
          if (first && !first.stored) user = first.user;
          else {
            // A stored answer opens the page, and only the server confirms it.
            if (first) await followLastUser(first.user);
            asked = now();
            const limit = setTimeout(() => stop.abort(), CHECK_TIMEOUT_MS);
            user = await api
              .fetchLiveMe(stop.signal)
              .finally(() => clearTimeout(limit));
          }
          if (user && gone.current.has(user.id)) {
            // A session that outlived its account.
            await api.logout();
            user = null;
          }
          if (!(await settle(user, asked))) continue;
          failed.current = 0;
          return user;
        }
      } catch (err) {
        failed.current += 1;
        await followLastUser();
        throw err;
      }
    },
    // A clean "logged out" (null) is a valid answer, not a failure to retry.
    retry: false,
    staleTime: 5 * 60_000,
    // Without an answer this tab goes on as the last user, so it keeps asking:
    // less and less often, and only while the page is visible.
    refetchInterval: ({ state }) =>
      state.status === "error" && state.data
        ? Math.min(5_000 * 2 ** (failed.current - 1), 60_000)
        : false,
  });

  /**
   * The answer to a check renews the session's cookies. One for the session
   * before must not arrive after a sign-in, so nobody waits for it any more.
   * Nor at a sign-out, when a refusal says nothing new.
   */
  const stopCheck = useCallback(() => check.current?.abort(), []);

  // Another tab signed out or in: follow it, and ask the server who it is now.
  useEffect(() => {
    const follow = async () => {
      // Not known yet who this tab works as: the check decides.
      if (working.current !== undefined) {
        stopCheck();
        await followLastUser();
      }
      await qc.invalidateQueries({ queryKey: AUTH_ME_QUERY_KEY });
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === DELETED_KEY && e.newValue) {
        const id = e.newValue;
        // After this tab let go of it, which may still store something.
        void followLastUser().then(() =>
          inTurn(() => timeLimit()(removeAccountData(id))),
        );
      }
      if (e.key === SESSION_OVER_KEY && e.newValue)
        setSessionOver(e.newValue as SessionOver);
      // Without a key the whole storage was emptied.
      if (e.key === LAST_USER_KEY || e.key === null) void follow();
    };
    // A page in the back/forward cache gets no storage events.
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) void follow();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [qc, followLastUser, inTurn, stopCheck]);

  const login = useCallback(
    async (input: LoginInput) => {
      stopCheck();
      await settle(await api.login(input));
    },
    [settle, stopCheck],
  );

  const register = useCallback(
    async (input: RegisterInput, turnstileToken?: string) => {
      stopCheck();
      await settle(await api.register(input, turnstileToken));
    },
    [settle, stopCheck],
  );

  const logout = useCallback(async () => {
    signingOut.current = true;
    stopCheck();
    try {
      await api.logout();
      await settle(null);
    } finally {
      signingOut.current = false;
    }
  }, [settle, stopCheck]);

  const sessionEnded = useCallback(async () => {
    if (signingOut.current) return;
    const asked = { epoch: accountEpoch(), last: seenLast.current };
    // Another tab changed the account first: this was about the session before.
    const used = await settle(null, asked).catch(() => true);
    if (!used) await qc.invalidateQueries({ queryKey: AUTH_ME_QUERY_KEY });
  }, [qc, settle]);

  const accountDeleted = useCallback(
    () =>
      inTurn(async () => {
        const id = working.current;
        // Before the page counts as signed out: it goes elsewhere then, and
        // may be closed.
        await workAs(null, undefined, async () => {
          if (id) await removeAccountData(id);
        });
        writeCachedUser(null);
        seenLast.current = null;
        if (id) tellTabs(DELETED_KEY, id);
      }),
    [inTurn, workAs],
  );

  const accountMissing = useCallback(async () => {
    const id = working.current;
    try {
      // The server answered about the session, which may be of an account this
      // tab doesn't know of yet. Nobody can sign in to a deleted account, so
      // when the session is this account's now, it was so then.
      if (!id || (await api.fetchLiveUserId()) !== id) return;
      await addDeletedNote(id);
    } catch {
      // Not certain, or not possible now: a next try gets the same answer.
    }
  }, []);

  const value = useMemo<AuthContextValue>(() => {
    // Never from `online` or from a failed check: `followLastUser` puts the last
    // user here when there was no answer yet (cold launch offline), and a
    // failed check keeps what is here. Only a clean 401 or another tab's
    // sign-out makes it null (ADR-0029).
    const user = resetting ? null : (meQuery.data ?? null);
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
      sessionOver,
      sessionOverSeen: () => setSessionOver(null),
      login,
      register,
      logout,
      sessionEnded,
      accountDeleted,
      accountMissing,
    };
  }, [
    resetting,
    sessionOver,
    meQuery.data,
    meQuery.isPending,
    login,
    register,
    logout,
    sessionEnded,
    accountDeleted,
    accountMissing,
  ]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within an AuthProvider");
  return ctx;
}
