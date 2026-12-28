// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { timeLimit } from "../../lib/local-data.js";
import { storeFindsInTours } from "../../lib/tour-cache.js";
import {
  loadWaitingFinds,
  markFindTried,
  nextWaitingFind,
  removeSentFind,
  storeFind,
  type WaitingFind,
} from "../../lib/waiting-finds-store.js";
import { sendFind } from "./send-find.js";

/** What the app shows of the list. */
export interface FindsState {
  /** Finds the lists from the server don't have yet: cache id → found. */
  shown: ReadonlyMap<number, boolean>;
  /** Not sent, and it didn't go by itself: offline, or sending failed. */
  notSent: ReadonlySet<number>;
  /** This device couldn't store the tap, so it doesn't count. */
  notSaved: ReadonlySet<number>;
  /** There is something to send, or to refresh after sending. */
  busy: boolean;
}

const NO_FINDS: ReadonlyMap<number, boolean> = new Map();
const NONE: ReadonlySet<number> = new Set();
export const EMPTY_FINDS: FindsState = {
  shown: NO_FINDS,
  notSent: NONE,
  notSaved: NONE,
  busy: false,
};

interface SentFind {
  found: boolean;
  /** The change that was sent, when this tab sent it. */
  at?: number;
  /** The server no longer has the cache. */
  gone: boolean;
}
/** To the account's other tabs. With `sent`: these reached the server. */
interface TabMessage {
  account: string;
  sent?: [cacheId: number, found: boolean, gone: boolean][];
}

/**
 * The one list of found and unfound marks of the signed-in account (FR-W8).
 * Every tap goes through it, online too: it is on screen at once, stored on the
 * device, and sent from here. It knows neither the map nor a walk.
 *
 * Sending is one at a time, under a browser lock that all tabs share. After the
 * last one the stored tours are updated, then the sent finds leave the list,
 * then what is loaded is brought up to date. Until that is done, a sent find is
 * still shown (`sent`), or the cache would be unfound for a moment.
 */
export class FindList {
  private account: string | null = null;
  private online = false;
  /** As in the store, with a tap that is being stored already in it. */
  private stored = new Map<number, WaitingFind>();
  /**
   * Taps the device couldn't store: they are sent from here. When that fails,
   * only a `kept` one goes on waiting.
   */
  private unstored = new Map<number, WaitingFind & { kept?: true }>();
  private sent = new Map<number, SentFind>();
  private failed = new Set<number>();
  private notSaved = new Set<number>();
  private storing = 0;
  private sending = false;
  private sendAgain = false;
  /** Each find gets one try per `send`, or another once `update` is called. */
  private readonly tried = new Set<string>();
  private state = EMPTY_FINDS;
  private readonly listeners = new Set<() => void>();
  private tabs: BroadcastChannel | null = null;

  /**
   * `refresh` brings these finds into what is loaded; true when all on screen
   * has them. `someGone`: the server no longer has all of these caches.
   */
  constructor(
    private readonly refresh: (
      finds: ReadonlyMap<number, boolean>,
      someGone: boolean,
    ) => Promise<boolean>,
  ) {}

  getState = (): FindsState => this.state;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Listen to the other tabs; returns how to stop. */
  open(): () => void {
    if (typeof BroadcastChannel === "undefined") return () => {};
    const tabs = new BroadcastChannel("gctp-finds");
    tabs.onmessage = ({ data }: MessageEvent<TabMessage>) => {
      if (data.account !== this.account) return;
      for (const [id, found, gone] of data.sent ?? [])
        this.sent.set(id, { found, gone });
      void this.reload();
    };
    this.tabs = tabs;
    return () => {
      tabs.close();
      this.tabs = null;
    };
  }

  /**
   * Who is signed in, and whether there is a connection. Also called with the
   * same values when the connection is back after a short drop.
   */
  update(account: string | null, online: boolean): void {
    this.tried.clear();
    if (account !== this.account) {
      this.account = account;
      for (const part of [
        this.stored,
        this.unstored,
        this.sent,
        this.failed,
        this.notSaved,
      ])
        part.clear();
    }
    if (online && !this.online) this.notSaved.clear();
    this.online = online;
    this.show();
    void this.reload();
  }

