// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Test-only in-memory IndexedDB for stores with keys given at each write.
 * Enough of the API for the code that uses it: no indexes, versions or
 * roll-back, and requests run in the order they were made.
 */
type Key = number | string | Key[];
interface Row {
  key: Key;
  value: unknown;
}
interface FakeRequest {
  result?: unknown;
  onupgradeneeded?: () => void;
  onsuccess?: () => void;
}

const rank = (k: Key) => (Array.isArray(k) ? 2 : typeof k === "string" ? 1 : 0);

/** As in a browser: numbers, then strings, then arrays, item by item. */
function compare(a: Key, b: Key): number {
  if (!Array.isArray(a) || !Array.isArray(b))
    return rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0);
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const order = compare(a[i]!, b[i]!);
    if (order !== 0) return order;
  }
  return a.length - b.length;
}

function valid(key: unknown): Key {
  if (typeof key === "string") return key;
  if (typeof key === "number" && !Number.isNaN(key)) return key;
  if (Array.isArray(key)) return key.map(valid);
  throw new DOMException("Not a valid key", "DataError");
}

/** Calls back later, after the caller has set its handlers. */
function request(run: (req: FakeRequest) => unknown): FakeRequest {
  const req: FakeRequest = {};
  queueMicrotask(() => {
    req.result = run(req);
    req.onsuccess?.();
  });
  return req;
}

function objectStore(rows: Row[]) {
  const remove = (key: Key) => {
    const at = rows.findIndex((r) => compare(r.key, key) === 0);
    if (at >= 0) rows.splice(at, 1);
  };
  return {
    put(value: unknown, givenKey: unknown) {
      const row = { key: valid(givenKey), value: structuredClone(value) };
      return request(() => {
        remove(row.key);
        rows.push(row);
        rows.sort((a, b) => compare(a.key, b.key));
        return row.key;
      });
    },
    get(givenKey: unknown) {
      const key = valid(givenKey);
      return request(() =>
        structuredClone(rows.find((r) => compare(r.key, key) === 0)?.value),
      );
    },
    delete(givenKey: unknown) {
      const key = valid(givenKey);
      return request(() => remove(key));
    },
    getAllKeys: (range?: { lower: Key; upper: Key }) =>
      request(() =>
        rows
          .map((r) => r.key)
          .filter(
            (k) =>
              !range ||
              (compare(k, range.lower) >= 0 && compare(k, range.upper) <= 0),
          ),
      ),
  };
}

/** The two globals; what is stored lasts as long as this object. */
export function fakeIndexedDb() {
  const databases = new Map<string, Map<string, Row[]>>();
  const open = (name: string) =>
    request((req) => {
      const isNew = !databases.has(name);
      const stores = databases.get(name) ?? new Map<string, Row[]>();
      databases.set(name, stores);
      const db = {
        objectStoreNames: { contains: (s: string) => stores.has(s) },
        close: () => {},
        createObjectStore: (s: string) => void stores.set(s, []),
        transaction: (s: string) => {
          const rows = stores.get(s);
          if (!rows) throw new DOMException("No such store", "NotFoundError");
          return { objectStore: () => objectStore(rows) };
        },
      };
      req.result = db;
      if (isNew) req.onupgradeneeded?.();
      return db;
    });
  return {
    factory: { open } as unknown as IDBFactory,
    keyRange: {
      bound: (lower: unknown, upper: unknown) => ({
        lower: valid(lower),
        upper: valid(upper),
      }),
    } as unknown as typeof IDBKeyRange,
  };
}
