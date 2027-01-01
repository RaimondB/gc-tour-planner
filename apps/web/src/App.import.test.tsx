// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

/**
 * What the user sees without a reload after a change: an import, an Adventure
 * Lab update, a walk or another name. The real map page and My Tours page, with
 * a fake server and, instead of the map, a list of the saved tours on it.
 */
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Children,
  isValidElement,
  useSyncExternalStore,
  type JSX,
  type ReactNode,
} from "react";
import type { ActivityDetail, ResolvedOutcome } from "@gctp/shared/activities";
import type { SavedTourDetail } from "@gctp/shared/tours";
import type * as ApiModule from "./lib/api.js";
import type * as GpxBatchModule from "./lib/gpx-batch.js";
import { startAccountEpoch } from "./lib/account-epoch.js";
import { setCurrentAccount } from "./lib/account-storage.js";

// ── Pages ──────────────────────────────────────────────────────────────
type Page = "/" | "/tours";
let page: Page = "/";
const pageListeners = new Set<() => void>();
function goTo(next: Page): void {
  page = next;
  for (const l of pageListeners) l();
}
vi.mock("@tanstack/react-router", () => ({
  useNavigate:
    () =>
    ({ to }: { to: Page }) =>
      goTo(to),
  useSearch: () => ({}),
  Link: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));

let openOnMap: (id: string) => void;
vi.mock("./features/map/MapView.js", async () => {
  const { useSavedTourFootprints } = await import(
    "./features/tours/saved-tour-footprints.js"
  );
  const MapView = ({ children }: { children: ReactNode }) => {
    for (const child of Children.toArray(children))
      if (isValidElement<object>(child) && "onOpenSavedTour" in child.props)
        openOnMap = child.props.onOpenSavedTour as typeof openOnMap;
    const { footprints } = useSavedTourFootprints();
    return (
      <ul className="tours-on-map">
        {footprints.map((f) => (
          <li key={f.id}>{`${f.name}, walked ${f.walkCount}×. `}</li>
        ))}
      </ul>
    );
  };
  return { MapView };
});
vi.mock("./features/shell/ConnectivityProvider.js", () => ({
  useOnline: () => true,
  useTimesBack: () => 0,
  useRecheckConnectivity: () => () => {},
  useReportNoAnswer: () => () => {},
}));
vi.mock("./features/auth/AuthProvider.js", () => ({
  useAuth: () => ({
    user: { id: "anna", email: "anna@example.test", displayName: "Anna" },
    logout: async () => {},
  }),
}));
vi.mock("./features/location/LocationProvider.js", () => ({
  useLocation: () => ({ position: null, status: "off", enabled: false }),
}));
vi.mock("./features/walk/WalkSessionProvider.js", () => ({
  useWalk: () => ({ session: null }),
}));
vi.mock("./features/shell/PwaInstallProvider.js", () => ({
  usePwaInstall: () => ({ canInstall: false }),
}));
vi.mock("./features/upload/SharedImportDialog.js", () => ({
  SharedImportDialog: () => null,
}));
vi.mock("./features/upload/PqReturnCard.js", () => ({
  PqReturnCard: () => null,
}));
vi.mock("./features/data/FreshnessNotice.js", () => ({
  FreshnessNotice: () => null,
}));
vi.mock("./lib/tour-cache.js", () => ({
  cacheTourDetail: async () => {},
  pruneCachedTours: async () => {},
  readCachedTourDetail: async () => null,
}));
// jsdom can't read a picked file: every one is a file with caches.
vi.mock("./lib/gpx-batch.js", async (orig) => ({
  ...(await orig<typeof GpxBatchModule>()),
  expandBatch: async (files: { name: string; blob: Blob }[]) =>
    files.map((f) => ({ ...f, kind: "caches", zip: null, fromZip: null })),
}));

// ── The server ─────────────────────────────────────────────────────────
let tours: Map<string, SavedTourDetail>;
let walks: Map<string, ActivityDetail>;
const getTour = vi.fn(async (id: string) => tours.get(id));
const listTours = vi.fn(async () => [...tours.values()]);
const uploadGpx = vi.fn<(file: File) => Promise<unknown>>();
const syncStatus = vi.fn<() => Promise<unknown>>();
vi.mock("./lib/api.js", async (orig) => ({
  ...(await orig<typeof ApiModule>()),
  listCaches: async () => ({ caches: [], total: 0 }),
  listCachesByIds: async () => ({ caches: [] }),
  getTour: (id: string) => getTour(id),
  listTours: () => listTours(),
  listTourFootprints: async () =>
    [...tours.values()].map((t) => ({ ...t, cacheIds: [1, 2] })),
  listTourWalks: async (id: string) => (walks.has(id) ? [walks.get(id)] : []),
  fetchWalkOutings: async () => [],
  fetchLatestImport: async () => null,
  fetchAdventureLabCoverage: async () => ({
    enabled: true,
    coveredFraction: 0,
    lastSyncedAt: null,
    windowDays: 14,
  }),
  syncAdventureLabs: async () => ({ jobId: "job" }),
  getAdventureLabSyncStatus: () => syncStatus(),
  uploadGpx: (file: File) => uploadGpx(file),
  fetchPrivacyStatus: async () => ({
    policyVersion: "1",
    consents: [{ purpose: "walks", granted: true }],
  }),
  previewWalk: async () => ({
    name: "Morning walk",
    startedAt: "2026-06-02T10:00:00.000Z",
    meters: 3000,
    seconds: 3600,
    movingKmh: null,
    matches: [],
    visits: [],
  }),
  importWalk: async (_: File, tourId: string) => {
    walks.set(tourId, walk(tourId, "pending"));
    change(tourId, { walkCount: 1, walkedDays: 1 });
    return { activity: walks.get(tourId), tourCreated: false };
  },
  deleteWalk: async (id: string) => {
    const tourId = id.replace("walk-", "");
    walks.delete(tourId);
    change(tourId, { walkCount: 0, walkedDays: 0 });
  },
  renameTour: async (id: string, name: string) => {
    change(id, { name });
    return tours.get(id);
  },
  shareTour: async (id: string) => {
    change(id, { isShared: true });
    return { slug: "s", path: "/shared/s" };
  },
  unshareTour: async (id: string) => change(id, { isShared: false }),
}));

const at: [number, number] = [5, 52];
function tour(id: string, name: string): SavedTourDetail {
  return {
    id,
    name,
    totalMeters: 3000,
    totalSeconds: 60,
    cacheCount: 2,
    isShared: false,
    hasPreview: true,
    startPoint: { type: "Point", coordinates: at },
    parkingPoint: null,
    origin: "planned",
    walkCount: 0,
    walkedDays: 0,
    lastWalkedAt: null,
    unavailableCaches: [],
    foundCount: 0,
    stillToFind: 2,
    foundCacheIds: [],
    createdAt: "2026-06-01T10:00:00.000Z",
    plan: {
      orderedCacheIds: [1, 2],
      droppedCacheIds: [],
      droppedCaches: [],
      polyline: { type: "LineString", coordinates: [at, at] },
      totals: { meters: 3000, seconds: 60, visitMinutes: 0 },
      parking: { point: { type: "Point", coordinates: at } },
      scoreBreakdown: {},
      legs: [],
      caches: [],
    },
  } as unknown as SavedTourDetail;
}
const change = (id: string, to: Partial<SavedTourDetail>) =>
  tours.set(id, { ...tours.get(id)!, ...to });
const archiveOneOf = (id: string) =>
  change(id, {
    unavailableCaches: [{ id: 2, status: "archived" }],
    stillToFind: 1,
  });
const findOneOf = (id: string) =>
  change(id, { foundCount: 1, stillToFind: 1, foundCacheIds: [1] });

/** A walk that stopped at one cache of the tour. */
function walk(tourId: string, outcome: ResolvedOutcome): ActivityDetail {
  return {
    id: `walk-${tourId}`,
    tourId,
    name: null,
    source: "gpx",
    sport: "walking",
    startedAt: "2026-06-02T10:00:00.000Z",
    endedAt: "2026-06-02T11:00:00.000Z",
    points: [],
    stats: {
      statsVersion: 1,
      meters: 3000,
      seconds: 3600,
      movingSeconds: 3000,
      movingKmh: 3.6,
      stopSeconds: 600,
      visits: [
        {
          cacheId: 1,
          arriveS: 600,
          leaveS: 900,
          passed: false,
          outcome,
          outcomeBy: "auto",
        },
      ],
    },
  } as unknown as ActivityDetail;
}

/** The server's answer to a file it has imported. */
const imported = {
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
    new: 0,
    updated: 1,
    stale: 0,
    outdated: 0,
    exportedAt: null,
    probablyArchived: { marked: 0, removed: 0 },
  },
  myFinds: false,
  duplicate: false,
};

