// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setCurrentAccount } from "./account-storage.js";
import { fakeCacheStorage } from "./fake-cache-storage.js";
import {
  SHARED_BATCH_MAX_AGE_MS as DAY,
  SHARED_CACHE,
  SHARED_STAGED_EVENT,
  deleteSharedBatch,
  labelSharedBatches,
  stageSharedFiles,
  sweepSharedBatches,
} from "./shared-files.js";

let fake: ReturnType<typeof fakeCacheStorage>;

/** `account` as older versions stored it: "" = nobody signed in, null = not recorded. */
async function stage(
  id: string,
  at: number,
  names: string[],
  account: string | null = "anna",
) {
  const cache = await fake.storage.open(SHARED_CACHE);
  await Promise.all(
    names.map((n, i) =>
      cache.put(
        `/_shared/${id}/${i}/${encodeURIComponent(n)}`,
        new Response(`body of ${n}`, {
          headers: {
            "X-Gctp-Shared-At": String(at),
            ...(account === null ? {} : { "X-Gctp-Account": account }),
          },
        }),
      ),
    ),
  );
}

beforeEach(() => {
  fake = fakeCacheStorage();
  vi.stubGlobal("caches", fake.storage);
  setCurrentAccount("anna");
});

const ids = async (now: number) =>
  (await sweepSharedBatches(now)).map((b) => b.id);
afterEach(() => vi.unstubAllGlobals());

describe("shared files", () => {
  it("lists staged batches oldest first, files in shared order, names decoded", async () => {
    await stage("b", 2000, ["two.gpx"]);
    await stage("a", 1000, ["PQ 123.zip", "view (1).gpx"]);
    const batches = await sweepSharedBatches(3000);
    expect(batches.map((b) => b.id)).toEqual(["a", "b"]);
    expect(batches[0]!.files.map((f) => f.name)).toEqual([
      "PQ 123.zip",
      "view (1).gpx",
    ]);
    expect(await batches[0]!.files[1]!.blob.text()).toBe(
      "body of view (1).gpx",
    );
  });

  it("deletes one batch and leaves the others", async () => {
    await stage("a", 1000, ["x.gpx", "y.gpx"]);
    await stage("b", 2000, ["z.gpx"]);
    await deleteSharedBatch("a");
    expect(await ids(3000)).toEqual(["b"]);
  });

  it("sweeps batches older than the max age, also another account's", async () => {
    await stage("old", 1000, ["x.gpx"]);
    await stage("ben", 1000, ["x.gpx"], "ben");
    await stage("new", 9000, ["y.gpx"]);
    expect(await ids(DAY + 5000)).toEqual(["new"]);
    expect(fake.stores.get(SHARED_CACHE)?.size).toBe(1);
  });

  it("are only for the account that shared them", async () => {
    await stage("a", 1000, ["x.gpx"]);
    setCurrentAccount("ben");
    expect(await ids(2000)).toEqual([]);
    setCurrentAccount(null);
    expect(await ids(2000)).toEqual([]);
    setCurrentAccount("anna");
    expect(await ids(2000)).toEqual(["a"]);
  });

  it("shared while nobody was signed in, in an older version, are removed", async () => {
    await stage("waiting", 1000, ["x.gpx"], "");
    // That version gave them to who signed in next, with this header.
    const cache = await fake.storage.open(SHARED_CACHE);
    await cache.put(
      "/_shared/taken/0/y.gpx",
      new Response("", {
        headers: {
          "X-Gctp-Shared-At": "1000",
          "X-Gctp-Account": "anna",
          "X-Gctp-Shared-Signed-Out": "1",
        },
      }),
    );
    await stage("own", 1000, ["z.gpx"]);
    expect(await ids(1000)).toEqual(["own"]);
    expect(fake.stores.get(SHARED_CACHE)?.size).toBe(1);
  });

  it("aren't stored while nobody is signed in", async () => {
    setCurrentAccount(null);
    expect(await stageSharedFiles([new File(["x"], "x.gpx")])).toBe(false);
    expect(fake.stores.get(SHARED_CACHE)?.size ?? 0).toBe(0);
  });

  it("from an older version go to the last user, or are removed", async () => {
    await stage("a", 1000, ["x.gpx"], null);
    expect(await ids(2000)).toEqual([]);
    await labelSharedBatches("anna");
    expect(await ids(2000)).toEqual(["a"]);
    await stage("b", 1000, ["x.gpx"], null);
    await labelSharedBatches(null);
    expect(fake.stores.get(SHARED_CACHE)?.size).toBe(1);
  });

  it("stay at a change to their own account, and when shared after it", async () => {
    // Its own copy of the module, which remembers the change.
    vi.resetModules();
    const { keepSharedBatchesOf } = await import("./shared-files.js");
    await stage("own", 1000, ["x.gpx"], "ben");
    await stage("other", 1000, ["x.gpx"]);
    await stage("later", 3000, ["x.gpx"], "ben");
    expect(await keepSharedBatchesOf("ben", "anna", 2000)).toBe(true);
    setCurrentAccount("ben");
    expect(await ids(4000)).toEqual(["own", "later"]);
    expect(fake.stores.get(SHARED_CACHE)?.size).toBe(2);
    // A sign-out also ends the wait of the account's own.
    expect(await keepSharedBatchesOf(null, "ben", 2000)).toBe(true);
    expect(await ids(4000)).toEqual(["later"]);
  });

  it("stages in-app picked files in the share layout and announces them", async () => {
    const win = new EventTarget();
    const heard = vi.fn();
    win.addEventListener(SHARED_STAGED_EVENT, heard);
    vi.stubGlobal("window", win);
    const ok = await stageSharedFiles(
      [new File(["zip"], "PQ 1.zip"), new File(["gpx"], "a.gpx")],
      5000,
    );
    expect(ok).toBe(true);
    expect(heard).toHaveBeenCalledTimes(1);
    const [batch] = await sweepSharedBatches(6000);
    expect(batch?.sharedAt).toBe(5000);
    expect(batch?.files.map((f) => f.name)).toEqual(["PQ 1.zip", "a.gpx"]);
  });

  it("returns nothing when Cache Storage is unavailable", async () => {
    vi.stubGlobal("caches", undefined);
    expect(await sweepSharedBatches()).toEqual([]);
  });
});
