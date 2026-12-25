// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Which stretch of one account (or of nobody) the client is in. Client state
 * belongs to the signed-in account; every change of account starts a new epoch,
 * and what was asked for in an older one is dropped, however late it arrives:
 * by the API client (`request` in api.ts) and, through a mark in Cache Storage,
 * by the service worker (`dropAnswersOfOlderEpoch`).
 */
let epoch = 0;
const listeners = new Set<() => void>();

export function accountEpoch(): number {
  return epoch;
}

export function startAccountEpoch(): void {
  epoch += 1;
  for (const listener of listeners) listener();
}

/** Called at every change of account, before the next one becomes visible. */
export function subscribeAccountEpoch(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The account changed while the request was under way; its answer is dropped. */
export class AccountChangedError extends Error {
  constructor() {
    super("The account changed while this request was under way");
  }
}

/** Throws when the account changed since `since`. */
export function assertSameEpoch(since: number): void {
  if (since !== epoch) throw new AccountChangedError();
}

/**
 * Where the service worker reads the current epoch. The page and the worker
 * share no memory; both can reach Cache Storage. The plugin below repeats
 * these two values, because it can't use anything outside its own functions.
 */
export const EPOCH_CACHE = "account-epoch";
export const EPOCH_URL = "/_account/epoch";

/** Tell the service worker that a new epoch started. */
export async function markEpochForServiceWorker(): Promise<void> {
  const cache = await caches.open(EPOCH_CACHE);
  await cache.put(EPOCH_URL, new Response(crypto.randomUUID()));
}

interface PluginArgs {
  state?: Record<string, unknown>;
  response?: Response;
  request?: Request;
  cacheName?: string;
}

/**
 * Workbox plugin for the runtime caches with account data: an answer is stored
 * only when the epoch is still the one its request started in. It looks again
 * after storing, so that a change right in between leaves nothing behind.
 *
 * Workbox writes these functions into the service worker as text. They must not
 * use anything from this module.
 */
export const dropAnswersOfOlderEpoch = {
  handlerWillStart: async ({ state }: PluginArgs): Promise<void> => {
    const mark = await caches.match("/_account/epoch", {
      cacheName: "account-epoch",
    });
    state!.epoch = mark ? await mark.text() : "";
  },
  cacheWillUpdate: async ({
    state,
    response,
  }: PluginArgs): Promise<Response | null> => {
    const mark = await caches.match("/_account/epoch", {
      cacheName: "account-epoch",
    });
    return (mark ? await mark.text() : "") === state!.epoch ? response! : null;
  },
  cacheDidUpdate: async ({
    state,
    request,
    cacheName,
  }: PluginArgs): Promise<void> => {
    const mark = await caches.match("/_account/epoch", {
      cacheName: "account-epoch",
    });
    if ((mark ? await mark.text() : "") !== state!.epoch)
      await (await caches.open(cacheName!)).delete(request!);
  },
};
