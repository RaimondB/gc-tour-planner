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
  type Context,
  type JSX,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { accountEpoch } from "../../lib/account-epoch.js";
import {
  currentAccount,
  subscribeCurrentAccount,
} from "../../lib/account-storage.js";
import { withAnswerLimit } from "../../lib/answer-limit.js";
import { ApiError, getTour, listTours } from "../../lib/api.js";
import { tourLoaded } from "../../lib/refresh.js";
import {
  deleteMap,
  readMapInfo,
  stopWhenRemoved,
  storeMap,
  toursWithMap,
  type SavedMapInfo,
} from "../../lib/saved-map-store.js";
import { cacheTourDetail } from "../../lib/tour-cache.js";
import { underLock } from "../../lib/under-lock.js";
import { useOnline } from "../shell/ConnectivityProvider.js";
import { downloadMap, MapTooLargeError } from "./download-map.js";
import { tourArea, withMargin } from "./map-area.js";
import {
  createSaveStates,
  type SaveState,
  type SaveStates,
} from "./save-states.js";

/** For all tabs together: see `SavedMapProvider`. */
const DOWNLOAD_LOCK = "gctp-map-download";

/** Never changes, so what only uses this isn't drawn again when a map comes in. */
interface MapSavingValue {
  states: SaveStates;
  save: (tourId: string) => void;
  cancel: (tourId: string) => void;
  remove: (tourId: string) => Promise<void>;
}

const MapSavingContext = createContext<MapSavingValue | null>(null);

/** Changes only when a map comes, goes or is looked up. */
interface SavedMapsValue {
  /** The tours with a map on this device; undefined until it was asked. */
  tours: ReadonlySet<string> | undefined;
  /** The saved maps looked up so far; null for a tour without one. */
  infos: ReadonlyMap<string, SavedMapInfo | null>;
  lookUp: (tourId: string) => Promise<void>;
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
  const qc = useQueryClient();
  const [states] = useState(createSaveStates);
  const [tours, setTours] = useState<SavedMapsValue["tours"]>();
  const [infos, setInfos] = useState<SavedMapsValue["infos"]>(new Map());
  /** The downloads that run or wait; one that isn't in here is over. */
  const running = useRef(new Map<string, AbortController>());
  const queue = useRef<Promise<void>>(Promise.resolve());

  /** Counts the changes here: what was read before one is out of date. */
  const written = useRef(0);
  /** What the device has now; undefined when the account changed meanwhile. */
  const latest = useCallback(
    async <T,>(read: () => Promise<T>): Promise<T | undefined> => {
      const epoch = accountEpoch();
      for (;;) {
        const before = written.current;
        const value = await read();
        if (accountEpoch() !== epoch) return undefined;
        if (written.current === before) return value;
      }
    },
    [],
  );

  const lookUp = useCallback(
    async (tourId: string) => {
      const info = await latest(() => readMapInfo(tourId));
      if (info === undefined) return;
      setInfos((all) =>
        // The same map keeps its object, so that it isn't drawn again.
        all.has(tourId) && all.get(tourId)?.savedAt === info?.savedAt
          ? all
          : new Map(all).set(tourId, info),
      );
    },
    [latest],
  );

  const readTours = useCallback(
    async (account: string) => {
      const ids = await latest(() => toursWithMap(account));
      if (ids === undefined) return;
      setTours((now) =>
        now?.size === ids.length && ids.every((id) => now.has(id))
          ? now
          : new Set(ids),
      );
    },
    [latest],
  );

  /** A map was stored or removed here. */
  const changed = useCallback(
    async (account: string, tourId: string) => {
      written.current += 1;
      await Promise.all([lookUp(tourId), readTours(account)]);
    },
    [lookUp, readTours],
  );

  const cancel = useCallback(
    (tourId: string) => running.current.get(tourId)?.abort(),
    [],
  );