  /** Read the store again and send what waits there. */
  reload = async (): Promise<void> => {
    const { account } = this;
    if (account === null) return;
    const stored = await loadWaitingFinds(account);
    if (account !== this.account) return;
    // A tap that is being stored reads it again when it is.
    if (stored && this.storing === 0) {
      this.stored = stored;
      this.show();
    }
    void this.send();
  };

  /**
   * A tap on "Mark as found" or "Unmark as found". When the device can't store
   * it, it is sent now or it doesn't count, and the user is told.
   */
  mark = async (cacheId: number, found: boolean): Promise<void> => {
    // Offline only what waits can be unmarked: an older find may be official.
    if (!found && !this.online && !this.waiting().has(cacheId)) return;
    await this.record(cacheId, found, (find) => {
      if (find && (this.online || this.unstored.has(cacheId)))
        this.unstored.set(cacheId, find);
      else this.notSaved.add(cacheId);
    });
  };

  /**
   * A find that is logged elsewhere too, as in a walk. When the device can't
   * store it, it waits here until it is sent, as long as the app is open and
   * the account stays signed in.
   */
  keepFound = async (cacheId: number): Promise<void> => {
    await this.record(cacheId, true, (find) => {
      if (find) this.unstored.set(cacheId, { ...find, kept: true });
    });
  };

  /**
   * `notStored` decides about a tap that the device couldn't store, or that
   * changes one which waits here for that reason.
   */
  private async record(
    cacheId: number,
    found: boolean,
    notStored: (find: WaitingFind | undefined) => void,
  ): Promise<void> {
    const { account } = this;
    if (account === null) return;
    const before = this.waiting().get(cacheId);
    const next = nextWaitingFind(before, found);
    this.failed.delete(cacheId);
    this.notSaved.delete(cacheId);
    if (this.unstored.has(cacheId)) {
      if (next) notStored(next);
      else this.unstored.delete(cacheId);
      this.show();
      return this.send();
    }
    set(this.stored, cacheId, next);
    this.storing += 1;
    this.show();
    const ok = await storeFind(account, cacheId, found);
    this.storing -= 1;
    if (account !== this.account) return;
    if (ok) this.tell({ account });
    else {
      set(this.stored, cacheId, before);
      notStored(next);
      this.show();
    }
    await this.reload();
  }

  /** Send what waits, and refresh what an earlier refresh didn't. */
  send = async (): Promise<void> => {
    if (this.sending) {
      this.sendAgain = true;
      return;
    }
    this.sending = true;
    this.tried.clear();
    try {
      do {
        this.sendAgain = false;
        if (this.account !== null && this.online && this.waiting().size > 0)
          await this.sendAll(this.account);
      } while (this.sendAgain);
    } finally {
      this.sending = false;
    }
    await this.refreshSent();
  };

  private async sendAll(account: string): Promise<void> {
    const { tried } = this;
    await underLock(`gctp-finds:${account}`, async () => {
      const done = new Map<number, WaitingFind>();
      /** What the server took, for the stored tours. */
      const finds = new Map<number, boolean>();
      const isCurrent = () => account === this.account;
      while (isCurrent() && this.online) {
        // Read again each time: another tab may have sent or changed it.
        const stored = (await loadWaitingFinds(account)) ?? new Map();
        const next = [...stored, ...this.unstored]
          .filter(
            ([id, { at }]) =>
              !tried.has(`${id}:${at}`) &&
              // Sent, but only leaves the store after the last one.
              done.get(id)?.at !== at,
          )
          .sort(([, a], [, b]) => a.at - b.at)[0];
        if (!next || !isCurrent()) break;
        const [id, find] = next;
        tried.add(`${id}:${find.at}`);
        const result = await sendFind(account, id, find.found, () =>
          this.unstored.has(id)
            ? this.tryUnstored(id, find)
            : markFindTried(account, id, find.at),
        );
        const isDone = result === "sent" || result === "gone";
        if (isDone) done.set(id, find);
        if (result === "sent") finds.set(id, find.found);
        if (!isCurrent()) break;
        if (isDone) {
          this.sent.set(id, {
            found: find.found,
            at: find.at,
            gone: result === "gone",
          });
          this.failed.delete(id);
          if (this.unstored.get(id)?.at === find.at) this.unstored.delete(id);
        } else if (result !== "changed") {
          const kept = result === "refused" ? [id] : [...this.waiting().keys()];
          for (const waitingId of kept) this.fail(waitingId);
        }
        this.show();
        if (result === "no-answer") break;
      }
      if (done.size === 0) return;
      if (finds.size > 0) await timeLimit()(storeFindsInTours(account, finds));
      for (const [id, { at }] of done) await removeSentFind(account, id, at);
      this.tell({
        account,
        // What isn't in `finds` was no longer there.
        sent: [...done].map(([id, find]) => [id, find.found, !finds.has(id)]),
      });
      const left = await loadWaitingFinds(account);
      if (left && isCurrent() && this.storing === 0) this.stored = left;
      this.show();
    });
  }

