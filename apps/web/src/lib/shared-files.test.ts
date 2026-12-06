// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeCacheStorage } from "./fake-cache-storage.js";
import {
  SHARED_CACHE,
  SHARED_STAGED_EVENT,
  deleteSharedBatch,
  listSharedBatches,
  stageSharedFiles,
  sweepSharedBatches,
} from "./shared-files.js";

let fake: ReturnType<typeof fakeCacheStorage>;

async function stage(id: string, at: number, names: string[]) {
  const cache = await fake.storage.open(SHARED_CACHE);
  await Promise.all(
    names.map((n, i) =>
      cache.put(
        `/_shared/${id}/${i}/${encodeURIComponent(n)}`,
        new Response(`body of ${n}`, {
          headers: { "X-Gctp-Shared-At": String(at) },
        }),
      ),
    ),
  );
}

beforeEach(() => {
  fake = fakeCacheStorage();
  vi.stubGlobal("caches", fake.storage);
});
afterEach(() => vi.unstubAllGlobals());

describe("shared files", () => {
  it("lists staged batches oldest first, files in shared order, names decoded", async () => {
    await stage("b", 2000, ["two.gpx"]);
    await stage("a", 1000, ["PQ 123.zip", "view (1).gpx"]);
    const batches = await listSharedBatches();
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
    expect((await listSharedBatches()).map((b) => b.id)).toEqual(["b"]);
  });

  it("sweeps batches older than the max age", async () => {
    await stage("old", 1000, ["x.gpx"]);
    await stage("new", 9000, ["y.gpx"]);
    const left = await sweepSharedBatches(10_000, 5000);
    expect(left.map((b) => b.id)).toEqual(["new"]);
    expect((await listSharedBatches()).map((b) => b.id)).toEqual(["new"]);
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
    const [batch] = await listSharedBatches();
    expect(batch?.sharedAt).toBe(5000);
    expect(batch?.files.map((f) => f.name)).toEqual(["PQ 1.zip", "a.gpx"]);
  });

  it("returns nothing when Cache Storage is unavailable", async () => {
    vi.stubGlobal("caches", undefined);
    expect(await listSharedBatches()).toEqual([]);
  });
});