// ── The app ────────────────────────────────────────────────────────────
let App: () => JSX.Element;
let MyToursPage: () => JSX.Element;
let AlJobFollower: () => null;
let FindsProvider: (p: { children: ReactNode }) => JSX.Element;
let TourSessionProvider: (p: { children: ReactNode }) => JSX.Element;
let PlanningSessionProvider: (p: { children: ReactNode }) => JSX.Element;
let SavedMapProvider: (p: { children: ReactNode }) => JSX.Element;

function Pages(): JSX.Element {
  const shown = useSyncExternalStore(
    (l) => {
      pageListeners.add(l);
      return () => pageListeners.delete(l);
    },
    () => page,
  );
  return shown === "/" ? <App /> : <MyToursPage />;
}

function renderApp(): void {
  // Answers count as fresh for a while, as in main.tsx.
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 30_000 } },
  });
  render(
    <QueryClientProvider client={client}>
      <FindsProvider>
        <TourSessionProvider>
          <PlanningSessionProvider>
            <SavedMapProvider>
              <AlJobFollower />
              <Pages />
            </SavedMapProvider>
          </PlanningSessionProvider>
        </TourSessionProvider>
      </FindsProvider>
    </QueryClientProvider>,
  );
}

const visit = (to: Page) => act(async () => goTo(to));
const button = (name: RegExp): HTMLButtonElement => {
  const found = [
    ...document.querySelectorAll<HTMLButtonElement>("button"),
  ].find((b) =>
    name.test((b.getAttribute("aria-label") ?? b.textContent).trim()),
  );
  if (!found) throw new Error(`There is no button ${name}`);
  return found;
};
const click = (name: RegExp) =>
  act(async () => void fireEvent.click(button(name)));

