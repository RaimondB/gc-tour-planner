// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { setCurrentAccount } from "../../lib/account-storage.js";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { IMPORT_REFUSALS, IMPORT_TEXTS } from "@gctp/shared/gpx";

import type { SharedBatch } from "../../lib/shared-files.js";
import type * as ApiModule from "../../lib/api.js";

const uploadGpx = vi.fn();
const sweep = vi.fn<() => Promise<SharedBatch[]>>();
const del = vi.fn<(id: string) => Promise<void>>();
let online = true;

vi.mock("../../lib/api.js", async (orig) => ({
  ...(await orig<typeof ApiModule>()),
  uploadGpx: (...a: unknown[]) => uploadGpx(...a),
}));
vi.mock("../../lib/shared-files.js", () => ({
  SHARED_STAGED_EVENT: "gctp:shared-staged",
  sweepSharedBatches: () => sweep(),
  deleteSharedBatch: (id: string) => del(id),
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("../shell/ConnectivityProvider.js", () => ({
  useOnline: () => online,
}));

const { ApiError } = await import("../../lib/api.js");
const { SharedImportDialog } = await import("./SharedImportDialog.js");

const GS = 'xmlns:groundspeak="http://www.groundspeak.com/cache/1/0/1"';
const CACHES = `<gpx ${GS}><wpt lat="1" lon="1"><name>GC1</name><groundspeak:cache id="1"/></wpt></gpx>`;
const WPTS = `<gpx><wpt lat="1" lon="1"><name>PK0001</name><sym>Parking Area</sym></wpt></gpx>`;

const BATCH: SharedBatch = {
  id: "b1",
  sharedAt: 1,
  files: [
    { name: "123-wpts.gpx", blob: new Blob([WPTS]) },
    { name: "123.gpx", blob: new Blob([CACHES]) },
    { name: "photo.jpg", blob: new Blob(["\xff\xd8 not gpx"]) },
  ],
};

const OK = {
  uploadId: "u",
  cachesUpserted: 1,
  waypointsInserted: 1,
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
};

function renderDialog() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <SharedImportDialog />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  online = true;
  localStorage.clear();
  setCurrentAccount("anna");
  window.history.replaceState(null, "", "/");
  uploadGpx.mockReset().mockResolvedValue(OK);
  sweep.mockReset().mockResolvedValueOnce([BATCH]).mockResolvedValue([]);
  del.mockReset().mockResolvedValue();
});
afterEach(cleanup);

const uploadedNames = () => uploadGpx.mock.calls.map(([f]) => (f as File).name);

describe("SharedImportDialog", () => {
  it("reviews the staged files, then imports caches before waypoints", async () => {
    renderDialog();
    await screen.findByText("123.gpx");
    expect(screen.getByText(/won't be imported/)).toBeTruthy();
    expect(uploadGpx).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    await screen.findByRole("button", { name: "Done" });
    expect(uploadedNames()).toEqual(["123.gpx", "123-wpts.gpx"]);

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(del).toHaveBeenCalledWith("b1"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("imports straight away when the review is skipped", async () => {
    localStorage.setItem("gctp:account:anna:share.skipReview", "1");
    renderDialog();
    await screen.findByRole("button", { name: "Done" });
    expect(uploadedNames()).toEqual(["123.gpx", "123-wpts.gpx"]);
  });

  it("ticking 'skip next time' doesn't import this batch on the spot", async () => {
    renderDialog();
    await screen.findByText("123.gpx");
    await act(async () => {
      fireEvent.click(screen.getByLabelText("Skip this review next time"));
    });
    expect(localStorage.getItem("gctp:account:anna:share.skipReview")).toBe(
      "1",
    );
    expect(uploadGpx).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Import" })).toBeTruthy();
  });

  it("waits for a connection before importing", async () => {
    online = false;
    renderDialog();
    await screen.findByText(/No connection/);
    expect(
      (screen.getByRole("button", { name: "Import" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it("cancel drops the staged batch without uploading", async () => {
    renderDialog();
    await screen.findByText("123.gpx");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(del).toHaveBeenCalledWith("b1"));
    expect(uploadGpx).not.toHaveBeenCalled();
  });

  it("explains a share the SW never received", async () => {
    window.history.replaceState(null, "", "/?share=failed");
    renderDialog();
    await screen.findByText(/didn't reach GCTP/);
    expect(sweep).not.toHaveBeenCalled();
  });

  it("opens the review when files are staged from inside the app", async () => {
    sweep.mockReset().mockResolvedValueOnce([]).mockResolvedValueOnce([BATCH]);
    renderDialog();
    await waitFor(() => expect(sweep).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => {
      window.dispatchEvent(new Event("gctp:shared-staged"));
    });
    await screen.findByText("123.gpx");
  });

  describe("after a refusal (FR-I25)", () => {
    afterEach(() => void vi.useRealTimers());

    const refusal = (code: string, retryAfterS?: number) =>
      new ApiError(
        429,
        "/gpx/upload",
        JSON.stringify({ code, message: IMPORT_TEXTS.tooManyWaiting }),
        retryAfterS,
      );
    const tryAgain = () => screen.queryByRole("button", { name: "Try again" });

    async function importNow() {
      renderDialog();
      await screen.findByText("123.gpx");
      fireEvent.click(screen.getByRole("button", { name: "Import" }));
      await screen.findByRole("button", { name: "Done" });
    }

    it("a full hour: 'Try again' comes back when the time has passed", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      vi.setSystemTime(new Date(2026, 11, 27, 14, 24, 30));
      uploadGpx.mockRejectedValue(refusal(IMPORT_REFUSALS.hourFull, 600));
      await importNow();
      expect(screen.getByText(/You can import 100 files an hour/)).toBeTruthy();
      expect(screen.getAllByText("Not imported yet")).toHaveLength(2);
      expect(tryAgain()).toBeNull();

      // 14:34:50: the server's ten minutes are over, the shown time isn't.
      await act(() => vi.advanceTimersByTimeAsync(10 * 60_000 + 20_000));
      expect(tryAgain()).toBeNull();
      await act(() => vi.advanceTimersByTimeAsync(12_000));

      uploadGpx.mockReset().mockResolvedValue(OK);
      fireEvent.click(tryAgain()!);
      await screen.findByRole("button", { name: "Done" });
      expect(uploadedNames()).toEqual(["123.gpx", "123-wpts.gpx"]);
      expect(screen.queryByText(/You can import 100 files/)).toBeNull();
      expect(tryAgain()).toBeNull();
    });

    it("too many waiting: 'Try again' is there at once", async () => {
      uploadGpx.mockRejectedValueOnce(refusal(IMPORT_REFUSALS.tooManyWaiting));
      await importNow();
      expect(screen.getByText(IMPORT_TEXTS.tooManyWaiting)).toBeTruthy();
      expect(screen.queryByText(/You can import 100 files/)).toBeNull();
      expect(tryAgain()).not.toBeNull();
    });
  });

  it("renders nothing when no share is pending", async () => {
    sweep.mockReset().mockResolvedValue([]);
    renderDialog();
    await waitFor(() => expect(sweep).toHaveBeenCalled());
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
