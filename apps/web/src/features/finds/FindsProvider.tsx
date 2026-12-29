// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type JSX,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { cachesChanged, findsChanged } from "../../lib/refresh.js";
import { useAuth } from "../auth/AuthProvider.js";
import { askFoundSource, useFoundSource } from "../auth/use-profile.js";
import { useOnline, useTimesBack } from "../shell/ConnectivityProvider.js";
import { EMPTY_FINDS, FindList, type FindsState } from "./find-list.js";

const RETRY_MS = 60_000;

/** These stay the same functions, so an effect that uses one runs once. */
interface FindActions {
  /** Mark a cache as found, or take that back. */
  mark: (cacheId: number, found: boolean) => void;
  /** Found, also when the device can't store it: then it waits in memory. */
  keepFound: (cacheId: number) => void;
  /** Finds were put on the list from outside it. */
  reload: () => void;
}
export interface Finds extends Omit<FindsState, "busy">, FindActions {}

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
  const timesBack = useTimesBack();
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const foundSource = useFoundSource();
  // Counting official finds only (ADR-0057), a mark made here counts nowhere.
  const marksCount = foundSource !== "official";
  const marksCountRef = useRef(marksCount);
  marksCountRef.current = marksCount;
  const [list] = useState(
    () =>
      new FindList(async (finds, someGone) => {
        const counted = marksCountRef.current;
        // Without an answer: as last known.
        const count = await askFoundSource(queryClient).then(
          (source) => source !== "official",
          () => counted,
        );
        // Chosen otherwise on another device, every list here is outdated.
        return counted && count && !someGone
          ? findsChanged(queryClient, finds)
          : cachesChanged(queryClient, [...finds.keys()]);
      }),
  );
  const { shown, notSent, notSaved, busy } = useSyncExternalStore(
    list.subscribe,
    list.getState,
  );

  useEffect(() => list.open(), [list]);
  // Also when the connection is back after a drop too short to show as offline.
  useEffect(
    () => list.update(userId, online),
    [list, userId, online, timesBack],
  );
  useEffect(() => {
    if (!busy || !online) return;
    const timer = setInterval(() => void list.reload(), RETRY_MS);
    return () => clearInterval(timer);
  }, [list, busy, online]);

  const [actions] = useState<FindActions>(() => ({
    mark: (cacheId, found) => void list.mark(cacheId, found),
    keepFound: (cacheId) => void list.keepFound(cacheId),
    reload: () => void list.reload(),
  }));
  const value = useMemo<Finds>(
    () => ({
      shown: marksCount ? shown : EMPTY_FINDS.shown,
      notSent,
      notSaved,
      ...actions,
    }),
    [actions, marksCount, shown, notSent, notSaved],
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