  const save = useCallback(
    (tourId: string) => {
      const account = currentAccount();
      if (account === null || running.current.has(tourId)) return;
      const download = new AbortController();
      const { signal } = download;
      const forget = stopWhenRemoved(account, tourId, download);
      running.current.set(tourId, download);
      states.set(tourId, { status: "waiting" });
      const isRunning = () => running.current.get(tourId) === download;
      const end = (state?: SaveState) => {
        if (!isRunning()) return;
        running.current.delete(tourId);
        forget();
        states.set(tourId, state);
      };
      signal.addEventListener("abort", () => end());
      // Asks the browser not to clear this site's data when space runs low.
      void navigator.storage?.persist?.().catch(() => false);

      const run = async (): Promise<SaveState | undefined> => {
        if (signal.aborted) return;
        let percent = 0;
        states.set(tourId, { status: "saving", percent });
        // The copy on this device can be from before a change elsewhere.
        const tour = await withAnswerLimit((limit) => getTour(tourId, limit));
        if (signal.aborted) return;
        // A tour with a map must also open offline.
        void cacheTourDetail(tour);
        tourLoaded(qc, tour);

        const area = withMargin(tourArea(tour.plan));
        try {
          const { tiles, bytes } = await downloadMap(area, signal, (part) => {
            const now = Math.floor(part * 100);
            // Not running: after a failure, tiles that were already in still count.
            if (now === percent || !isRunning()) return;
            percent = now;
            states.set(tourId, { status: "saving", percent });
          });
          const info = { savedAt: new Date().toISOString(), bytes, area };
          const result = await storeMap(account, tourId, info, tiles, signal);
          if (result === "full" || result === "failed")
            return { status: "problem", problem: result };
        } catch (error) {
          if (!(error instanceof MapTooLargeError)) throw error;
          const { meters } = tour.plan.totals;
          return { status: "problem", problem: "too-large", meters };
        }
        // Stopped while it was being stored: the device knows if it is there.
        await changed(account, tourId);
      };
      queue.current = queue.current.then(async () => {
        if (signal.aborted) return;
        try {
          end(await underLock(DOWNLOAD_LOCK, run, signal));
        } catch {
          end({ status: "problem", problem: "failed" });
        }
      });
    },
    [changed, qc, states],
  );

  const remove = useCallback(
    async (tourId: string) => {
      const account = currentAccount();
      if (account === null) return;
      states.set(tourId);
      if (await deleteMap(account, tourId)) await changed(account, tourId);
    },
    [changed, states],
  );

  const account = useSyncExternalStore(subscribeCurrentAccount, currentAccount);
  useEffect(() => {
    const downloads = running.current;
    return () => {
      for (const download of [...downloads.values()]) download.abort();
      states.clear();
      setTours(undefined);
      setInfos(new Map());
    };
  }, [account, states]);

  const online = useOnline();
  // Again when the connection changes, or the user comes back to this tab:
  // another tab may have saved or removed one.
  useEffect(() => {
    if (account === null) return;
    const read = () => {
      if (document.visibilityState === "visible") void readTours(account);
    };
    void readTours(account);
    document.addEventListener("visibilitychange", read);
    return () => document.removeEventListener("visibilitychange", read);
  }, [account, online, readTours]);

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

  const saving = useMemo(
    () => ({ states, save, cancel, remove }),
    [states, save, cancel, remove],
  );
  const maps = useMemo(
    () => ({ tours, infos, lookUp }),
    [tours, infos, lookUp],
  );
  return (
    <MapSavingContext.Provider value={saving}>
      <SavedMapsContext.Provider value={maps}>
        {children}
      </SavedMapsContext.Provider>
    </MapSavingContext.Provider>
  );
}

function useProvided<T>(context: Context<T | null>): T {
  const value = useContext(context);
  if (!value) throw new Error("This must be used within a SavedMapProvider");
  return value;
}

/** The tours with a map on this device; undefined until it was asked. */
export const useToursWithMap = (): ReadonlySet<string> | undefined =>
  useProvided(SavedMapsContext).tours;

/** Saving and removing one tour's map, and how the saving goes. */
export function useMapSaving(tourId: string): {
  state: SaveState | undefined;
  save: () => void;
  cancel: () => void;
  remove: () => Promise<void>;
} {
  const { states, save, cancel, remove } = useProvided(MapSavingContext);
  return {
    state: useSyncExternalStore(states.subscribe, () => states.get(tourId)),
    save: () => save(tourId),
    cancel: () => cancel(tourId),
    remove: () => remove(tourId),
  };
}

/**
 * What is known of one tour's saved map. Undefined until the device was asked;
 * null when there is no map.
 */
export function useSavedMap(tourId: string): SavedMapInfo | null | undefined {
  const { infos, lookUp } = useProvided(SavedMapsContext);
  const online = useOnline();
  // Again when the connection goes: another tab may have changed it.
  useEffect(() => void lookUp(tourId), [lookUp, tourId, online]);
  return infos.get(tourId);
}
