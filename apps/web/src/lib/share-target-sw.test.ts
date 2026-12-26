// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment node

import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tellServiceWorker } from "./local-data.js";
import { setCurrentAccount } from "./account-storage.js";
import { fakeCacheStorage } from "./fake-cache-storage.js";
import { SHARED_CACHE, sweepSharedBatches } from "./shared-files.js";

/**
 * Runs public/share-target-sw.js in a fake SW global and drives its fetch
 * listener, then reads the staged files back through lib/shared-files.ts, so
 * the two sides of the cache layout are tested together.
 */
const ORIGIN = "https://app.test";
const SCRIPT = readFileSync(
  new URL("../../public/share-target-sw.js", import.meta.url),
  "utf8",
);

let fake: ReturnType<typeof fakeCacheStorage>;
let listener: (event: unknown) => void;

afterEach(() => vi.unstubAllGlobals());

beforeEach(() => {
  fake = fakeCacheStorage(ORIGIN);
  // lib/shared-files.ts reads the global; the SW script gets it via its context.
  vi.stubGlobal("caches", fake.storage);
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, fn: (e: unknown) => void) => {
      if (type === "fetch") listener = fn;
    },
  };
  runInNewContext(SCRIPT, {
    self,
    caches: fake.storage,
    Response,
    URL,
    String,
    Date,
    Math,
    Promise,
    encodeURIComponent,
  });
});

/** Dispatch a request; resolves to the response, or null if not handled. */
async function dispatch(req: Request): Promise<Response | null> {
  let responded: Promise<Response> | null = null;
  listener({
    request: req,
    respondWith: (p: Promise<Response>) => (responded = p),
  });
  return responded ? await responded : null;
}

function share(files: File[]): Request {
  const form = new FormData();
  for (const f of files) form.append("files", f);
  return new Request(`${ORIGIN}/share-target`, { method: "POST", body: form });
}

describe("share-target-sw.js", () => {
  it("stages shared files and redirects to the app with the batch id", async () => {
    setCurrentAccount("anna");
    await tellServiceWorker("anna");
    const res = await dispatch(
      share([
        new File(["<gpx/>"], "123.zip", { type: "application/zip" }),
        new File(["<gpx>v</gpx>"], "view.gpx"),
      ]),
    );
    expect(res?.status).toBe(303);
    const loc = new URL(res!.headers.get("location")!);
    expect(loc.pathname).toBe("/");
    const id = loc.searchParams.get("share");
    const [batch] = await sweepSharedBatches();
    expect(batch?.id).toBe(id);
    expect(batch?.files.map((f) => f.name)).toEqual(["123.zip", "view.gpx"]);
    expect(await batch!.files[1]!.blob.text()).toBe("<gpx>v</gpx>");
  });

  it("records who was signed in", async () => {
    await tellServiceWorker("anna");
    await dispatch(share([new File(["<gpx/>"], "a.gpx")]));
    setCurrentAccount("ben");
    expect(await sweepSharedBatches()).toEqual([]);
    setCurrentAccount("anna");
    expect(await sweepSharedBatches()).toHaveLength(1);
  });

  it("stores nothing while nobody is signed in, also not the second time", async () => {
    for (const signedOut of [false, true, true]) {
      if (signedOut) await tellServiceWorker(null);
      const res = await dispatch(share([new File(["<gpx/>"], "a.gpx")]));
      expect(res?.status).toBe(303);
      expect(res?.headers.get("location")).toBe(`${ORIGIN}/?share=failed`);
      expect(fake.stores.get(SHARED_CACHE)?.size ?? 0).toBe(0);
    }
  });

  it("removes the file when the account ends while it is being stored", async () => {
    await tellServiceWorker("anna");
    const cache = await fake.storage.open(SHARED_CACHE);
    const opened = vi.spyOn(fake.storage, "open");
    opened.mockImplementation(async (name) => {
      if (name !== SHARED_CACHE) return cache;
      return {
        ...cache,
        put: async (key: string, res: Response) => {
          await cache.put(key, res);
          opened.mockRestore();
          await tellServiceWorker(null);
        },
      } as Cache;
    });
    const res = await dispatch(share([new File(["<gpx/>"], "a.gpx")]));
    expect(res?.headers.get("location")).toBe(`${ORIGIN}/?share=failed`);
    expect(fake.stores.get(SHARED_CACHE)?.size).toBe(0);
  });

  it("redirects with share=empty when no files arrived", async () => {
    await tellServiceWorker("anna");
    const res = await dispatch(share([]));
    expect(new URL(res!.headers.get("location")!).search).toBe("?share=empty");
  });

  it("ignores GETs and other paths", async () => {
    expect(await dispatch(new Request(`${ORIGIN}/share-target`))).toBeNull();
    expect(
      await dispatch(new Request(`${ORIGIN}/api/x`, { method: "POST" })),
    ).toBeNull();
  });
});
