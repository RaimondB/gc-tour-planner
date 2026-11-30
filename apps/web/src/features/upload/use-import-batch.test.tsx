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
vi.mock("../../lib/api.js", async (orig) => ({
  ...(await orig<typeof ApiModule>()),
  uploadGpx: (...args: unknown[]) => uploadGpx(...args),
}));

const { useImportBatch } = await import("./use-import-batch.js");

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
  },
  myFinds: false,
  duplicate: false,
  ...over,
});

const bf = (name: string, kind: BatchFile["kind"]): BatchFile => ({
  name,
  kind,
  blob: new Blob(["<gpx/>"]),
  fromZip: null,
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

describe("useImportBatch", () => {
  beforeEach(() => uploadGpx.mockReset());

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
    expect(invalidate).toHaveBeenCalledTimes(1);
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
    expect(invalidate).toHaveBeenCalledTimes(1);
  });
});
