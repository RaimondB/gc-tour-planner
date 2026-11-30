// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Test-only in-memory CacheStorage (keys normalised to absolute URLs, like
 * the real one). Enough of the API for the shared-files code paths.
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
  return { storage: { open } as unknown as CacheStorage, stores };
}
