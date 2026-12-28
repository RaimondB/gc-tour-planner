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
  useSyncExternalStore,
  type JSX,
  type ReactNode,
} from "react";
import { accountEpoch } from "../../lib/account-epoch.js";
import {
  currentAccount,
  subscribeCurrentAccount,
} from "../../lib/account-storage.js";
import { ApiError, getTour, listTours } from "../../lib/api.js";
import {
  deleteMap,
  readMapInfo,
  storeMap,
  toursWithMap,
  type SavedMapInfo,
} from "../../lib/saved-map-store.js";
import { useOnline } from "../shell/ConnectivityProvider.js";
import { downloadMap, MapTooLargeError } from "./download-map.js";
import { tourArea, withMargin, type MappedPlan } from "./map-area.js";

/** A download that runs, or how the last one ended when that wasn't well. */
export type SaveState =
  | { status: "saving"; percent: number }
  | { status: "problem"; problem: "failed" | "full" | "too-large" };

interface SavedMapsValue {
  saves: ReadonlyMap<string, SaveState>;
  /** The saved maps looked up so far; null for a tour without one. */
  infos: ReadonlyMap<string, SavedMapInfo | null>;
  lookUp: (tourId: string) => Promise<void>;
  save: (tourId: string, plan: MappedPlan) => void;
  cancel: (tourId: string) => void;
  remove: (tourId: string) => Promise<void>;
}

const SavedMapsContext = createContext<SavedMapsValue | null>(null);

/** The tours with a map here that were deleted elsewhere. */
async function deletedToursWithMap(account: string): Promise<string[]> {
  const withMap = await toursWithMap(account);
  if (withMap.length === 0) return [];
  const listed = new Set((await listTours()).map((t) => t.id));
  const gone: string[] = [];
  for (const id of withMap) {
    if (listed.has(id)) continue;
    // The list can be an old answer from the service worker; a 404 can't.
    await getTour(id).catch((err: unknown) => {
      if (err instanceof ApiError && err.status === 404) gone.push(id);
    });
  }
  return gone;
}

/** A copy of `map` with one entry changed, or removed with undefined. */
function withEntry<T>(
  map: ReadonlyMap<string, T>,
  key: string,
  value: T | undefined,
): ReadonlyMap<string, T> {
  const next = new Map(map);
  if (value === undefined) next.delete(key);
  else next.set(key, value);
  return next;
}

/**
 * Saving the maps of tours (FR-W9). Above the router, so that a download goes on
 * while the user visits another page; a reload ends it and leaves nothing. One
 * download at a time, the next one waits: together they stay within the number
 * of requests that OpenFreeMap allows.
 */
