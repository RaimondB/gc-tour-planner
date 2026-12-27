// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { IMPORT_REFUSALS, IMPORT_TEXTS } from "@gctp/shared/gpx";

import type { ImportBatch } from "./use-import-batch.js";
import type { BatchFile } from "../../lib/gpx-batch.js";
import { cachesChanged } from "../../lib/refresh.js";
import type { UploadGpxResult } from "../../lib/api.js";
import type * as ApiModule from "../../lib/api.js";

const uploadGpx = vi.fn();
const uploadGpxZip = vi.fn();
vi.mock("../../lib/api.js", async (orig) => ({
  ...(await orig<typeof ApiModule>()),
  uploadGpx: (...args: unknown[]) => uploadGpx(...args),
  uploadGpxZip: (...args: unknown[]) => uploadGpxZip(...args),
}));

const { ApiError } = await import("../../lib/api.js");
const { goOnTime, useImportBatch, uploadUnits } = await import(
  "./use-import-batch.js"
);
const { ImportResults } = await import("./ImportResults.js");

afterEach(cleanup);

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
  /**
   * The complete list, once for the whole batch: everything that shows caches,
   * and the panel's latest import (FR-I22).
   */
  const expectOneRefresh = () => {
    const other = new QueryClient();
    const expected = vi.spyOn(other, "invalidateQueries");
    cachesChanged(other);
    void other.invalidateQueries({ queryKey: ["latest-import"] });
    const sorted = (calls: unknown[][]) =>
      calls.map((args) => JSON.stringify(args)).sort();
    expect(sorted(invalidate.mock.calls)).toEqual(sorted(expected.mock.calls));
  };
  return {
    invalidate,
    expectOneRefresh,
    ...renderHook(() => useImportBatch(), { wrapper }),
  };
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
          message: "This file is damaged or incomplete. Download it again.",
        },
      ],
    });
    const { result: hook, expectOneRefresh } = setup();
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
      error: "This file is damaged or incomplete. Download it again.",
    });
    expectOneRefresh();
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
    const { result: hook, expectOneRefresh } = setup();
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
    expectOneRefresh();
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
    const { result: hook, invalidate, expectOneRefresh } = setup();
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
    expectOneRefresh();
  });
});

/** What the server answers when a limit refuses an upload (FR-I25). */
const hourFull = (retryAfterS = 600) =>
  new ApiError(
    429,
    "/gpx/upload",
    JSON.stringify({
      statusCode: 429,
      code: IMPORT_REFUSALS.hourFull,
      message: IMPORT_TEXTS.hourFull,
    }),
    retryAfterS,
  );
const tooManyWaiting = () =>
  new ApiError(
    429,
    "/gpx/upload",
    JSON.stringify({
      statusCode: 429,
      code: IMPORT_REFUSALS.tooManyWaiting,
      message: IMPORT_TEXTS.tooManyWaiting,
    }),
  );
const refused = (message: string) =>
  new ApiError(
    400,
    "/gpx/upload",
    JSON.stringify({ statusCode: 400, error: "Bad Request", message }),
  );

