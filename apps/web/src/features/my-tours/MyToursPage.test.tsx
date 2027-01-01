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
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { JSX, ReactNode } from "react";
import { setCurrentAccount } from "../../lib/account-storage.js";
import type { ToursSearch } from "./list-choice.js";

const navigate = vi.fn();
let mockSearch: ToursSearch = {};
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigate,
  useSearch: () => mockSearch,
  Link: ({
    to,
    children,
  }: {
    to: string;
    children: ReactNode;
  }): JSX.Element => <a href={to}>{children}</a>,
}));

// Controllable connectivity.
let mockOnline = true;
let timesBack = 0;
vi.mock("../shell/ConnectivityProvider.js", () => ({
  useOnline: () => mockOnline,
  useTimesBack: () => timesBack,
}));

// The planning session — assert the page tells it what happens to a tour.
const openTour = vi.fn();
const tourRenamed = vi.fn();
const tourDeleted = vi.fn();
vi.mock("../planning/PlanningSessionProvider.js", () => ({
  usePlanningSession: () => ({ openTour, tourRenamed, tourDeleted }),
}));

// IndexedDB warming — assert prefetch mirrors into it; no-op in the test.
const cacheTourDetail = vi.fn();
const pruneCachedTours = vi.fn();
vi.mock("../../lib/tour-cache.js", () => ({
  cacheTourDetail: (d: unknown) => cacheTourDetail(d),
  pruneCachedTours: (ids: unknown) => pruneCachedTours(ids),
}));

// Controllable current location (default: off → list stays newest-first, no badges).
const mockLocation: {
  position: [number, number] | null;
  accuracyM: number | null;
  status: string;
  enabled: boolean;
  enable: () => void;
  disable: () => void;
} = {
  position: null,
  accuracyM: null,
  status: "off",
  enabled: false,
  enable: vi.fn(),
  disable: vi.fn(),
};
vi.mock("../location/LocationProvider.js", () => ({
  useLocation: () => mockLocation,
}));

// The tours with a map on this device; the saving has its own tests.
let withMap: Set<string> | undefined;
const removeMap = vi.fn();
/** Called with a tour each time its row is drawn. */
const drawn = vi.fn();
vi.mock("../saved-map/SavedMapProvider.js", () => ({
  useToursWithMap: () => withMap,
  useMapSaving: (tourId: string) => {
    drawn(tourId);
    return { state: undefined, remove: removeMap };
  },
}));

const TOUR = {
  id: "11111111-1111-1111-1111-111111111111",
  name: "Forest loop",
  cacheCount: 8,
  totalMeters: 5400,
  totalSeconds: 7200,
  createdAt: "2026-06-01T10:00:00.000Z",
  hasPreview: false,
  isShared: false,
  startPoint: { type: "Point", coordinates: [5.12, 52.09] },
  foundCount: 0,
  stillToFind: 8,
};

const listTours = vi.fn();
const fetchWalkOutings = vi.fn();
const getTour = vi.fn();
/** Everything the page asks the server to change about a tour. */
const change = vi.fn();
vi.mock("../../lib/api.js", async (original) => ({
  ...(await original<object>()),
  listTours: () => listTours(),
  fetchWalkOutings: () => fetchWalkOutings(),
  getTour: (id: string) => getTour(id),
  deleteTour: (id: string, s?: AbortSignal) => change("delete", s),
  renameTour: (id: string, name: string, s?: AbortSignal) =>
    change("rename", s),
  shareTour: (id: string, s?: AbortSignal) => change("share", s),
  unshareTour: (id: string, s?: AbortSignal) => change("unshare", s),
  tourPreviewUrl: (id: string) => `/api/tours/${id}/preview`,
}));

const { MyToursPage } = await import("./MyToursPage.js");
const { ApiError } = await import("../../lib/api.js");

function renderPage() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const page = () => (
    <QueryClientProvider client={qc}>
      <MyToursPage />
    </QueryClientProvider>
  );
  const view = render(page());
  return { ...view, again: () => view.rerender(page()) };
}

