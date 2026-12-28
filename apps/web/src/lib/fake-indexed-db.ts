// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Test-only in-memory IndexedDB. Enough of the API for the code that uses it:
 * requests run in the order they were made, keys sort as in a browser, and a
 * transaction writes only in "readwrite" mode and completes after its last
 * request. A put on a full device aborts it. Left out: indexes, versions, nested
 * key paths and undoing what an aborted transaction had written before.
 */
type Key = number | string | Key[];
interface Row {
  key: Key;
  value: unknown;
}
interface Store {
  rows: Row[];
  /** The field that holds the key; without it, the key is given at a write. */
  keyPath?: string;
}
interface FakeRequest {
  result?: unknown;
  onupgradeneeded?: () => void;
  onsuccess?: () => void;
}
interface FakeTransaction {
  objectStore: () => unknown;
  error?: DOMException;
  oncomplete?: () => void;
  onabort?: () => void;
}
interface Range {
  lower: Key;
  upper: Key;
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
function request(
  run: (req: FakeRequest) => unknown,
  after?: () => void,
): FakeRequest {
  const req: FakeRequest = {};
  queueMicrotask(() => {
    req.result = run(req);
    req.onsuccess?.();
    after?.();
  });
  return req;
}

/** A transaction on one store; without `live`, no request is answered. */
function transaction(
  store: Store,
  writable: boolean,
  live: boolean,
  isFull: () => boolean,
): FakeTransaction {
  let waiting = 0;
  let aborted = false;
  const ask = (run: () => unknown): FakeRequest => {
    if (!live || aborted) return {};
    waiting += 1;
    return request(run, () => {
      waiting -= 1;
      if (waiting === 0 && !aborted) tx.oncomplete?.();
    });
  };
  const askPut = (run: () => unknown): FakeRequest => {
    if (!isFull()) return ask(run);
    aborted = true;
    tx.error = new DOMException("No room", "QuotaExceededError");
    queueMicrotask(() => tx.onabort?.());
    return {};
  };
  const tx: FakeTransaction = {
    objectStore: () => objectStore(store, writable, ask, askPut),
  };
  return tx;
}

function objectStore(
  { rows, keyPath }: Store,
  writable: boolean,
  ask: (run: () => unknown) => FakeRequest,
  askPut: (run: () => unknown) => FakeRequest,
) {
  const inside = (range?: Range) =>
    rows.filter(
      ({ key }) =>
        !range ||
        (compare(key, range.lower) >= 0 && compare(key, range.upper) <= 0),
    );
  const mayWrite = () => {
    if (!writable) throw new DOMException("Read-only", "ReadOnlyError");
  };
  const remove = (key: Key) => {
    const at = rows.findIndex((r) => compare(r.key, key) === 0);
    if (at >= 0) rows.splice(at, 1);
  };
  return {
    put(value: unknown, givenKey?: unknown) {
      mayWrite();
      const key = keyPath
        ? (value as Record<string, unknown>)[keyPath]
        : givenKey;
      const row = { key: valid(key), value: structuredClone(value) };
      return askPut(() => {
        remove(row.key);
        rows.push(row);
        rows.sort((a, b) => compare(a.key, b.key));
        return row.key;
      });
    },
    get(givenKey: unknown) {
      const key = valid(givenKey);
      return ask(() =>
        structuredClone(rows.find((r) => compare(r.key, key) === 0)?.value),
      );
    },
    delete(which: unknown) {
      mayWrite();
      if (typeof which === "object" && which !== null && "lower" in which)
        return ask(() =>
          inside(which as Range).forEach(({ key }) => remove(key)),
        );
      const key = valid(which);
      return ask(() => remove(key));
    },
    getAllKeys: (range?: Range) => ask(() => inside(range).map((r) => r.key)),
    getAll: (range?: Range) =>
      ask(() => inside(range).map((r) => structuredClone(r.value))),
  };
}

/** The two globals; what is stored lasts as long as this object. */
export function fakeIndexedDb() {
  const databases = new Map<string, Map<string, Store>>();
  /** Transactions that may still write before the app is closed. */
  let writesLeft = Infinity;
  let full = false;
  const open = (name: string) =>
    request((req) => {
      const isNew = !databases.has(name);
      const stores = databases.get(name) ?? new Map<string, Store>();
      databases.set(name, stores);
      const db = {
        objectStoreNames: { contains: (s: string) => stores.has(s) },
        close: () => {},
        createObjectStore: (s: string, options?: { keyPath?: string }) =>
          void stores.set(s, { rows: [], keyPath: options?.keyPath }),
        transaction: (s: string, mode = "readonly") => {
          const store = stores.get(s);
          if (!store) throw new DOMException("No such store", "NotFoundError");
          const writable = mode === "readwrite";
          const live = writesLeft > 0;
          if (writable) writesLeft -= 1;
          return transaction(store, writable, live, () => full);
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
    /** From now on the device has no room for anything more, or has it again. */
    fillUp: (isFull = true) => {
      full = isFull;
    },
    /** The keys of everything that is stored. */
    keys: () =>
      [...databases.values()].flatMap((stores) =>
        [...stores.values()].flatMap(({ rows }) => rows.map((r) => r.key)),
      ),
    /**
     * Run `step`, with the app closed right after the first transaction that
     * may write: nothing later is stored or answered.
     */
    closeAfterOneWrite: async (step: () => Promise<unknown>) => {
      writesLeft = 1;
      void step();
      // Longer than all requests of the step, which call back at once.
      await new Promise((resolve) => setTimeout(resolve));
      writesLeft = Infinity;
    },
  };
}
