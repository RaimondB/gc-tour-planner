// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Test-only in-memory CacheStorage (keys normalised to absolute URLs, like
 * the real one). Enough of the API for the code that uses it.
 */
export function fakeCacheStorage(origin = "https://app.test") {
  const stores = new Map<string, Map<string, Response>>();
  const abs = (req: RequestInfo | URL): string =>
    new URL(req instanceof Request ? req.url : String(req), origin).href;
  const open = async (name: string) => {
    let store = stores.get(name);
    if (!store) stores.set(name, (store = new Map()));
    const s = store;
    return {
      put: async (req: RequestInfo | URL, res: Response) => {
        s.set(abs(req), res);
      },
      match: async (req: RequestInfo | URL) => s.get(abs(req))?.clone(),
      keys: async () => [...s.keys()].map((url) => new Request(url)),
      delete: async (req: RequestInfo | URL) => s.delete(abs(req)),
    };
  };
  const match = async (
    req: RequestInfo | URL,
    { cacheName }: MultiCacheQueryOptions = {},
  ) =>
    [...stores]
      .filter(([name]) => cacheName === undefined || name === cacheName)
      .map(([, s]) => s.get(abs(req))?.clone())
      .find((res) => res !== undefined);
  const storage = {
    open,
    match,
    delete: async (name: string) => stores.delete(name),
    keys: async () => [...stores.keys()],
  };
  return { storage: storage as unknown as CacheStorage, stores };
}
