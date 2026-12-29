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
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import type { JSX } from "react";

// getTour drives the online path; control resolve/reject per test.
const getTour = vi.fn();
vi.mock("../../lib/api.js", () => ({ getTour: (id: string) => getTour(id) }));

// Connectivity is read for the error copy.
let mockOnline = true;
vi.mock("../shell/ConnectivityProvider.js", () => ({
  useOnline: () => mockOnline,
}));

let shownFinds = new Map<number, boolean>();
vi.mock("../finds/FindsProvider.js", () => ({
  useFinds: () => ({ shown: shownFinds }),
}));

// The durable store is mocked — its real IndexedDB behaviour is verified in the
// browser. `readCachedTourDetail` is the offline fallback source.
const cacheTourDetail = vi.fn();
const readCachedTourDetail = vi.fn();
vi.mock("../../lib/tour-cache.js", () => ({
  cacheTourDetail: (d: unknown) => cacheTourDetail(d),
  readCachedTourDetail: (id: string) => readCachedTourDetail(id),
}));

const deleteMapOfDeletedTour = vi.fn();
vi.mock("../../lib/saved-map-store.js", () => ({
  deleteMapOfDeletedTour: (id: string) => deleteMapOfDeletedTour(id),
}));

function detail(id: string, hasPreview = false) {
  return {
    id,
    name: id,
    totalMeters: 1,
    totalSeconds: 1,
    cacheCount: 1,
    isShared: false,
    hasPreview,
    createdAt: "2026-06-01T00:00:00.000Z",
    startPoint: { type: "Point", coordinates: [0, 0] },
    parkingPoint: null,
    plan: {
      orderedCacheIds: [1],
      droppedCacheIds: [],
      polyline: {
        type: "LineString",
        coordinates: [
          [0, 0],
          [1, 1],
        ],
      },
      totals: { meters: 1, seconds: 1, visitMinutes: 0 },
      parking: { point: { type: "Point", coordinates: [0, 0] } },
      scoreBreakdown: {},
      legs: [],
      caches: [
        {
          id: 1,
          code: "GC1",
          type: "Traditional",
          name: "c",
          location: { type: "Point", coordinates: [0, 0] },
        },
      ],
    },
  };
}

const { TourSessionProvider, useTourSession } = await import(
  "./TourSessionProvider.js"
);

function Harness(): JSX.Element {
  const s = useTourSession();
  return (
    <div>
      <span data-testid="id">{s.openTourId ?? ""}</span>
      <span data-testid="plan">{s.planResult ? "plan" : "none"}</span>
      <span data-testid="caches">{s.tourCaches?.length ?? -1}</span>
      <span data-testid="preview">
        {String(s.detail?.hasPreview ?? "none")}
      </span>
      <span data-testid="to-find">{s.detail?.stillToFind ?? ""}</span>
      <span data-testid="err">{s.error ?? ""}</span>
      <button onClick={() => s.openTour("t1")}>open</button>
      <button onClick={() => s.closeTour()}>close</button>
      <button onClick={() => s.markPreviewCaptured("t1")}>mark</button>
      <span data-testid="name">{s.detail?.name ?? ""}</span>
      <button onClick={() => s.tourRenamed("t1", "New name")}>rename</button>
      <button onClick={() => s.tourDeleted("t1")}>delete</button>
      <button onClick={() => s.tourDeleted("t2")}>delete another</button>
    </div>
  );
}

function renderProvider() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={qc}>
      <TourSessionProvider>
        <Harness />
      </TourSessionProvider>
    </QueryClientProvider>,
  );
  return { ...view, qc };
}

beforeEach(() => {
  localStorage.clear();
  setCurrentAccount("anna");
  readCachedTourDetail.mockResolvedValue(null);
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  shownFinds = new Map();
  mockOnline = true;
  onlineManager.setOnline(true);
});