async function openTour(id: string): Promise<void> {
  await act(async () => openOnMap(id));
  await waitFor(() => expect(findStatus()).not.toBe(""));
}
const findStatus = () =>
  document.querySelector(".tour-find-status")?.textContent ?? "";
const notice = () =>
  document.querySelector(".tour-cache-notice")?.textContent ?? "";
const onMap = () => document.querySelector(".tours-on-map")!.textContent;
const walkList = () =>
  document.querySelector(".tour-walks__list")?.textContent ?? "";
const row = async (name: string) =>
  (await screen.findByText(name)).closest("li")!.textContent;

/** Pick files in the "Your caches" panel. */
async function importFiles(...names: string[]): Promise<void> {
  await click(/^Your caches/);
  const input = document.querySelector('input[type="file"]')!;
  const files = names.map((n) => new File(["<gpx/>"], n));
  await act(async () => void fireEvent.change(input, { target: { files } }));
}

beforeAll(async () => {
  // The first load reads all of the map page from disk: not on a test's time.
  ({ default: App } = await import("./App.js"));
  ({ MyToursPage } = await import("./features/my-tours/MyToursPage.js"));
  ({ AlJobFollower } = await import("./features/data/use-al-job.js"));
  ({ FindsProvider } = await import("./features/finds/FindsProvider.js"));
  ({ TourSessionProvider } = await import(
    "./features/tours/TourSessionProvider.js"
  ));
  ({ PlanningSessionProvider } = await import(
    "./features/planning/PlanningSessionProvider.js"
  ));
  ({ SavedMapProvider } = await import(
    "./features/saved-map/SavedMapProvider.js"
  ));
}, 60_000);