beforeEach(() => {
  localStorage.clear();
  setCurrentAccount("ann");
  withMap = new Set();
  listTours.mockResolvedValue([TOUR]);
  fetchWalkOutings.mockResolvedValue([]);
  getTour.mockResolvedValue({ id: TOUR.id });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  mockOnline = true;
  timesBack = 0;
  mockLocation.position = null;
  mockLocation.status = "off";
  mockLocation.enabled = false;
  mockSearch = {};
});

describe("MyToursPage", () => {
  const WALKED = {
    ...TOUR,
    id: "22222222-2222-2222-2222-222222222222",
    name: "Heath walk",
    origin: "adhoc",
    walkCount: 2,
    walkedDays: 1,
    lastWalkedAt: "2026-06-02T09:00:00.000Z",
  };

  it("shows all, done or still to do tours", async () => {
    listTours.mockResolvedValue([WALKED, { ...TOUR, walkCount: 0 }]);
    renderPage();
    await screen.findByText("Heath walk");
    expect(screen.getByText("Forest loop")).toBeTruthy();
    expect(screen.getByText(/walked 1×/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Done (1)" }));
    expect(screen.queryByText("Forest loop")).toBeNull();
    expect(screen.getByText("Heath walk")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "To do (1)" }));
    expect(screen.queryByText("Heath walk")).toBeNull();
    expect(screen.getByText("Forest loop")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "All (2)" }));
    expect(screen.getByText("Heath walk")).toBeTruthy();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("shows how a walked tour's latest outing went", async () => {
    listTours.mockResolvedValue([WALKED, { ...TOUR, walkCount: 0 }]);
    fetchWalkOutings.mockResolvedValue([
      {
        tourId: WALKED.id,
        day: "2026-06-02",
        caches: 12,
        found: 9,
        dnf: 2,
        skipped: 1,
        pending: 0,
      },
    ]);
    renderPage();
    expect(
      await screen.findByText(
        "Last walk: 12 caches · 9 found · 2 not found · 1 skipped",
      ),
    ).toBeTruthy();
    expect(screen.getAllByText(/^Last walk:/)).toHaveLength(1);
  });

  it("flags tours with archived or gone caches; Needs update lists the unwalked ones", async () => {
    const STALE = {
      ...TOUR,
      id: "33333333-3333-3333-3333-333333333333",
      name: "Lab loop",
      walkCount: 0,
      unavailableCaches: [
        { id: 7, status: "archived" },
        { id: 8, status: "missing" },
        { id: 9, status: "disabled" },
      ],
    };
    const WALKED_STALE = {
      ...WALKED,
      unavailableCaches: [{ id: 5, status: "archived" }],
    };
    listTours.mockResolvedValue([
      STALE,
      WALKED_STALE,
      { ...TOUR, walkCount: 0 },
    ]);
    renderPage();
    await screen.findByText("Lab loop");
    expect(screen.getByText(/1 cache archived, 1 gone/).className).toContain(
      "badge--warn",
    );
    expect(screen.getByText("1 cache temporarily disabled")).toBeTruthy();
    // A walked tour keeps its caches: a note, not a warning.
    expect(screen.getByText(/^\s*1 cache archived$/).className).toContain(
      "badge--muted",
    );

    fireEvent.click(screen.getByRole("button", { name: "Needs update (1)" }));
    expect(screen.getByText("Lab loop")).toBeTruthy();
    expect(screen.queryByText("Heath walk")).toBeNull();
    expect(screen.queryByText("Forest loop")).toBeNull();
  });

  it("shows how many caches a tour still has to find, and counts an all-found tour as done", async () => {
    const SOME = {
      ...TOUR,
      walkCount: 0,
      foundCount: 3,
      stillToFind: 5,
    };
    const ALL = {
      ...TOUR,
      id: "44444444-4444-4444-4444-444444444444",
      name: "Found loop",
      walkCount: 0,
      foundCount: 8,
      stillToFind: 0,
    };
    listTours.mockResolvedValue([SOME, ALL]);
    renderPage();
    await screen.findByText("Found loop");
    expect(screen.getByText("5 of 8 still to find")).toBeTruthy();
    expect(screen.getByText("all found")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Done (1)" }));
    expect(screen.getByText("Found loop")).toBeTruthy();
    expect(screen.queryByText("Forest loop")).toBeNull();
  });

  describe("tours with an offline map", () => {
    const tours = ["A", "B", "C"].map((name) => ({
      ...TOUR,
      id: `tour-${name}`,
      name,
    }));
    const names = () =>
      [...document.querySelectorAll(".tours-list__name")].map(
        (n) => n.textContent,
      );
    const remove = (name: string) => {
      const button = screen.getByRole("button", {
        name: `Remove offline map of ${name}`,
      });
      button.focus();
      fireEvent.click(button);
      withMap = new Set([...withMap!].filter((id) => id !== `tour-${name}`));
    };
    const openButton = (name: string) =>
      within(screen.getByText(name).closest("li")!).getByRole("button", {
        name: "Open",
      });

    it("Show has the choice once a tour in the list has a map", async () => {
      // Another account's tour, or one that is gone, doesn't count.
      withMap = new Set(["elsewhere"]);
      listTours.mockResolvedValue(tours);
      const { again } = renderPage();
      await screen.findByText("A");
      expect(screen.queryByRole("button", { name: /^Offline map/ })).toBeNull();
      withMap = new Set(["elsewhere", "tour-A", "tour-C"]);
      again();
      fireEvent.click(screen.getByRole("button", { name: "Offline map (2)" }));
      expect(names()).toEqual(["A", "C"]);
    });

    it("a map that comes in only draws that tour's row again", async () => {
      mockLocation.position = [5.0, 52.0];
      listTours.mockResolvedValue(tours);
      const { again } = renderPage();
      await screen.findByText("A");
      drawn.mockClear();
      withMap = new Set(["tour-B"]);
      again();
      expect(
        screen.getByRole("button", { name: "Offline map (1)" }),
      ).toBeTruthy();
      expect(drawn.mock.calls).toEqual([["tour-B"]]);
    });

    it("removing one takes its row away, and the focus stays in the list", async () => {
      withMap = new Set(["tour-A", "tour-C"]);
      listTours.mockResolvedValue(tours);
      const { again } = renderPage();
      const choice = await screen.findByRole("button", {
        name: "Offline map (2)",
      });
      fireEvent.click(choice);
      remove("A");
      again();
      expect(names()).toEqual(["C"]);
      expect(document.activeElement).toBe(openButton("C"));
      remove("C");
      again();
      expect(screen.getByText("No tour has an offline map.")).toBeTruthy();
      expect(document.activeElement).toBe(choice);
      expect(choice.textContent).toBe("Offline map (0)");
    });

    it("the second tap of a double tap on Remove does nothing to the tour that moved there", async () => {
      withMap = new Set(["tour-A", "tour-C"]);
      listTours.mockResolvedValue(tours);
      const { again } = renderPage();
      fireEvent.click(
        await screen.findByRole("button", { name: "Offline map (2)" }),
      );
      const now = vi.spyOn(performance, "now").mockReturnValue(10_000);
      remove("A");
      again();
      const tap = (button: HTMLElement) =>
        fireEvent.click(button, { detail: 1 });
      now.mockReturnValue(10_400);
      tap(openButton("C"));
      tap(screen.getByRole("button", { name: "Remove offline map of C" }));
      expect(openTour).not.toHaveBeenCalled();
      expect(removeMap).toHaveBeenCalledTimes(1);
      now.mockReturnValue(10_600);
      tap(openButton("C"));
      expect(openTour).toHaveBeenCalledWith("tour-C");
      now.mockRestore();
    });

    it("offline the button goes, so the focus moves to Open of that tour", async () => {
      mockOnline = false;
      vi.spyOn(window, "confirm").mockReturnValueOnce(true);
      withMap = new Set(["tour-B"]);
      listTours.mockResolvedValue(tours);
      const { again } = renderPage();
      await screen.findByText("B");
      remove("B");
      again();
      expect(names()).toEqual(["A", "B", "C"]);
      expect(document.activeElement).toBe(openButton("B"));
    });
  });

  describe("Sort and Show are remembered", () => {
    const pressed = (name: RegExp) =>
      screen.getByRole("button", { name }).getAttribute("aria-pressed");
    /** Open the page again, as after another page or a restart of the app. */
    const reopen = async () => {
      cleanup();
      const view = renderPage();
      await screen.findByText(/^All \(/);
      return view;
    };
    const choose = async (...names: RegExp[]) => {
      renderPage();
      await screen.findByText(/^All \(/);
      for (const name of names)
        fireEvent.click(screen.getByRole("button", { name }));
    };
    beforeEach(() => {
      listTours.mockResolvedValue([WALKED, { ...TOUR, walkCount: 0 }]);
    });

    it("for the account that chose it", async () => {
      mockLocation.enabled = true;
      await choose(/^To do/, /Nearest/);
      await reopen();
      expect(pressed(/^To do/)).toBe("true");
      expect(pressed(/Nearest/)).toBe("true");
      expect(screen.queryByText("Heath walk")).toBeNull();
      act(() => setCurrentAccount("ben"));
      await reopen();
      expect(pressed(/^All/)).toBe("true");
      expect(pressed(/Recent/)).toBe("true");
      act(() => setCurrentAccount("ann"));
      await reopen();
      expect(pressed(/^To do/)).toBe("true");
    });

    it("opens on All when the choice has no tours any more, and stays there", async () => {
      await choose(/^Done/);
      listTours.mockResolvedValue([{ ...TOUR, walkCount: 0 }]);
      await reopen();
      expect(pressed(/^All/)).toBe("true");
      expect(screen.getByText("Forest loop")).toBeTruthy();
      listTours.mockResolvedValue([WALKED]);
      await reopen();
      expect(pressed(/^All/)).toBe("true");
    });

    it("waits for the maps on this device before it says there are none", async () => {
      withMap = new Set([WALKED.id]);
      await choose(/^Offline map/);
      withMap = undefined;
      const { again } = await reopen();
      withMap = new Set([WALKED.id]);
      again();
      expect(pressed(/^Offline map/)).toBe("true");
      expect(screen.queryByText("Forest loop")).toBeNull();
    });

    it("keeps an emptied choice while the page is open, and then opens on All", async () => {
      withMap = new Set([WALKED.id]);
      const { again } = renderPage();
      fireEvent.click(
        await screen.findByRole("button", { name: /^Offline map/ }),
      );
      withMap = new Set();
      again();
      expect(screen.getByText("No tour has an offline map.")).toBeTruthy();
      await reopen();
      expect(pressed(/^All/)).toBe("true");
      expect(screen.queryByRole("button", { name: /^Offline map/ })).toBeNull();
    });

    it.each<[ToursSearch, RegExp]>([
      [{ walked: "yes" }, /^Done/],
      [{ walked: "no" }, /^To do/],
      [{ update: 1 }, /^Needs update/],
      // After saving a new tour.
      [{ show: "all" }, /^All/],
    ])("an address with %j wins, once", async (search, choice) => {
      await choose(choice.source === "^Done" ? /^To do/ : /^Done/);
      navigate.mockClear();
      mockSearch = search;
      await reopen();
      expect(pressed(choice)).toBe("true");
      // Otherwise it would win again at every reload.
      expect(navigate).toHaveBeenCalledWith({
        to: "/tours",
        search: {},
        replace: true,
      });
    });

    it("something unknown in the browser counts as All and Recent", async () => {
      localStorage.setItem(
        "gctp:account:ann:tours-list",
        '{"show":"someday","sort":"size"}',
      );
      await reopen();
      expect(pressed(/^All/)).toBe("true");
      expect(pressed(/Recent/)).toBe("true");
    });

    it("a remembered Nearest doesn't turn location on, and is back with it", async () => {
      mockLocation.enabled = true;
      await choose(/Nearest/);
      mockLocation.enabled = false;
      vi.mocked(mockLocation.enable).mockClear();
      const { again } = await reopen();
      expect(pressed(/Recent/)).toBe("true");
      expect(screen.queryByText("Finding your position…")).toBeNull();
      expect(mockLocation.enable).not.toHaveBeenCalled();
      mockLocation.enabled = true;
      again();
      expect(pressed(/Nearest/)).toBe("true");
    });
  });

  it("keeps Open enabled but disables rename/delete when offline", async () => {
    mockOnline = false;
    renderPage();
    await screen.findByText("Forest loop");

    expect(
      (screen.getByRole("button", { name: "Open" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
    expect(
      (screen.getByRole("button", { name: /Rename/ }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (screen.getByRole("button", { name: /Delete/ }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    // Offline → no cache-warming prefetch.
    expect(getTour).not.toHaveBeenCalled();
  });

  describe("a change that fails says so in that tour", () => {
    const SHARED = {
      ...TOUR,
      id: "55555555-5555-5555-5555-555555555555",
      name: "Shared loop",
      isShared: true,
    };
    const cardOf = (name: string) =>
      within(screen.getByText(name).closest("li")!);

    beforeEach(() => {
      listTours.mockResolvedValue([TOUR, SHARED]);
      vi.spyOn(window, "confirm").mockReturnValue(true);
      vi.spyOn(window, "prompt").mockReturnValue("Another name");
    });
    afterEach(() => vi.restoreAllMocks());

    it.each([
      ["Delete Forest loop", "Delete failed. Retry."],
      ["Rename Forest loop", "Rename failed. Retry."],
      ["Share Forest loop", "Share failed. Retry."],
      ["Copy share link for Shared loop", "Share failed. Retry."],
      ["Stop sharing Shared loop", "Stop sharing failed. Retry."],
    ])("%s", async (button, message) => {
      change.mockRejectedValue(new TypeError("no connection"));
      renderPage();
      fireEvent.click(await screen.findByRole("button", { name: button }));
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toBe(message);
      const name = button.includes("Forest") ? "Forest loop" : "Shared loop";
      expect(cardOf(name).getByRole("alert")).toBe(alert);
      expect(tourDeleted).not.toHaveBeenCalled();
      expect(tourRenamed).not.toHaveBeenCalled();
    });

    const HIDDEN = "hidden_cache_type";
    const MISSING =
      "This tour can’t be shared, because one of its caches is missing.";
    it.each([
      [
        "Share Forest loop",
        HIDDEN,
        "Tours with a mystery, multi or similar cache can’t be shared, because finding the location is part of the game.",
      ],
      [
        "Copy share link for Shared loop",
        HIDDEN,
        "The link to this tour no longer works, because it has a mystery, multi or similar cache.",
      ],
      ["Share Forest loop", "missing_cache", MISSING],
      ["Copy share link for Shared loop", "missing_cache", MISSING],
      // A refusal this version doesn't know.
      ["Share Forest loop", "else", "Share failed. Retry."],
    ])(
      "%s, refused with %s: says why, without Retry",
      async (button, code, message) => {
        change.mockRejectedValue(
          new ApiError(409, "/tours/x/share", JSON.stringify({ code })),
        );
        renderPage();
        fireEvent.click(await screen.findByRole("button", { name: button }));
        expect((await screen.findByRole("alert")).textContent).toBe(message);
        // It stays, also once the list has been loaded again.
        await waitFor(() => expect(listTours).toHaveBeenCalledTimes(2));
        await act(async () => {});
        expect(screen.getByRole("alert").textContent).toBe(message);
      },
    );

    it("goes away at the next try, and shows one failure at a time", async () => {
      change.mockRejectedValue(new TypeError("no connection"));
      renderPage();
      fireEvent.click(
        await screen.findByRole("button", { name: "Delete Forest loop" }),
      );
      await screen.findByRole("alert");
      fireEvent.click(
        screen.getByRole("button", { name: "Stop sharing Shared loop" }),
      );
      await cardOf("Shared loop").findByRole("alert");
      expect(cardOf("Forest loop").queryByRole("alert")).toBeNull();

      change.mockResolvedValue(undefined);
      fireEvent.click(
        screen.getByRole("button", { name: "Stop sharing Shared loop" }),
      );
      await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    });

    it.each([
      "Delete Forest loop",
      "Rename Forest loop",
      "Share Forest loop",
      "Stop sharing Shared loop",
    ])("no answer to %s: given up after 15 seconds", async (button) => {
      let limit: AbortSignal | undefined;
      change.mockImplementation((_, signal?: AbortSignal) => {
        limit = signal;
        return new Promise((_, reject) =>
          signal?.addEventListener("abort", () => reject(signal.reason)),
        );
      });
      renderPage();
      const pressed = await screen.findByRole("button", { name: button });
      vi.useFakeTimers();
      try {
        fireEvent.click(pressed);
        await act(() => vi.advanceTimersByTimeAsync(14_000));
        expect(limit!.aborted).toBe(false);
        expect(screen.queryByRole("alert")).toBeNull();
        await act(() => vi.advanceTimersByTimeAsync(2_000));
        expect(limit!.aborted).toBe(true);
        expect(screen.getByRole("alert").textContent).toMatch(
          /failed\. Retry\.$/,
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it("loads the list again: the server may have done it, only its answer was lost", async () => {
      change.mockImplementation(() => {
        listTours.mockResolvedValue([SHARED]);
        return Promise.reject(new TypeError("no answer"));
      });
      renderPage();
      fireEvent.click(
        await screen.findByRole("button", { name: "Delete Forest loop" }),
      );
      await waitFor(() => expect(screen.queryByText("Forest loop")).toBeNull());
    });

    it("the list can't be loaded either: it stays, and is loaded once the connection is back", async () => {
      change.mockImplementation(() => {
        listTours.mockRejectedValue(new TypeError("no connection"));
        return Promise.reject(new TypeError("no connection"));
      });
      const { again } = renderPage();
      fireEvent.click(
        await screen.findByRole("button", { name: "Delete Forest loop" }),
      );
      await screen.findByRole("alert");
      await waitFor(() => expect(listTours).toHaveBeenCalledTimes(2));
      await act(async () => {});
      // Only the message in the tour.
      expect(screen.getAllByRole("alert")).toHaveLength(1);
      expect(screen.getByText("Forest loop")).toBeTruthy();

      listTours.mockResolvedValue([SHARED]);
      timesBack = 1;
      again();
      await waitFor(() => expect(screen.queryByText("Forest loop")).toBeNull());
    });

    it.each([
      ["Rename Forest loop", { ...TOUR, name: "Another name" }, SHARED],
      ["Stop sharing Shared loop", TOUR, { ...SHARED, isShared: false }],
    ])(
      "%s was done after all: the message goes once the list shows it",
      async (button, ...now) => {
        change.mockRejectedValue(new TypeError("no answer"));
        const { again } = renderPage();
        fireEvent.click(await screen.findByRole("button", { name: button }));
        await screen.findByRole("alert");
        listTours.mockResolvedValue(now);
        timesBack = 1;
        again();
        await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
      },
    );

    it("a list that can't be loaded again says so, after the message in the tour", async () => {
      change.mockImplementation(() => {
        listTours.mockRejectedValue(new TypeError("no connection"));
        return Promise.reject(new TypeError("no connection"));
      });
      renderPage();
      const rename = await screen.findByRole("button", {
        name: "Rename Forest loop",
      });
      fireEvent.click(rename);
      await cardOf("Forest loop").findByRole("alert");
      expect(screen.queryByText(/Loading your tours failed/)).toBeNull();
      // The next try starts: its message is gone, the list is still old.
      change.mockReturnValue(new Promise(() => {}));
      fireEvent.click(rename);
      expect(
        await screen.findByText("Loading your tours failed. Retry."),
      ).toBeTruthy();
      expect(screen.getByText("Forest loop")).toBeTruthy();
    });

    it("offline it doesn't say Retry: the buttons are off", async () => {
      change.mockRejectedValue(new TypeError("no connection"));
      const { again } = renderPage();
      fireEvent.click(
        await screen.findByRole("button", { name: "Share Forest loop" }),
      );
      await screen.findByRole("alert");
      mockOnline = false;
      again();
      expect(screen.getByRole("alert").textContent).toBe("Share failed.");
    });

    it.each(["Delete Forest loop", "Share Forest loop"])(
      "%s keeps the keyboard focus, and one press sends once",
      async (name) => {
        let fail = (_: Error) => {};
        change.mockImplementation(
          () => new Promise((_, reject) => (fail = reject)),
        );
        renderPage();
        const button = await screen.findByRole("button", { name });
        button.focus();
        fireEvent.click(button);
        await waitFor(() =>
          expect(button.getAttribute("aria-disabled")).toBe("true"),
        );
        // A button that is really off loses the focus.
        expect((button as HTMLButtonElement).disabled).toBe(false);
        fireEvent.click(button);
        expect(change).toHaveBeenCalledTimes(1);
        fail(new TypeError("no connection"));
        await screen.findByRole("alert");
        expect(document.activeElement).toBe(button);
        expect(button.getAttribute("aria-disabled")).toBe("false");
      },
    );
  });

  it("opens a tour via the session, then navigates to the planner (no router state)", async () => {
    renderPage();
    await screen.findByText("Forest loop");
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(openTour).toHaveBeenCalledWith(TOUR.id);
    expect(navigate).toHaveBeenCalledWith({ to: "/" });
  });

  it("prefetches listed tours into IndexedDB while online", async () => {
    renderPage();
    await screen.findByText("Forest loop");
    await waitFor(() => expect(getTour).toHaveBeenCalledWith(TOUR.id));
    await waitFor(() =>
      expect(cacheTourDetail).toHaveBeenCalledWith({ id: TOUR.id }),
    );
    expect(pruneCachedTours).toHaveBeenCalledWith([TOUR.id]);
  });

  describe("Nearest", () => {
    const near = {
      ...TOUR,
      id: "22222222-2222-2222-2222-222222222222",
      name: "Near loop",
      startPoint: { type: "Point", coordinates: [5.0, 52.0] },
    };
    const far = {
      ...TOUR,
      id: "33333333-3333-3333-3333-333333333333",
      name: "Far loop",
      startPoint: { type: "Point", coordinates: [6.0, 52.0] },
    };
    const first = () =>
      document.querySelector(".tours-list__name")?.textContent;
    const nearest = () => screen.getByRole("button", { name: /Nearest/ });
    const at = (position: [number, number] | null, status: string) =>
      Object.assign(mockLocation, {
        position,
        status,
        enabled: status === "locating" || status === "watching",
      });
    // Server order is newest-first: Far then Near.
    beforeEach(() => listTours.mockResolvedValue([far, near]));

    it("shows distance badges and re-sorts when location is on", async () => {
      at([5.0, 52.0], "watching");
      renderPage();
      await screen.findByText("Far loop");
      expect(screen.getAllByText(/away/)).toHaveLength(2);
      expect(first()).toBe("Far loop");
      fireEvent.click(nearest());
      expect(first()).toBe("Near loop");
    });

    it("one tap turns location on, and sorts once the position is there", async () => {
      const { again } = renderPage();
      await screen.findByText("Far loop");
      fireEvent.click(nearest());
      expect(mockLocation.enable).toHaveBeenCalledTimes(1);
      at(null, "locating");
      again();
      expect(screen.getByText("Finding your position…")).toBeTruthy();
      expect(nearest().getAttribute("aria-pressed")).toBe("true");
      expect(first()).toBe("Far loop");
      at([5.0, 52.0], "watching");
      again();
      expect(screen.queryByText("Finding your position…")).toBeNull();
      expect(first()).toBe("Near loop");
    });

    it("refused, the list is on Recent again", async () => {
      const { again } = renderPage();
      await screen.findByText("Far loop");
      fireEvent.click(nearest());
      at(null, "denied");
      again();
      expect(
        screen
          .getByRole("button", { name: "Recent" })
          .getAttribute("aria-pressed"),
      ).toBe("true");
      expect(screen.queryByText("Finding your position…")).toBeNull();
    });

    it("rows stay where they are while walking, until the next tap", async () => {
      at([5.0, 52.0], "watching");
      const { again } = renderPage();
      await screen.findByText("Far loop");
      fireEvent.click(nearest());
      at([6.0, 52.0], "watching");
      again();
      expect(first()).toBe("Near loop");
      fireEvent.click(nearest());
      expect(first()).toBe("Far loop");
    });
  });
});