describe("TourSessionProvider", () => {
  it("opens a tour: persists the id and derives plan/caches/preview", async () => {
    getTour.mockResolvedValue(detail("t1"));
    renderProvider();
    fireEvent.click(screen.getByText("open"));

    expect(localStorage.getItem("gctp:account:anna:opened-tour-id")).toBe(
      '"t1"',
    );
    await waitFor(() =>
      expect(screen.getByTestId("plan").textContent).toBe("plan"),
    );
    expect(screen.getByTestId("caches").textContent).toBe("1");
    expect(cacheTourDetail).toHaveBeenCalled(); // mirrored to the durable store
  });

  it("resumes the persisted tour on mount", async () => {
    localStorage.setItem("gctp:account:anna:opened-tour-id", '"t1"');
    getTour.mockResolvedValue(detail("t1"));
    renderProvider();
    await waitFor(() => expect(getTour).toHaveBeenCalledWith("t1"));
    await waitFor(() =>
      expect(screen.getByTestId("plan").textContent).toBe("plan"),
    );
  });

  it("offline open with no cached copy → offline error, id retained", async () => {
    mockOnline = false;
    getTour.mockRejectedValue(new Error("offline"));
    renderProvider();
    fireEvent.click(screen.getByText("open"));
    await waitFor(() =>
      expect(screen.getByTestId("err").textContent).toMatch(
        /available offline/,
      ),
    );
    expect(screen.getByTestId("id").textContent).toBe("t1");
    expect(screen.getByTestId("plan").textContent).toBe("none");
  });

  it("offline open falls back to the IndexedDB copy (no error)", async () => {
    mockOnline = false;
    getTour.mockRejectedValue(new Error("offline"));
    readCachedTourDetail.mockResolvedValue(detail("t1"));
    renderProvider();
    fireEvent.click(screen.getByText("open"));
    await waitFor(() =>
      expect(screen.getByTestId("plan").textContent).toBe("plan"),
    );
    expect(screen.getByTestId("err").textContent).toBe("");
  });

  it("counts finds the server doesn't have yet, but doesn't store them with the tour", async () => {
    shownFinds = new Map([[1, true]]);
    getTour.mockResolvedValue({ ...detail("t1"), stillToFind: 1 });
    renderProvider();
    fireEvent.click(screen.getByText("open"));
    await waitFor(() =>
      expect(screen.getByTestId("to-find").textContent).toBe("0"),
    );
    expect(cacheTourDetail.mock.lastCall![0].stillToFind).toBe(1);
  });

  it("doesn't report an error before the offline copy was looked up", async () => {
    mockOnline = false;
    getTour.mockRejectedValue(new Error("offline"));
    let found = (_: unknown) => {};
    readCachedTourDetail.mockReturnValue(
      new Promise((resolve) => (found = resolve)),
    );
    const { qc } = renderProvider();
    fireEvent.click(screen.getByText("open"));
    await waitFor(() =>
      expect(qc.getQueryState(["tour", "t1"])?.status).toBe("error"),
    );
    expect(screen.getByTestId("err").textContent).toBe("");
    await act(async () => found(detail("t1")));
    expect(screen.getByTestId("plan").textContent).toBe("plan");
    expect(screen.getByTestId("err").textContent).toBe("");
  });

  it("an open tour follows its new name, also as an offline copy", async () => {
    getTour.mockRejectedValue(new Error("offline"));
    readCachedTourDetail.mockResolvedValue(detail("t1"));
    renderProvider();
    fireEvent.click(screen.getByText("open"));
    await waitFor(() =>
      expect(screen.getByTestId("name").textContent).toBe("t1"),
    );
    fireEvent.click(screen.getByText("rename"));
    expect(screen.getByTestId("name").textContent).toBe("New name");
  });

  it("stores the new name in the offline copy", async () => {
    getTour.mockResolvedValue(detail("t1"));
    renderProvider();
    fireEvent.click(screen.getByText("open"));
    await waitFor(() => expect(cacheTourDetail).toHaveBeenCalled());
    getTour.mockReturnValue(new Promise(() => {}));
    fireEvent.click(screen.getByText("rename"));
    await waitFor(() =>
      expect(cacheTourDetail.mock.lastCall![0].name).toBe("New name"),
    );
  });

  it("a load that started before a rename doesn't bring the old name back", async () => {
    let answer = (_: unknown) => {};
    getTour
      .mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
      .mockResolvedValue({ ...detail("t1"), name: "New name" });
    renderProvider();
    fireEvent.click(screen.getByText("open"));
    fireEvent.click(screen.getByText("rename"));
    await act(async () => answer(detail("t1")));
    await waitFor(() =>
      expect(screen.getByTestId("name").textContent).toBe("New name"),
    );
    expect(cacheTourDetail.mock.calls.map(([d]) => d.name)).toEqual([
      "New name",
    ]);
  });

  it("opening without a connection fails instead of waiting for one", async () => {
    mockOnline = false;
    onlineManager.setOnline(false);
    getTour.mockRejectedValue(new Error("offline"));
    renderProvider();
    fireEvent.click(screen.getByText("open"));
    await waitFor(() =>
      expect(screen.getByTestId("err").textContent).toMatch(
        /available offline/,
      ),
    );
  });

  it("closes a tour that was deleted, not another one", async () => {
    getTour.mockResolvedValue(detail("t1"));
    renderProvider();
    fireEvent.click(screen.getByText("open"));
    await waitFor(() =>
      expect(screen.getByTestId("plan").textContent).toBe("plan"),
    );
    fireEvent.click(screen.getByText("delete another"));
    expect(screen.getByTestId("id").textContent).toBe("t1");
    fireEvent.click(screen.getByText("delete"));
    expect(screen.getByTestId("id").textContent).toBe("");
    expect(screen.getByTestId("plan").textContent).toBe("none");
    // Their saved maps go too.
    expect(deleteMapOfDeletedTour.mock.calls).toEqual([["t2"], ["t1"]]);
  });

  it("online open failure → generic error", async () => {
    getTour.mockRejectedValue(new Error("boom"));
    renderProvider();
    fireEvent.click(screen.getByText("open"));
    await waitFor(() =>
      expect(screen.getByTestId("err").textContent).toMatch(/Couldn’t open/),
    );
  });

  it("closeTour clears the id and derived values", async () => {
    getTour.mockResolvedValue(detail("t1"));
    renderProvider();
    fireEvent.click(screen.getByText("open"));
    await waitFor(() =>
      expect(screen.getByTestId("plan").textContent).toBe("plan"),
    );
    fireEvent.click(screen.getByText("close"));
    await waitFor(() => expect(screen.getByTestId("id").textContent).toBe(""));
    expect(screen.getByTestId("plan").textContent).toBe("none");
  });

  it("closes the opened tour when the account changes", async () => {
    getTour.mockResolvedValue(detail("t1"));
    renderProvider();
    fireEvent.click(screen.getByText("open"));
    await waitFor(() =>
      expect(screen.getByTestId("plan").textContent).toBe("plan"),
    );
    act(() => setCurrentAccount("ben"));
    expect(screen.getByTestId("id").textContent).toBe("");
    expect(screen.getByTestId("plan").textContent).toBe("none");
    expect(localStorage.getItem("gctp:account:ben:opened-tour-id")).toBe(
      "null",
    );
  });

  it("markPreviewCaptured flips hasPreview", async () => {
    getTour.mockResolvedValue(detail("t1", false));
    renderProvider();
    fireEvent.click(screen.getByText("open"));
    await waitFor(() =>
      expect(screen.getByTestId("preview").textContent).toBe("false"),
    );
    fireEvent.click(screen.getByText("mark"));
    await waitFor(() =>
      expect(screen.getByTestId("preview").textContent).toBe("true"),
    );
  });

  // A find was stored but the re-read failed: the popup said found, the map
  // and the count did not, until the tour was opened again.
  it("retries a failed refresh of the open tour", async () => {
    getTour.mockResolvedValueOnce(detail("t1", false));
    const { qc } = renderProvider();
    fireEvent.click(screen.getByText("open"));
    await waitFor(() =>
      expect(screen.getByTestId("preview").textContent).toBe("false"),
    );
    getTour
      .mockRejectedValueOnce(new Error("blip"))
      .mockResolvedValue(detail("t1", true));
    void qc.invalidateQueries({ queryKey: ["tour"] });
    await waitFor(
      () => expect(screen.getByTestId("preview").textContent).toBe("true"),
      { timeout: 4000 },
    );
  });

  it("throws when used outside the provider", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<Harness />)).toThrow(/TourSessionProvider/);
    spy.mockRestore();
  });
});
