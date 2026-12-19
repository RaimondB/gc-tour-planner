// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

import type { BatchFile } from "../../lib/gpx-batch.js";
import type { UploadGpxResult } from "../../lib/api.js";
import type * as ApiModule from "../../lib/api.js";

const uploadGpx = vi.fn();
const uploadGpxZip = vi.fn();
vi.mock("../../lib/api.js", async (orig) => ({
  ...(await orig<typeof ApiModule>()),
  uploadGpx: (...args: unknown[]) => uploadGpx(...args),
  uploadGpxZip: (...args: unknown[]) => uploadGpxZip(...args),
}));

const { useImportBatch, uploadUnits } = await import("./use-import-batch.js");

const result = (over: Partial<UploadGpxResult> = {}): UploadGpxResult => ({
  uploadId: "u",
  cachesUpserted: 1,
  waypointsInserted: 0,
  findsRecorded: 0,
  warnings: [],
  stats: {
    total: 1,
    byType: {},
    disabled: 0,
    archived: 0,
    new: 1,
    updated: 0,
    stale: 0,
    exportedAt: null,
    probablyArchived: { marked: 0, removed: 0 },
  },
  myFinds: false,
  duplicate: false,
  ...over,
});

const bf = (
  name: string,
  kind: BatchFile["kind"],
  zip: { name: string; blob: Blob } | null = null,
): BatchFile => ({
  name,
  kind,
  blob: new Blob(["<gpx/>"]),
  fromZip: zip?.name ?? null,
  zip: zip?.blob ?? null,
  adventureLab: false,
  cacheCount: 0,
  reason: kind === "rejected" ? "Not a GPX file" : null,
});

function setup() {
  const client = new QueryClient();
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { invalidate, ...renderHook(() => useImportBatch(), { wrapper }) };
}

describe("uploadUnits", () => {
  const pq = { name: "123.zip", blob: new Blob(["zip-a"]) };
  const wptsOnly = { name: "w.zip", blob: new Blob(["zip-b"]) };

  it("sends a zip once, units holding caches first", () => {
    const units = uploadUnits([
      bf("w-wpts.gpx", "waypoints", wptsOnly),
      bf("123-wpts.gpx", "waypoints", pq),
      bf("123.gpx", "caches", pq),
      bf("junk.gpx", "rejected", pq),
      bf("view.gpx", "caches"),
      bf("loose-wpts.gpx", "waypoints"),
    ]);
    expect(units).toEqual([
      { zip: pq.blob, zipName: "123.zip", indices: [1, 2] },
      { index: 4 },
      { zip: wptsOnly.blob, zipName: "w.zip", indices: [0] },
      { index: 5 },
    ]);
  });
});

describe("useImportBatch", () => {
  beforeEach(() => {
    uploadGpx.mockReset();
    uploadGpxZip.mockReset();
  });

  it("uploads a zip as one request and maps its members back to rows", async () => {
    const pq = { name: "123.zip", blob: new Blob(["zip"]) };
    uploadGpxZip.mockResolvedValue({
      files: [
        {
          name: "123.gpx",
          kind: "caches",
          status: "done",
          result: result(),
          message: null,
        },
        {
          name: "123-wpts.gpx",
          kind: "waypoints",
          status: "error",
          result: null,
          message: "Failed to parse GPX: boom",
        },
      ],
    });
    const { result: hook, invalidate } = setup();
    await act(() =>
      hook.current.run(
        [bf("123-wpts.gpx", "waypoints", pq), bf("123.gpx", "caches", pq)],
        { solvedCoordinates: true },
      ),
    );
    expect(uploadGpxZip).toHaveBeenCalledTimes(1);
    expect(uploadGpxZip).toHaveBeenCalledWith(pq.blob, "123.zip", {
      solvedCoordinates: true,
    });
    expect(uploadGpx).not.toHaveBeenCalled();
    const byName = Object.fromEntries(
      hook.current.items.map((i) => [i.file.name, i]),
    );
    expect(byName["123.gpx"]!.status).toBe("done");
    expect(byName["123-wpts.gpx"]).toMatchObject({
      status: "error",
      error: "Failed to parse GPX: boom",
    });
    // The map's caches and the panel's latest import (FR-I22).
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["caches"] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["latest-import"] });
    expect(invalidate).toHaveBeenCalledTimes(2);
  });

  it("marks every member of a zip failed when its request fails", async () => {
    const pq = { name: "123.zip", blob: new Blob(["zip"]) };
    uploadGpxZip.mockRejectedValue(new Error("offline"));
    const { result: hook } = setup();
    await act(() =>
      hook.current.run(
        [bf("123.gpx", "caches", pq), bf("123-wpts.gpx", "waypoints", pq)],
        { solvedCoordinates: false },
      ),
    );
    expect(hook.current.items.map((i) => i.status)).toEqual(["error", "error"]);
    expect(hook.current.running).toBe(false);
  });

  it("uploads cache files before waypoint files and skips rejected ones", async () => {
    uploadGpx.mockResolvedValue(result());
    const { result: hook, invalidate } = setup();
    await act(() =>
      hook.current.run(
        [
          bf("1-wpts.gpx", "waypoints"),
          bf("x.txt", "rejected"),
          bf("1.gpx", "caches"),
        ],
        { solvedCoordinates: true },
      ),
    );
    expect(uploadGpx.mock.calls.map(([f]) => (f as File).name)).toEqual([
      "1.gpx",
      "1-wpts.gpx",
    ]);
    expect(uploadGpx.mock.calls[0]![1]).toMatchObject({
      solvedCoordinates: true,
      force: false,
    });
    expect(hook.current.items.map((i) => i.status)).toEqual([
      "done",
      "done",
      "rejected",
    ]);
    // The map's caches and the panel's latest import (FR-I22).
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["caches"] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["latest-import"] });
    expect(invalidate).toHaveBeenCalledTimes(2);
  });

  it("keeps going after a failed file and reports it", async () => {
    uploadGpx
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce(result());
    const { result: hook } = setup();
    await act(() =>
      hook.current.run([bf("a.gpx", "caches"), bf("b.gpx", "caches")], {
        solvedCoordinates: false,
      }),
    );
    expect(hook.current.items.map((i) => i.status)).toEqual(["error", "done"]);
    expect(hook.current.items[0]!.error).toContain("boom");
    expect(hook.current.running).toBe(false);
  });

  it("doesn't invalidate the map when every file was a duplicate, and force re-uploads one", async () => {
    uploadGpx.mockResolvedValue(result({ duplicate: true }));
    const { result: hook, invalidate } = setup();
    await act(() =>
      hook.current.run([bf("a.gpx", "caches")], { solvedCoordinates: false }),
    );
    expect(invalidate).not.toHaveBeenCalled();
    uploadGpx.mockResolvedValue(result());
    await act(() => hook.current.force(0));
    expect(uploadGpx).toHaveBeenLastCalledWith(expect.any(File), {
      force: true,
      solvedCoordinates: false,
    });
    // The map's caches and the panel's latest import (FR-I22).
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["caches"] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["latest-import"] });
    expect(invalidate).toHaveBeenCalledTimes(2);
  });
});
