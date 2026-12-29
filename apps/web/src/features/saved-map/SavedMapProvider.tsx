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
import type { BoundingBox } from "@gctp/shared/geo";
import { accountEpoch } from "../../lib/account-epoch.js";
import {
  currentAccount,
  subscribeCurrentAccount,
} from "../../lib/account-storage.js";
import { ApiError, getTour, listTours } from "../../lib/api.js";
import {
  deleteMap,
  readMapInfo,
  stopWhenRemoved,
  storeMap,
  toursWithMap,
  type SavedMapInfo,
} from "../../lib/saved-map-store.js";
import { underLock } from "../../lib/under-lock.js";
import { useOnline } from "../shell/ConnectivityProvider.js";
import { downloadMap, MapTooLargeError } from "./download-map.js";
import { tourArea, withMargin, type MappedPlan } from "./map-area.js";

/** A download that runs, or how the last one ended when that wasn't well. */
export type SaveState =
  | { status: "saving"; percent: number }
  | { status: "problem"; problem: "failed" | "full" }
  /** `tour`: the area of the tour as it was then. */
  | { status: "problem"; problem: "too-large"; tour: BoundingBox };

/** For all tabs together: see `SavedMapProvider`. */
const DOWNLOAD_LOCK = "gctp-map-download";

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
 * download at a time, the next one waits, also when it runs in another tab:
 * together they stay within the number of requests that OpenFreeMap allows.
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
    (tourId: string) => running.current.get(tourId)?.abort(),
    [],
  );

  const save = useCallback(
    (tourId: string, plan: MappedPlan) => {
      const account = currentAccount();
      if (account === null || running.current.has(tourId)) return;
      const download = new AbortController();
      const { signal } = download;
      const forget = stopWhenRemoved(account, tourId, download);
      running.current.set(tourId, download);
      setSave(tourId, { status: "saving", percent: 0 });
      const isRunning = () => running.current.get(tourId) === download;
      const end = (state?: SaveState) => {
        if (!isRunning()) return;
        running.current.delete(tourId);
        forget();
        setSave(tourId, state);
      };
      signal.addEventListener("abort", () => end());
      // Asks the browser not to clear this site's data when space runs low.
      void navigator.storage?.persist?.().catch(() => false);

      const tour = tourArea(plan);
      const run = async (): Promise<SaveState | undefined> => {
        const area = withMargin(tour);
        let percent = 0;
        const { tiles, bytes } = await downloadMap(area, signal, (part) => {
          const now = Math.floor(part * 100);
          // Not running: after a failure, tiles that were already in still count.
          if (now === percent || !isRunning()) return;
          percent = now;
          setSave(tourId, { status: "saving", percent });
        });
        const info = { savedAt: new Date().toISOString(), bytes, area };
        const result = await storeMap(account, tourId, info, tiles, signal);
        if (result === "full" || result === "failed")
          return { status: "problem", problem: result };
        // Stopped while it was being stored: the device knows if it is there.
        await lookUp(tourId);
      };
      queue.current = queue.current.then(async () => {
        if (signal.aborted) return;
        try {
          end(await underLock(DOWNLOAD_LOCK, run, signal));
        } catch (error) {
          end(
            error instanceof MapTooLargeError
              ? { status: "problem", problem: "too-large", tour }
              : { status: "problem", problem: "failed" },
          );
        }
      });
    },
    [lookUp, setSave],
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
      for (const download of [...downloads.values()]) download.abort();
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