export function SavedMapProvider({
  children,
}: {
  children: ReactNode;
}): JSX.Element {
  const [saves, setSaves] = useState<SavedMapsValue["saves"]>(new Map());
  const [infos, setInfos] = useState<SavedMapsValue["infos"]>(new Map());
  /** The downloads that run or wait; one that isn't in here is over. */
  const running = useRef(new Map<string, AbortController>());
  const queue = useRef<Promise<void>>(Promise.resolve());

  const setSave = useCallback(
    (tourId: string, state?: SaveState) =>
      setSaves((all) => withEntry(all, tourId, state)),
    [],
  );
  /** Counts the changes here: what was read before one is out of date. */
  const written = useRef(0);
  const setInfo = useCallback((tourId: string, info: SavedMapInfo | null) => {
    written.current += 1;
    setInfos((all) => withEntry(all, tourId, info));
  }, []);

  const lookUp = useCallback(async (tourId: string) => {
    for (;;) {
      const [before, epoch] = [written.current, accountEpoch()];
      const info = await readMapInfo(tourId);
      if (accountEpoch() !== epoch) return;
      if (written.current !== before) continue;
      setInfos((all) =>
        // The same map keeps its object, so that it isn't drawn again.
        all.has(tourId) && all.get(tourId)?.savedAt === info?.savedAt
          ? all
          : withEntry(all, tourId, info),
      );
      return;
    }
  }, []);

  const cancel = useCallback(
    (tourId: string) => {
      running.current.get(tourId)?.abort();
      running.current.delete(tourId);
      setSave(tourId);
    },
    [setSave],
  );

  const save = useCallback(
    (tourId: string, plan: MappedPlan) => {
      const account = currentAccount();
      if (account === null || running.current.has(tourId)) return;
      const epoch = accountEpoch();
      const mine = new AbortController();
      running.current.set(tourId, mine);
      const isMine = () => running.current.get(tourId) === mine;
      setSave(tourId, { status: "saving", percent: 0 });
      // Asks the browser not to clear this site's data when space runs low.
      void navigator.storage?.persist?.().catch(() => false);

      const run = async (): Promise<SaveState | undefined> => {
        const area = withMargin(tourArea(plan));
        let percent = 0;
        const { tiles, bytes } = await downloadMap(
          area,
          mine.signal,
          (part) => {
            const now = Math.floor(part * 100);
            if (now === percent || !isMine()) return;
            percent = now;
            setSave(tourId, { status: "saving", percent });
          },
        );
        if (!isMine() || accountEpoch() !== epoch) return;
        const info = { savedAt: new Date().toISOString(), bytes, area };
        const result = await storeMap(account, tourId, info, tiles);
        if (accountEpoch() !== epoch) {
          // The account's maps were removed while this one was being stored.
          await deleteMap(account, tourId);
          return;
        }
        // Cancelled while it was being stored: it is there, so it shows.
        if (result === "stored") setInfo(tourId, info);
        else if (result !== "gone")
          return { status: "problem", problem: result };
      };
      queue.current = queue.current.then(async () => {
        if (!isMine()) return;
        const end = await run().catch(
          (error: unknown): SaveState => ({
            status: "problem",
            problem: error instanceof MapTooLargeError ? "too-large" : "failed",
          }),
        );
        if (!isMine()) return;
        running.current.delete(tourId);
        setSave(tourId, end);
      });
    },
    [setInfo, setSave],
  );

  const remove = useCallback(
    async (tourId: string) => {
      const account = currentAccount();
      if (account === null) return;
      setSave(tourId);
      if (await deleteMap(account, tourId)) setInfo(tourId, null);
    },
    [setInfo, setSave],
  );

  const account = useSyncExternalStore(subscribeCurrentAccount, currentAccount);
  useEffect(() => {
    const downloads = running.current;
    return () => {
      for (const download of downloads.values()) download.abort();
      downloads.clear();
      setSaves(new Map());
      setInfos(new Map());
    };
  }, [account]);

  const online = useOnline();
  useEffect(() => {
    if (account === null || !online) return;
    const epoch = accountEpoch();
    deletedToursWithMap(account).then(
      async (gone) => {
        if (accountEpoch() !== epoch) return;
        for (const id of gone) await remove(id);
      },
      () => {
        /* no answer: next time */
      },
    );
  }, [account, online, remove]);

  const value = useMemo(
    () => ({ saves, infos, lookUp, save, cancel, remove }),
    [saves, infos, lookUp, save, cancel, remove],
  );
  return (
    <SavedMapsContext.Provider value={value}>
      {children}
    </SavedMapsContext.Provider>
  );
}

/** One tour's saved map, and what can be done with it. */
export function useSavedMap(tourId: string): {
  /** Undefined until the device was asked; null when there is no map. */
  info: SavedMapInfo | null | undefined;
  state: SaveState | undefined;
  save: (plan: MappedPlan) => void;
  cancel: () => void;
  remove: () => Promise<void>;
} {
  const maps = useContext(SavedMapsContext);
  if (!maps)
    throw new Error("useSavedMap must be used within a SavedMapProvider");
  const { saves, infos, lookUp, save, cancel, remove } = maps;
  const online = useOnline();
  // Again when the connection goes: another tab may have changed it.
  useEffect(() => void lookUp(tourId), [lookUp, tourId, online]);

  return {
    info: infos.get(tourId),
    state: saves.get(tourId),
    save: (plan) => save(tourId, plan),
    cancel: () => cancel(tourId),
    remove: () => remove(tourId),
  };
}
