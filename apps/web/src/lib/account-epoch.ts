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

export function accountEpoch(): number {
  return epoch;
}

export function startAccountEpoch(): void {
  epoch += 1;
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
 * Where the service worker reads the current epoch and account: the text
 * `<account id> <epoch>`, without an id when nobody is signed in. The page and
 * the worker share no memory; both can reach Cache Storage, also after the
 * worker was restarted. The plugins below and `public/share-target-sw.js`
 * repeat these two values, because they can't use anything from here.
 */
export const EPOCH_CACHE = "account-epoch";
export const EPOCH_URL = "/_account/epoch";

/**
 * Tell the service worker that a new epoch started, and for which account.
 * Nothing is written when `isLatest` says no once the storage answers.
 */
export async function markEpochForServiceWorker(
  account: string | null,
  isLatest: () => boolean,
): Promise<void> {
  const cache = await caches.open(EPOCH_CACHE);
  if (!isLatest()) return;
  const mark = `${account ?? ""} ${crypto.randomUUID()}`;
  await cache.put(EPOCH_URL, new Response(mark));
}

/** The account in the service worker's mark; null when there is no mark. */
export async function markedAccount(): Promise<string | null> {
  const mark = await caches.match(EPOCH_URL, { cacheName: EPOCH_CACHE });
  return mark ? (await mark.text()).split(" ")[0]! : null;
}

/** On an answer that comes from the service worker's store, not the server. */
export const STORED_HEADER = "X-Gctp-Stored";

interface PluginArgs {
  cachedResponse?: Response;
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

/**
 * Workbox plugin that stores answers per account: the account's id becomes part
 * of the cache key. It is taken once, when the request starts, so that an
 * answer is never stored or looked up under a later account. Without an account
 * nothing is stored, so nothing is served either. The server isn't involved.
 *
 * Also written into the service worker as text; see above.
 */
export const keepAnswersPerAccount = {
  handlerWillStart: async ({ state }: PluginArgs): Promise<void> => {
    const mark = await caches.match("/_account/epoch", {
      cacheName: "account-epoch",
    });
    state!.account = mark ? (await mark.text()).split(" ")[0] : "";
  },
  cacheKeyWillBeUsed: async ({
    state,
    request,
  }: PluginArgs): Promise<string> => {
    const url = new URL(request!.url);
    url.searchParams.set("account", String(state!.account));
    return url.href;
  },
  cacheWillUpdate: async ({
    state,
    response,
  }: PluginArgs): Promise<Response | null> =>
    state!.account ? response! : null,
};

/**
 * Workbox plugin that marks a stored answer, so that the page doesn't take it
 * for the server's (`STORED_HEADER`). Also written into the service worker as
 * text; see above.
 */
export const markStoredAnswer = {
  cachedResponseWillBeUsed: async ({
    cachedResponse,
  }: PluginArgs): Promise<Response | null> => {
    if (!cachedResponse) return null;
    const headers = new Headers(cachedResponse.headers);
    headers.set("X-Gctp-Stored", "1");
    return new Response(cachedResponse.body, { status: 200, headers });
  },
};

/**
 * Accounts of which the server confirmed the deletion, one empty entry each:
 * `/_account/deleted/<account id>`. The page that asked may be gone before the
 * answer, and afterwards the server's answers don't tell a deleted account from
 * an ended session.
 */
const DELETED_CACHE = "deleted-accounts";
const DELETED_PATH = "/_account/deleted/";

/** The noted accounts of which this browser may still keep something. */
export async function deletedAccounts(): Promise<string[]> {
  if (typeof caches === "undefined") return [];
  const notes = await (await caches.open(DELETED_CACHE)).keys();
  return notes.map((req) =>
    new URL(req.url).pathname.slice(DELETED_PATH.length),
  );
}

export async function addDeletedNote(account: string): Promise<void> {
  await (
    await caches.open(DELETED_CACHE)
  ).put(DELETED_PATH + account, new Response());
}

export async function removeDeletedNote(account: string): Promise<void> {
  await (await caches.open(DELETED_CACHE)).delete(DELETED_PATH + account);
}

/** Names the account in the request for its deletion. */
export const ACCOUNT_HEADER = "X-Gctp-Account";

/**
 * Workbox plugin that notes a deleted account when the server confirms it, also
 * when the page is gone by then. Also written into the service worker as text;
 * see above.
 */
export const noteDeletedAccount = {
  fetchDidSucceed: async ({
    request,
    response,
  }: PluginArgs): Promise<Response> => {
    const account = request!.headers.get("X-Gctp-Account");
    if (response!.status === 204 && account)
      await caches
        .open("deleted-accounts")
        .then((notes) =>
          notes.put(`/_account/deleted/${account}`, new Response()),
        )
        .catch(() => {});
    return response!;
  },
};