  private async tryUnstored(id: number, find: WaitingFind): Promise<boolean> {
    if (this.unstored.get(id)?.at !== find.at) return false;
    this.unstored.set(id, { ...find, tried: true });
    return true;
  }

  /** It goes on waiting, or, when nothing keeps it, it is lost. */
  private fail(id: number): void {
    const unstored = this.unstored.get(id);
    if (unstored && !unstored.kept) {
      this.unstored.delete(id);
      this.notSaved.add(id);
    } else if (unstored || this.stored.has(id)) this.failed.add(id);
  }

  private async refreshSent(): Promise<void> {
    const { account } = this;
    const sent = [...this.sent];
    if (sent.length === 0 || !this.online) return;
    const back = await this.refresh(
      new Map(sent.map(([id, { found }]) => [id, found])),
      sent.some(([, { gone }]) => gone),
    );
    if (!back || !this.online || account !== this.account) return;
    // One sent again meanwhile waits for its own refresh.
    for (const [id, find] of sent)
      if (this.sent.get(id) === find) this.sent.delete(id);
    this.show();
  }

  /** What still has to be sent; not one that is sent and about to leave. */
  private waiting(): Map<number, WaitingFind> {
    return new Map(
      [...this.stored, ...this.unstored].filter(
        ([id, find]) => this.sent.get(id)?.at !== find.at,
      ),
    );
  }

  private tell(message: TabMessage): void {
    this.tabs?.postMessage(message);
  }

  private show(): void {
    const waiting = this.waiting();
    const shown = new Map<number, boolean>();
    for (const [id, { found }] of [...this.sent, ...waiting])
      shown.set(id, found);
    const notSent = new Set(
      [...waiting.keys()].filter((id) => !this.online || this.failed.has(id)),
    );
    const old = this.state;
    // What didn't change stays the same object: nothing is drawn again for it.
    const next: FindsState = {
      shown: sameFinds(shown, old.shown) ? old.shown : shown,
      notSent: sameIds(notSent, old.notSent) ? old.notSent : notSent,
      notSaved: sameIds(this.notSaved, old.notSaved)
        ? old.notSaved
        : new Set(this.notSaved),
      busy: waiting.size > 0 || this.sent.size > 0,
    };
    if (
      next.shown === old.shown &&
      next.notSent === old.notSent &&
      next.notSaved === old.notSaved &&
      next.busy === old.busy
    )
      return;
    this.state = next;
    for (const listener of this.listeners) listener();
  }
}

function sameIds(a: ReadonlySet<number>, b: ReadonlySet<number>): boolean {
  return a.size === b.size && [...a].every((id) => b.has(id));
}

function set<K, V>(map: Map<K, V>, key: K, value: V | undefined): void {
  if (value === undefined) map.delete(key);
  else map.set(key, value);
}

function sameFinds(
  a: ReadonlyMap<number, boolean>,
  b: ReadonlyMap<number, boolean>,
): boolean {
  return (
    a.size === b.size && [...a].every(([id, found]) => b.get(id) === found)
  );
}

/** Without Web Locks (an old browser) one tab still sends one at a time. */
async function underLock(
  name: string,
  work: () => Promise<void>,
): Promise<void> {
  if (typeof navigator !== "undefined" && "locks" in navigator)
    await navigator.locks.request(name, work);
  else await work();
}
