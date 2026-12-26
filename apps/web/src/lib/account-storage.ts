// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * The one place for what the app keeps in localStorage. Stored data belongs to
 * an account: it is stored under the account's id and read only for the account
 * that is signed in. Only what is listed in `DEVICE_ITEMS` belongs to the
 * device; anything with a place, tour, cache or personal choice does not.
 *
 * Other stores (IndexedDB, Cache Storage) take the id from `currentAccount`.
 * `account-storage.guard.test.ts` fails when another file uses a store directly.
 */

/** A localStorage key made here: with an account, or known to be the device's. */
export type StoredKey = string & { readonly __storedKey: true };

export const DEVICE_ITEMS = [
  "mapdebug",
  "reticle-hint-seen",
  "ui:sheet-snap",
] as const;
export type DeviceItem = (typeof DEVICE_ITEMS)[number];

const ACCOUNT_PREFIX = "gctp:account:";
/** Who was last signed in: the identity itself, removed when it ends. */
export const LAST_USER_KEY = "gctp:auth:last-user" as StoredKey;

/** Tells other tabs which account was deleted; removed again at once. */
export const DELETED_KEY = "gctp:auth:deleted" as StoredKey;

/** Tells other tabs that a shared file was lost with the session; removed at once. */
export const SHARE_DROPPED_KEY = "gctp:auth:share-dropped" as StoredKey;

let account: string | null = null;
const listeners = new Set<() => void>();

/** Id of the account whose data may be read and written; null for nobody. */
export function currentAccount(): string | null {
  return account;
}

/** Only for the auth context, which knows who is signed in. */
export function setCurrentAccount(id: string | null): void {
  if (id === account) return;
  account = id;
  for (const listener of listeners) listener();
}

export function subscribeCurrentAccount(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Null when nobody is signed in: nothing is read or stored then. */
export function accountKey(name: string, id = account): StoredKey | null {
  return id === null ? null : (`${ACCOUNT_PREFIX}${id}:${name}` as StoredKey);
}

export function deviceKey(name: DeviceItem): StoredKey {
  return `gctp:${name}` as StoredKey;
}

/** Null when there is no such item, no account, or no storage (private mode). */
export function readStored(key: StoredKey | null): string | null {
  if (key === null) return null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Store an item, or remove it with null. Best effort: storage may be full. */
export function writeStored(key: StoredKey | null, value: string | null): void {
  if (key === null) return;
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* storage unavailable or full: the value lasts for this page */
  }
}

function storedKeys(): string[] {
  try {
    return Object.keys(localStorage);
  } catch {
    return [];
  }
}

/** Names of the signed-in account's items that start with `prefix`. */
export function accountItems(prefix: string): string[] {
  const start = accountKey(prefix);
  if (start === null) return [];
  return storedKeys()
    .filter((k) => k.startsWith(start))
    .map((k) => prefix + k.slice(start.length));
}

/** Remove one item for every account in this browser, or only where it holds `value`. */
export function removeForAllAccounts(name: string, value?: unknown): void {
  for (const k of storedKeys()) {
    if (!k.startsWith(ACCOUNT_PREFIX) || !k.endsWith(`:${name}`)) continue;
    const key = k as StoredKey;
    if (value === undefined || readStored(key) === JSON.stringify(value))
      writeStored(key, null);
  }
}

/** Remove all items of one account. The device's own items stay. */
export function removeItemsOf(id: string): void {
  const start = `${ACCOUNT_PREFIX}${id}:`;
  for (const k of storedKeys())
    if (k.startsWith(start)) writeStored(k as StoredKey, null);
}

/**
 * Items stored before they carried an account: put them under `owner`, the
 * last signed-in user, unless that account already has its own. Without a
 * known owner they are removed.
 */
export function labelStoredItems(owner: string | null): void {
  const device: string[] = DEVICE_ITEMS.map(deviceKey);
  for (const k of storedKeys()) {
    if (!/^gctp[:.]/.test(k) || k.startsWith(ACCOUNT_PREFIX)) continue;
    if (device.includes(k) || k === LAST_USER_KEY) continue;
    const old = k as StoredKey;
    const value = readStored(old);
    // Removed first: there may be no room for a second copy.
    writeStored(old, null);
    const key = accountKey(k.slice("gctp:".length), owner);
    if (readStored(key) === null) writeStored(key, value);
  }
}
