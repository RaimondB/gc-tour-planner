// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type JSX,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { cachesChanged } from "../../lib/refresh.js";
import { useAuth } from "../auth/AuthProvider.js";
import { useFoundSource } from "../auth/use-profile.js";
import { useOnline } from "../shell/ConnectivityProvider.js";
import { EMPTY_FINDS, FindList, type FindsState } from "./find-list.js";

const RETRY_MS = 60_000;

export interface Finds extends Omit<FindsState, "busy"> {
  /** Mark a cache as found, or take that back. */
  mark: (cacheId: number, found: boolean) => void;
  /** Finds were put on the list outside of `mark`. */
  reload: () => void;
}

const FindsContext = createContext<Finds | null>(null);

/**
 * The finds the server doesn't have yet (FR-W8, ADR-0029), above the router and
 * above everything that shows caches or tours. Sent on opening the app, on
 * connecting, after a tap, and every minute as long as something is left.
 */
export function FindsProvider({
  children,
}: {
  children: ReactNode;
}): JSX.Element {
  const queryClient = useQueryClient();
  const online = useOnline();
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const foundSource = useFoundSource();
  const [list] = useState(
    () => new FindList((cacheId) => cachesChanged(queryClient, cacheId)),
  );
  const { shown, notSent, notSaved, busy } = useSyncExternalStore(
    list.subscribe,
    list.getState,
  );

  useEffect(() => list.open(), [list]);
  useEffect(() => list.update(userId, online), [list, userId, online]);
  useEffect(() => {
    if (!busy || !online) return;
    const timer = setInterval(() => void list.reload(), RETRY_MS);
    return () => clearInterval(timer);
  }, [list, busy, online]);

  const value = useMemo<Finds>(
    () => ({
      // Counting official finds only (ADR-0057), a mark made here counts nowhere.
      shown: foundSource === "official" ? EMPTY_FINDS.shown : shown,
      notSent,
      notSaved,
      mark: (cacheId, found) => void list.mark(cacheId, found),
      reload: () => void list.reload(),
    }),
    [list, foundSource, shown, notSent, notSaved],
  );
  return (
    <FindsContext.Provider value={value}>{children}</FindsContext.Provider>
  );
}

export function useFinds(): Finds {
  const finds = useContext(FindsContext);
  if (!finds) throw new Error("useFinds must be used inside FindsProvider");
  return finds;
}