beforeEach(() => {
  localStorage.clear();
  startAccountEpoch();
  setCurrentAccount(null);
  setCurrentAccount("anna");
  page = "/";
  tours = new Map([
    ["a", tour("a", "Tour A")],
    ["b", tour("b", "Tour B")],
  ]);
  walks = new Map();
  vi.stubGlobal("fetch", () => Promise.reject(new Error("no server")));
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("after an import, without a reload", () => {
  it("the open tour shows its archived cache and its finds", async () => {
    renderApp();
    await openTour("a");
    expect(notice()).toBe("");
    expect(findStatus()).toContain("2 of 2 caches still to find");

    uploadGpx.mockImplementation(async () => {
      archiveOneOf("a");
      findOneOf("a");
      return imported;
    });
    await importFiles("older.gpx");

    await waitFor(() => expect(notice()).toContain("1 cache archived"));
    expect(findStatus()).toContain("1 already found");
  });

  it("a walk of the open tour shows its new result", async () => {
    walks.set("a", walk("a", "pending"));
    renderApp();
    await openTour("a");
    await waitFor(() =>
      expect(walkList()).toContain("0 found · 1 not synced yet"),
    );

    uploadGpx.mockImplementation(async () => {
      findOneOf("a");
      walks.set("a", walk("a", "found"));
      return { ...imported, myFinds: true, findsRecorded: 1 };
    });
    await importFiles("my-finds.gpx");

    await waitFor(() => expect(findStatus()).toContain("1 already found"));
    await waitFor(() => expect(walkList()).toContain("1 found"));
    expect(walkList()).not.toContain("not synced yet");
  });

  it("so does a tour that was opened before", async () => {
    renderApp();
    await openTour("a");
    await openTour("b");
    uploadGpx.mockImplementation(async () => {
      archiveOneOf("a");
      return imported;
    });
    await importFiles("older.gpx");

    await openTour("a");
    await waitFor(() => expect(notice()).toContain("1 cache archived"));
  });

  it("My Tours is right at once", async () => {
    renderApp();
    await visit("/tours");
    expect(await row("Tour A")).not.toContain("archived");
    await visit("/");
    uploadGpx.mockImplementation(async () => {
      archiveOneOf("a");
      return imported;
    });
    await importFiles("older.gpx");

    await visit("/tours");
    await waitFor(async () =>
      expect(await row("Tour A")).toContain("1 cache archived"),
    );
  });

  it("also when the user left the map during it: what was imported shows, the rest isn't sent", async () => {
    renderApp();
    let answer!: (v: unknown) => void;
    uploadGpx.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await importFiles("first.gpx", "second.gpx");
    await visit("/tours");
    expect(await row("Tour A")).not.toContain("archived");

    await act(async () => {
      archiveOneOf("a");
      answer(imported);
    });

    await waitFor(async () =>
      expect(await row("Tour A")).toContain("1 cache archived"),
    );
    expect(uploadGpx).toHaveBeenCalledTimes(1);
  });
});

describe("after a walk changes, without a reload", () => {
  const importWalkFile = async () => {
    await click(/^Import a walk/);
    const input = document.querySelector('.walk-import input[type="file"]')!;
    const files = [new File(["<gpx/>"], "walk.gpx")];
    await act(async () => void fireEvent.change(input, { target: { files } }));
    await waitFor(() => expect(button(/^Save walk/).disabled).toBe(false));
    await click(/^Save walk/);
  };

  it("imported into the open tour: nothing is still to find, and the map agrees", async () => {
    renderApp();
    await openTour("a");
    expect(findStatus()).toContain("2 of 2 caches still to find");
    expect(onMap()).toContain("Tour A, walked 0×");

    await importWalkFile();

    await waitFor(() => expect(walkList()).toContain("1 cache"));
    await waitFor(() => expect(findStatus()).toBe(""));
    await waitFor(() => expect(onMap()).toContain("Tour A, walked 1×"));
  });

  it("deleted: the caches are to find again, and the map agrees", async () => {
    walks.set("a", walk("a", "pending"));
    change("a", { walkCount: 1, walkedDays: 1 });
    renderApp();
    await act(async () => openOnMap("a"));
    await waitFor(() => expect(walkList()).toContain("1 cache"));
    expect(findStatus()).toBe("");
    expect(onMap()).toContain("Tour A, walked 1×");

    vi.spyOn(window, "confirm").mockReturnValue(true);
    await click(/^Delete the walk of/);

    await waitFor(() => expect(walkList()).toBe(""));
    await waitFor(() =>
      expect(findStatus()).toContain("2 of 2 caches still to find"),
    );
    await waitFor(() => expect(onMap()).toContain("Tour A, walked 0×"));
  });

  it("only that tour is loaded again, not another one opened before", async () => {
    renderApp();
    await openTour("b");
    await openTour("a");
    getTour.mockClear();
    await importWalkFile();
    await waitFor(() => expect(findStatus()).toBe(""));
    await openTour("b");
    expect(getTour.mock.calls).toEqual([["a"]]);
  });
});

describe("after a change in My Tours, without a reload", () => {
  it("another name: the list, the map and the open tour show it, and nothing is loaded for it", async () => {
    renderApp();
    await openTour("a");
    expect(onMap()).toContain("Tour A");
    await visit("/tours");
    await screen.findByText("Tour A");
    // By now the page has stored every tour for offline use.
    getTour.mockClear();
    listTours.mockClear();

    vi.spyOn(window, "prompt").mockReturnValue("Evening round");
    await click(/^Rename Tour A/);

    await screen.findByText("Evening round");
    expect(screen.queryByText("Tour A")).toBeNull();
    await visit("/");
    expect(onMap()).toContain("Evening round, walked 0×");
    expect(onMap()).not.toContain("Tour A");
    expect(getTour).not.toHaveBeenCalled();
    expect(listTours).not.toHaveBeenCalled();
  });

  it("a share link: the list shows it, and isn't loaded again", async () => {
    renderApp();
    await visit("/tours");
    await screen.findByText("Tour A");
    listTours.mockClear();
    vi.spyOn(window, "prompt").mockReturnValue(null);
    await click(/^Share Tour A/);
    await waitFor(() => button(/^Stop sharing Tour A/));
    expect(listTours).not.toHaveBeenCalled();
  });

  it("no longer shared: the list shows it, and isn't loaded again", async () => {
    change("a", { isShared: true });
    renderApp();
    await visit("/tours");
    await screen.findByText("Tour A");
    listTours.mockClear();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await click(/^Stop sharing Tour A/);
    await waitFor(() => button(/^Share Tour A/));
    expect(listTours).not.toHaveBeenCalled();
  });
});

describe("after an Adventure Lab update, without a reload", () => {
  it("the open tour shows a completed stage", async () => {
    renderApp();
    await openTour("a");
    expect(findStatus()).toContain("2 of 2 caches still to find");

    syncStatus.mockImplementation(async () => {
      findOneOf("a");
      return { phase: "done", importedCaches: 0, crossedOff: 1 };
    });
    await click(/^Your caches/);
    await click(/^Update Adventure Labs for/);

    await waitFor(() => expect(findStatus()).toContain("1 already found"));
  });

  it("also when it ends while the user is in My Tours", async () => {
    renderApp();
    await openTour("a");
    syncStatus.mockResolvedValue({ phase: "fetching" });
    await click(/^Your caches/);
    await click(/^Update Adventure Labs for/);
    await waitFor(() => expect(syncStatus).toHaveBeenCalled());
    await visit("/tours");
    expect(await row("Tour A")).toContain("2 of 2 still to find");

    findOneOf("a");
    syncStatus.mockResolvedValue({
      phase: "done",
      importedCaches: 0,
      crossedOff: 1,
    });

    // It is asked for every 1.5 s.
    await waitFor(
      async () => expect(await row("Tour A")).toContain("1 of 2 still to find"),
      { timeout: 4_000 },
    );
    await visit("/");
    await waitFor(() => expect(findStatus()).toContain("1 already found"));
  });
});