describe("useImportBatch and the limits on imports (FR-I25)", () => {
  const opts = { solvedCoordinates: false };
  const statuses = (hook: { current: ImportBatch }) =>
    hook.current.items.map((i) => i.status);

  beforeEach(() => {
    uploadGpx.mockReset();
    uploadGpxZip.mockReset();
  });

  it("stops 150 files at 100, and has them all in after a second round", async () => {
    // Counts like the server: 100 new files, duplicates are free.
    const stored = new Set<string>();
    let left = 100;
    uploadGpx.mockImplementation(async (file: File) => {
      if (left === 0) throw hourFull();
      if (stored.has(file.name)) return result({ duplicate: true });
      left--;
      stored.add(file.name);
      return result();
    });
    const files = Array.from({ length: 150 }, (_, i) =>
      bf(`${i}.gpx`, "caches"),
    );
    const { result: hook, expectOneRefresh } = setup();
    await act(() => hook.current.run(files, opts));
    expect(uploadGpx).toHaveBeenCalledTimes(101);
    expect(statuses(hook)).toEqual([
      ...Array<string>(100).fill("done"),
      ...Array<string>(50).fill("notYet"),
    ]);
    expect(hook.current.hourFull).not.toBeNull();
    expect(hook.current.running).toBe(false);
    expectOneRefresh();

    left = 100;
    await act(() => hook.current.run(files, opts));
    expect(statuses(hook)).toEqual(Array<string>(150).fill("done"));
    expect(stored.size).toBe(150);
    expect(hook.current.hourFull).toBeNull();
  });

  it("keeps the result of every file before the stop, also of the ones not imported", async () => {
    uploadGpx
      .mockResolvedValueOnce(result())
      .mockRejectedValueOnce(refused(IMPORT_TEXTS.tooManyPoints))
      .mockRejectedValue(hourFull());
    const { result: hook } = setup();
    await act(() =>
      hook.current.run(
        [
          bf("a.gpx", "caches"),
          bf("b.gpx", "caches"),
          bf("c.gpx", "caches"),
          bf("d.gpx", "caches"),
          bf("x.txt", "rejected"),
        ],
        opts,
      ),
    );
    expect(statuses(hook)).toEqual([
      "done",
      "error",
      "notYet",
      "notYet",
      "rejected",
    ]);
    expect(hook.current.items[1]!.error).toBe(IMPORT_TEXTS.tooManyPoints);
  });

  it("a refused zip: none of its files is imported yet, and nothing more is sent", async () => {
    const pq = { name: "123.zip", blob: new Blob(["zip"]) };
    uploadGpxZip.mockRejectedValue(hourFull());
    const { result: hook, invalidate } = setup();
    await act(() =>
      hook.current.run(
        [
          bf("123.gpx", "caches", pq),
          bf("123-wpts.gpx", "waypoints", pq),
          bf("loose.gpx", "caches"),
        ],
        opts,
      ),
    );
    expect(statuses(hook)).toEqual(["notYet", "notYet", "notYet"]);
    expect(uploadGpx).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("too many waiting: that file says so, and the next one goes on", async () => {
    uploadGpx
      .mockRejectedValueOnce(tooManyWaiting())
      .mockResolvedValueOnce(result());
    const { result: hook } = setup();
    await act(() =>
      hook.current.run([bf("a.gpx", "caches"), bf("b.gpx", "caches")], opts),
    );
    expect(statuses(hook)).toEqual(["error", "done"]);
    expect(hook.current.items[0]!.error).toBe(IMPORT_TEXTS.tooManyWaiting);
    expect(hook.current.hourFull).toBeNull();
  });

  it.each([
    IMPORT_TEXTS.tooManyPoints,
    IMPORT_TEXTS.tooSlow,
    IMPORT_TEXTS.accountFull,
  ])("shows the server's own words: %s", async (text) => {
    uploadGpx.mockRejectedValue(refused(text));
    const { result: hook } = setup();
    await act(() => hook.current.run([bf("a.gpx", "caches")], opts));
    expect(hook.current.items[0]).toMatchObject({
      status: "error",
      error: text,
    });
  });

  it("'upload anyway' in a full hour: the message, and the row stays as it was", async () => {
    uploadGpx.mockResolvedValueOnce(result({ duplicate: true }));
    const { result: hook } = setup();
    await act(() => hook.current.run([bf("a.gpx", "caches")], opts));
    const before = hook.current.items[0];

    uploadGpx.mockRejectedValueOnce(hourFull());
    await act(() => hook.current.force(0));
    expect(hook.current.hourFull).not.toBeNull();
    expect(hook.current.items[0]).toEqual(before);
    expect(hook.current.running).toBe(false);

    // Another problem doesn't mean that the hour has room again.
    uploadGpx.mockRejectedValueOnce(new TypeError("no connection"));
    await act(() => hook.current.force(0));
    expect(hook.current.hourFull).not.toBeNull();

    uploadGpx.mockResolvedValueOnce(result());
    await act(() => hook.current.force(0));
    expect(hook.current.items[0]!.status).toBe("done");
    expect(hook.current.hourFull).toBeNull();
  });

  describe("the keyboard focus after 'upload anyway' in a full hour", () => {
    /** Two files uploaded before, with the answer to the next upload in hand. */
    async function twoDuplicates() {
      uploadGpx.mockResolvedValue(result({ duplicate: true }));
      const files = [bf("a.gpx", "caches"), bf("b.gpx", "caches")];
      const List = () => {
        const batch = useImportBatch();
        return (
          <>
            <button onClick={() => void batch.run(files, opts)}>Start</button>
            <ImportResults
              items={batch.items}
              hourFull={batch.hourFull}
              onForce={(i) => void batch.force(i)}
              disabled={batch.running}
            />
          </>
        );
      };
      render(
        <QueryClientProvider client={new QueryClient()}>
          <List />
        </QueryClientProvider>,
      );
      fireEvent.click(screen.getByText("Start"));
      const button = (await screen.findAllByText("Upload anyway"))[1]!;
      await waitFor(() =>
        expect(button.getAttribute("aria-disabled")).not.toBe("true"),
      );
      uploadGpx.mockReset();
      let refuse = () => {};
      uploadGpx.mockReturnValue(
        new Promise((_, reject) => (refuse = () => reject(hourFull()))),
      );
      button.focus();
      fireEvent.click(button);
      return {
        button,
        refuse: async () => {
          refuse();
          await screen.findByText(/^You can import 100 files an hour/);
        },
      };
    }

    it("stays on the same button", async () => {
      const { button, refuse } = await twoDuplicates();
      await refuse();
      expect(document.activeElement).toBe(button);
      expect(button.isConnected).toBe(true);
      expect(button.textContent).toBe("Upload anyway");
    });

    it("isn't taken back when the user has moved it", async () => {
      const { refuse } = await twoDuplicates();
      screen.getByText("Start").focus();
      await refuse();
      expect(document.activeElement).toBe(screen.getByText("Start"));
    });

    it("while uploading, the button says so and does nothing", async () => {
      const { button, refuse } = await twoDuplicates();
      expect(button.textContent).toBe("Uploading…");
      fireEvent.click(button);
      expect(uploadGpx).toHaveBeenCalledTimes(1);
      await refuse();
    });
  });

  it("closing the list takes the message with it", async () => {
    uploadGpx.mockRejectedValue(hourFull());
    const { result: hook } = setup();
    await act(() => hook.current.run([bf("a.gpx", "caches")], opts));
    expect(hook.current.hourFull).not.toBeNull();
    act(() => hook.current.reset());
    expect(hook.current.hourFull).toBeNull();
  });
});

describe("goOnTime", () => {
  const at = (h: number, m: number, s: number, ms = 0) =>
    new Date(2026, 11, 27, h, m, s, ms);

  it("rounds up to the next whole minute", () => {
    expect(goOnTime(600, at(14, 24, 1))).toEqual(at(14, 35, 0));
    expect(goOnTime(1, at(14, 34, 59, 1))).toEqual(at(14, 36, 0));
  });

  it("leaves a whole minute as it is", () => {
    expect(goOnTime(600, at(14, 25, 0))).toEqual(at(14, 35, 0));
  });

  it("goes past midnight", () => {
    expect(goOnTime(3000, at(23, 30, 30))).toEqual(
      new Date(2026, 11, 28, 0, 21, 0),
    );
  });

  it("without a time from the server: the longest it can take", () => {
    expect(goOnTime(undefined, at(14, 0, 0))).toEqual(at(15, 0, 0));
  });
});
