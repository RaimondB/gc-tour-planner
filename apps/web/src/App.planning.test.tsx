// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

/**
 * What stays of a search and an unsaved tour while the user moves between the
 * map, My Tours and their saved tours. The real map page and My Tours page,
 * without the map itself and with a fake server.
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
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Children,
  isValidElement,
  useEffect,
  useRef,
  useSyncExternalStore,
  type JSX,
  type ReactNode,
} from "react";
import type {
  ClusterCandidate,
  PlanLoopInput,
  PlanResult,
  SavedTourDetail,
} from "@gctp/shared/tours";
import type * as ApiModule from "./lib/api.js";
import { ApiError } from "./lib/api.js";
import { startAccountEpoch } from "./lib/account-epoch.js";
import { setCurrentAccount } from "./lib/account-storage.js";
import { planSignature } from "./lib/persistent-state.js";

// ── Pages ──────────────────────────────────────────────────────────────
type Page = "/" | "/tours" | "/account";
let page: Page = "/";
/** What is behind the "?" of the address. */
let search: object = {};
const pageListeners = new Set<() => void>();
function goTo(next: Page, nextSearch: object = {}): void {
  page = next;
  search = nextSearch;
  for (const l of pageListeners) l();
}
vi.mock("@tanstack/react-router", () => ({
  useNavigate:
    () =>
    ({ to, search }: { to: Page; search?: object }) =>
      goTo(to, search),
  useSearch: () => search,
  Link: ({ to, children }: { to: Page; children: ReactNode }) => (
    <button type="button" onClick={() => goTo(to)}>
      {children}
    </button>
  ),
}));

// ── The map: only a tap on a saved tour, and the search circle ─────────
let openOnMap: (id: string) => void;
interface Circle {
  params: { radiusM: number };
  onRadiusChange: (radiusM: number) => void;
}
let circle: Circle;
let selectOnMap: (ids: ReadonlySet<number>) => void;
let drawOnMap: (ring: [number, number][]) => void;
/** Every zoom to something, by a map that does nothing else. */
const fitBounds = vi.fn();
const map = {
  fitBounds,
  easeTo: () => {},
  flyTo: () => {},
  getZoom: () => 12,
  cameraForBounds: () => undefined,
};
vi.mock("./features/map/MapView.js", () => ({
  MapView: ({
    children,
    onReady,
  }: {
    children: ReactNode;
    onReady: (m: typeof map) => void;
  }) => {
    const ready = useRef(onReady);
    useEffect(() => ready.current(map), []);
    for (const child of Children.toArray(children)) {
      if (!isValidElement<object>(child)) continue;
      const props = child.props;
      if ("onOpenSavedTour" in props)
        openOnMap = props.onOpenSavedTour as typeof openOnMap;
      if ("onRadiusChange" in props) circle = props as Circle;
      if ("onSelectionChange" in props)
        selectOnMap = props.onSelectionChange as typeof selectOnMap;
      if ("onDrawn" in props) drawOnMap = props.onDrawn as typeof drawOnMap;
    }
    return null;
  },
}));

let online = true;
vi.mock("./features/shell/ConnectivityProvider.js", () => ({
  useOnline: () => online,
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
  useLocation: () => ({
    position: null,
    accuracyM: null,
    status: "off",
    enabled: false,
    enable: () => {},
    disable: () => {},
    simulated: false,
  }),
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

// ── The server ─────────────────────────────────────────────────────────
const planLoop = vi.fn<(input: PlanLoopInput) => Promise<PlanResult>>();
const discoverClusters = vi.fn();
const augmentClusterLabs = vi.fn();
const getTour = vi.fn<(id: string) => Promise<SavedTourDetail>>();
const updateTour = vi.fn();
const saveTour = vi.fn();
const saveTourPreview = vi.fn<(id: string, image: Blob) => Promise<void>>();
/** The small image of what the map shows, or null when it can't be made. */
const captureMapSnapshot = vi.fn<() => Promise<Blob | null>>();
vi.mock("./lib/map-snapshot.js", () => ({
  captureMapSnapshot: () => captureMapSnapshot(),
}));
let tours: Map<string, SavedTourDetail>;
vi.mock("./lib/api.js", async (orig) => ({
  ...(await orig<typeof ApiModule>()),
  saveTourPreview: (id: string, image: Blob) => saveTourPreview(id, image),
  listCaches: async () => ({ caches: listed, total: listed.length }),
  listCachesByIds: async () => ({ caches: [] }),
  planLoop: (input: PlanLoopInput) => planLoop(input),
  discoverClusters: (input: unknown) => discoverClusters(input),
  getTour: (id: string) => getTour(id),
  listTours: async () => [...tours.values()],
  listTourFootprints: async () => [],
  updateTour: (id: string, input: unknown) => updateTour(id, input),
  saveTour: (input: unknown) => saveTour(input),
  renameTour: async (id: string, name: string) => {
    tours.set(id, { ...tours.get(id)!, name });
    return tours.get(id);
  },
  deleteTour: async (id: string) => void tours.delete(id),
  augmentClusterLabs: (input: unknown) => augmentClusterLabs(input),
}));

const testCache = (id: number, lng: number) => ({
  id,
  code: `GCTEST${id}`,
  name: `Test cache ${id}`,
  type: "Traditional",
  location: { type: "Point", coordinates: [lng, 52] },
});
const CACHES = [1, 2, 3, 4, 5, 6].map((id) => testCache(id, 5 + id / 1000));
/** What the server has. */
let listed = CACHES;

/** A plan is recognized by its length: "3.0 km". */
function plan(km: number, cacheIds: number[]): PlanResult {
  const at: [number, number] = [5 + km / 1000, 52];
  return {
    orderedCacheIds: cacheIds,
    droppedCacheIds: [],
    droppedCaches: [],
    polyline: { type: "LineString", coordinates: [at, at] },
    totals: { meters: km * 1000, seconds: 60, visitMinutes: 0 },
    parking: { point: { type: "Point", coordinates: at } },
    scoreBreakdown: {},
    legs: [],
  } as unknown as PlanResult;
}

function tour(id: string, name: string, p: PlanResult): SavedTourDetail {
  return {
    id,
    name,
    totalMeters: p.totals.meters,
    totalSeconds: 60,
    cacheCount: p.orderedCacheIds.length,
    isShared: false,
    hasPreview: true,
    startPoint: p.parking.point,
    parkingPoint: null,
    origin: "planned",
    walkCount: 0,
    walkedDays: 0,
    lastWalkedAt: null,
    unavailableCaches: [],
    foundCount: 0,
    stillToFind: p.orderedCacheIds.length,
    foundCacheIds: [],
    createdAt: "2026-06-01T10:00:00.000Z",
    plan: { ...p, caches: [] },
  } as unknown as SavedTourDetail;
}

const cluster = (id: string, cacheIds: number[]): ClusterCandidate => ({
  clusterId: id,
  cacheIds,
  centroid: { type: "Point", coordinates: [5, 52] },
  mstLengthMeters: 1000,
  estimatedTourMeters: 2000,
  score: 1,
  scoreBreakdown: {},
});

const A = "tour-a";
const B = "tour-b";
/** Only in the tests that add it. */
const C = "tour-c";

function answerLater<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// ── The app ────────────────────────────────────────────────────────────
let App: () => JSX.Element;
let MyToursPage: () => JSX.Element;
let FindsProvider: (p: { children: ReactNode }) => JSX.Element;
let TourSessionProvider: (p: { children: ReactNode }) => JSX.Element;
let PlanningSessionProvider: (p: { children: ReactNode }) => JSX.Element;
let SavedMapProvider: (p: { children: ReactNode }) => JSX.Element;

function Pages(): JSX.Element {
  const at = useSyncExternalStore(
    (l) => {
      pageListeners.add(l);
      return () => pageListeners.delete(l);
    },
    () => page,
  );
  if (at === "/") return <App />;
  return at === "/tours" ? <MyToursPage /> : <p>Account page</p>;
}

function renderApp(): void {
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <FindsProvider>
        <TourSessionProvider>
          <PlanningSessionProvider>
            <SavedMapProvider>
              <Pages />
            </SavedMapProvider>
          </PlanningSessionProvider>
        </TourSessionProvider>
      </FindsProvider>
    </QueryClientProvider>,
  );
}

const visit = (to: Page) => act(async () => goTo(to));
/**
 * The first button with this name that isn't hidden. `getAllByRole` works out
 * the styles of the whole page for it, which took about half of the time of
 * these tests.
 */
const button = (name: string | RegExp): HTMLButtonElement => {
  const buttons =
    document.querySelectorAll<HTMLButtonElement>("button:not([role])");
  const found = [...buttons].find((b) => {
    if (b.closest("[hidden], [aria-hidden='true'], [inert]")) return false;
    const label = (b.getAttribute("aria-label") ?? b.textContent).trim();
    return typeof name === "string" ? label === name : name.test(label);
  });
  if (!found) throw new Error(`There is no button ${name}`);
  return found;
};
const click = (name: string | RegExp) =>
  act(async () => void fireEvent.click(button(name)));
const shownKm = () =>
  document.querySelector(".tour-peek__stats strong")?.textContent ?? null;
const sees = (km: string | null) =>
  waitFor(() => expect(shownKm()).toBe(km), { timeout: 3000 });
/** Until the timers that move the map have run. */
const settle = () => act(() => new Promise((r) => setTimeout(r, 50)));
const tapTour = (id: string) => act(async () => openOnMap(id));
const inRow = async (name: string, action: RegExp) => {
  const row = (await screen.findByText(name)).closest("li")!;
  await act(
    async () =>
      void fireEvent.click(
        within(row as HTMLElement).getByRole("button", { name: action }),
      ),
  );
};

/** Before `renderApp`: the step that Anna's map opens on. */
const startAt = (step: string) =>
  localStorage.setItem(
    "gctp:account:anna:ui:active-step",
    JSON.stringify(step),
  );
/** The cluster cards, as whether each is the picked one. */
const cards = () =>
  screen
    .queryAllByRole("option")
    .map((card) => card.getAttribute("aria-selected"));
const FOUND = {
  candidates: [cluster("c1", [1, 2, 3]), cluster("c2", [4, 5])],
  diagnostics: null,
};
/** The step is there once the caches of the search circle have loaded. */
async function toClusters(): Promise<void> {
  await waitFor(() => expect(button(/Pick a cluster/).disabled).toBe(false));
  await click(/Pick a cluster/);
}
async function findClusters(): Promise<void> {
  discoverClusters.mockResolvedValueOnce(FOUND);
  await click(/^(Discover clusters|Re-discover)$/);
  expect(cards()).toEqual(["true", "false"]);
}
async function planSecond(km: number): Promise<void> {
  await click(/#2/);
  planLoop.mockResolvedValueOnce(plan(km, [4, 5]));
  await click(/^Plan cluster #2/);
  await sees(`${km}.0 km`);
}
async function replanTo(km: number): Promise<void> {
  planLoop.mockResolvedValueOnce(plan(km, [1, 2]));
  await click("Replan");
  await sees(`${km}.0 km`);
}

beforeAll(async () => {
  // The first load reads all of the map page from disk: not on a test's time.
  ({ default: App } = await import("./App.js"));
  ({ MyToursPage } = await import("./features/my-tours/MyToursPage.js"));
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
  search = {};
  online = true;
  listed = CACHES;
  tours = new Map([
    [A, tour(A, "Tour A", plan(3, [1, 2]))],
    [B, tour(B, "Tour B", plan(5, [3, 4]))],
  ]);
  getTour.mockImplementation(async (id) => {
    const t = tours.get(id);
    if (!t) throw new Error("404");
    return t;
  });
  updateTour.mockImplementation(
    async (id: string, input: { name: string; plan: PlanResult }) => {
      tours.set(id, tour(id, input.name, input.plan));
      return tours.get(id);
    },
  );
  saveTour.mockImplementation(
    async (input: { name: string; plan: PlanResult }) => {
      tours.set("tour-new", tour("tour-new", input.name, input.plan));
      return tours.get("tour-new");
    },
  );
  captureMapSnapshot.mockResolvedValue(null);
  saveTourPreview.mockResolvedValue();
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
  vi.unstubAllGlobals();
});

describe("a cluster and the 50 caches of a tour (FR-T3.1)", () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
  const NOTE =
    "64 caches. A tour holds up to 50, so the ones nearest the centre are planned. Draw an area to choose yourself.";
  const NO_ROOM = "No room for Adventure Labs: a tour holds up to 50 caches.";
  async function findOne(caches: number): Promise<void> {
    startAt("clusters");
    renderApp();
    discoverClusters.mockResolvedValueOnce({
      candidates: [cluster("c1", ids(caches))],
      diagnostics: null,
    });
    await click("Discover clusters");
  }
  /** What a screen reader says about the button besides its name. */
  const describedBy = (b: HTMLElement) =>
    document.getElementById(b.getAttribute("aria-describedby") ?? "")
      ?.textContent ?? null;

  it("says before planning that 64 caches are too many, and sends them all", async () => {
    await findOne(64);
    expect(describedBy(button("Plan cluster #1 (up to 50 caches)"))).toBe(NOTE);
    const labs = button("Add Adventure Labs");
    expect(labs.disabled).toBe(true);
    expect(describedBy(labs)).toBe(NO_ROOM);

    planLoop.mockResolvedValueOnce(plan(4, ids(50)));
    await click("Plan cluster #1 (up to 50 caches)");
    await sees("4.0 km");
    expect(planLoop.mock.calls[0]![0].cacheIds).toHaveLength(64);
  });

  it("has no note at 50 caches, but no room for labs either", async () => {
    await findOne(50);
    expect(describedBy(button("Plan cluster #1 (50 caches)"))).toBeNull();
    expect(button("Add Adventure Labs").disabled).toBe(true);
  });

  it("changes nothing for a smaller cluster", async () => {
    await findOne(40);
    expect(describedBy(button("Plan cluster #1 (40 caches)"))).toBeNull();
    expect(button("Add Adventure Labs").disabled).toBe(false);
    expect(screen.queryByText(/A tour holds up to/)).toBeNull();
  });

  it("repeats the note beside Plan in the next step", async () => {
    await findOne(64);
    await click(/Plan & export/);
    expect(describedBy(button("Plan"))).toBe(NOTE);
  });

  it("sends the 200 nearest of a drawn area, and still says that 50 are planned", async () => {
    listed = Array.from({ length: 230 }, (_, i) =>
      testCache(i + 1, 5 + i / 100_000),
    );
    startAt("clusters");
    renderApp();
    await act(async () =>
      drawOnMap([
        [4.99, 51.99],
        [5.01, 51.99],
        [5.01, 52.01],
        [4.99, 52.01],
      ]),
    );
    await waitFor(() => expect(button("Plan your area").disabled).toBe(false));
    const card = document.querySelector(".drawn-area")!;
    expect(card.textContent).toContain("Your area · 50 caches");
    expect(card.textContent).toContain(
      "230 caches inside — planning the 50 nearest its centre. Draw a smaller area to choose.",
    );
    planLoop.mockResolvedValueOnce(plan(4, ids(50)));
    await click("Plan your area");
    await sees("4.0 km");
    expect(planLoop.mock.calls[0]![0].cacheIds).toEqual(ids(200));
  });

  it("copies the 50 nearest of a drawn area to edit by hand", async () => {
    listed = Array.from({ length: 60 }, (_, i) =>
      testCache(i + 1, 5 + i / 100_000),
    );
    startAt("clusters");
    renderApp();
    await act(async () =>
      drawOnMap([
        [4.99, 51.99],
        [5.01, 51.99],
        [5.01, 52.01],
        [4.99, 52.01],
      ]),
    );
    await waitFor(() => expect(button("Edit by hand").disabled).toBe(false));
    await click("Edit by hand");
    expect(button("Plan this set (50)")).toBeTruthy();
  });

  it("says it for a set picked by hand, without the advice to draw", async () => {
    startAt("clusters");
    renderApp();
    await act(async () => selectOnMap(new Set(ids(64))));
    expect(describedBy(button("Plan this set (up to 50 caches)"))).toBe(
      "64 caches. A tour holds up to 50, so the ones nearest the centre are planned.",
    );
  });
});

describe("an unsaved tour and the saved tours", () => {
  it("keeps the tour that was opened while a replan was under way", async () => {
    renderApp();
    await tapTour(A);
    await sees("3.0 km");
    const answer = answerLater<PlanResult>();
    planLoop.mockReturnValueOnce(answer.promise);
    await click("Replan");
    await tapTour(B);
    await sees("5.0 km");

    await act(async () => answer.resolve(plan(2, [1, 2])));

    // Tour A's new route must not be saved over B, nor take its place on screen.
    await click(/Save changes/);
    await waitFor(() => expect(updateTour).toHaveBeenCalled());
    const [id, saved] = updateTour.mock.calls[0]!;
    expect([id, saved.plan.totals.meters]).toEqual([B, 5000]);
    expect(shownKm()).toBe("5.0 km");
  });

  it("still saves over the opened tour after a second replan in a row", async () => {
    renderApp();
    await tapTour(A);
    await sees("3.0 km");
    planLoop.mockResolvedValueOnce(plan(2, [1, 2]));
    await click("Replan");
    await sees("2.0 km");
    planLoop.mockResolvedValueOnce(plan(1, [1, 2]));
    await click("Replan");
    await sees("1.0 km");

    await click(/Save changes/);
    await waitFor(() => expect(updateTour).toHaveBeenCalled());
    const [id, saved] = updateTour.mock.calls[0]!;
    expect([id, saved.plan.totals.meters]).toEqual([A, 1000]);
    expect(saveTour).not.toHaveBeenCalled();
  });

  it("keeps the new name of an opened tour that was renamed in My Tours", async () => {
    renderApp();
    await tapTour(A);
    await sees("3.0 km");
    await visit("/tours");
    vi.stubGlobal("prompt", () => "New name");
    await inRow("Tour A", /^Rename/);
    await screen.findByText("New name");
    await visit("/");
    await sees("3.0 km");

    await click(/Save changes/);
    await waitFor(() => expect(updateTour).toHaveBeenCalled());
    expect(updateTour.mock.calls[0]![1].name).toBe("New name");
    expect(tours.get(A)!.name).toBe("New name");
  });

  it("saves over the opened tour after two replans and a visit to another page", async () => {
    renderApp();
    await tapTour(A);
    await sees("3.0 km");
    await replanTo(2);
    await replanTo(1);
    await visit("/account");
    await visit("/");
    expect(shownKm()).toBe("1.0 km");

    await click(/Save changes/);
    await waitFor(() => expect(tours.get(A)!.totalMeters).toBe(1000));
    expect(saveTour).not.toHaveBeenCalled();
    expect(tours.size).toBe(2);
  });

  it("shows in a tour that was open what adding labs to a cluster found out", async () => {
    const stillToFind = () =>
      document.querySelector(".tour-find-status")?.textContent ?? "";
    renderApp();
    await tapTour(A);
    await sees("3.0 km");
    expect(stillToFind()).toContain("2 of 2");
    await toClusters();
    await findClusters();
    await click(/#1/);

    augmentClusterLabs.mockImplementation(async () => {
      tours.set(A, { ...tours.get(A)!, foundCount: 1, stillToFind: 1 });
      return { cacheIds: [1, 2, 3, 6], added: 1, skipped: 0 };
    });
    await click("Add Adventure Labs");
    await screen.findByText("Added 1 stage.");

    await tapTour(A);
    await waitFor(() => expect(stillToFind()).toContain("1 already found"));
  });

  it("follows a new name while the tour is being replanned", async () => {
    renderApp();
    await tapTour(A);
    await sees("3.0 km");
    const answer = answerLater<PlanResult>();
    planLoop.mockReturnValueOnce(answer.promise);
    await click("Replan");
    await visit("/tours");
    vi.stubGlobal("prompt", () => "New name");
    await inRow("Tour A", /^Rename/);
    await screen.findByText("New name");
    await act(async () => answer.resolve(plan(2, [1, 2])));
    await visit("/");
    await sees("2.0 km");

    await click(/Save changes/);
    await waitFor(() => expect(updateTour).toHaveBeenCalled());
    expect(updateTour.mock.calls[0]![0]).toBe(A);
    expect(updateTour.mock.calls[0]![1].name).toBe("New name");
  });

  it("keeps the replan of a tour that was deleted, to save as a new one", async () => {
    renderApp();
    await tapTour(A);
    await sees("3.0 km");
    await replanTo(2);
    await visit("/tours");
    vi.stubGlobal("confirm", () => true);
    await inRow("Tour A", /^Delete/);
    await waitFor(() => expect(screen.queryByText("Tour A")).toBeNull());
    await visit("/");

    expect(shownKm()).toBe("2.0 km");
    expect(screen.queryByRole("button", { name: /Save changes/ })).toBeNull();
    expect(button(/Save tour/).disabled).toBe(false);
  });

  it("closes an opened tour that was deleted", async () => {
    renderApp();
    await tapTour(A);
    await sees("3.0 km");
    await visit("/tours");
    vi.stubGlobal("confirm", () => true);
    await inRow("Tour A", /^Delete/);
    await waitFor(() => expect(screen.queryByText("Tour A")).toBeNull());
    await visit("/");
    expect(shownKm()).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows the new tour after saving, and doesn't offer to save it again", async () => {
    startAt("clusters");
    renderApp();
    await findClusters();
    await planSecond(4);
    vi.stubGlobal("prompt", () => "My loop");
    await click(/Save tour/);
    // Saving ends in My Tours.
    await screen.findByText("My loop");
    await visit("/");

    await sees("4.0 km");
    expect(screen.queryByRole("button", { name: /Save tour/ })).toBeNull();
    expect(button(/Save changes/).title).toContain("My loop");
    expect(saveTour).toHaveBeenCalledTimes(1);
    // The clusters are still there for another tour.
    await toClusters();
    expect(cards()).toHaveLength(2);
  });

  it("a new tour is in sight after saving, whatever My Tours showed last (FR-P2.7)", async () => {
    tours.set(C, {
      ...tour(C, "Walked", plan(2, [5])),
      walkCount: 1,
    } as SavedTourDetail);
    startAt("clusters");
    renderApp();
    await visit("/tours");
    await screen.findByText("Tour A");
    await click(/^Done/);
    expect(screen.queryByText("Tour A")).toBeNull();
    await visit("/");
    await findClusters();
    await planSecond(4);
    vi.stubGlobal("prompt", () => "My loop");
    await click(/Save tour/);
    await screen.findByText("My loop");
    expect(button(/^All/).getAttribute("aria-pressed")).toBe("true");
  });

  it("keeps the new name of a tour that was renamed while it was loading", async () => {
    renderApp();
    const before = answerLater<SavedTourDetail>();
    getTour.mockReturnValueOnce(before.promise);
    await tapTour(A);
    await visit("/tours");
    vi.stubGlobal("prompt", () => "New name");
    await inRow("Tour A", /^Rename/);
    await screen.findByText("New name");
    await visit("/");
    await act(async () => before.resolve(tour(A, "Tour A", plan(3, [1, 2]))));
    await sees("3.0 km");

    await click(/Save changes/);
    await waitFor(() => expect(updateTour).toHaveBeenCalled());
    expect(updateTour.mock.calls[0]![1].name).toBe("New name");
  });

  it("zooms to a tour each time it is opened, not when coming back", async () => {
    renderApp();
    await tapTour(A);
    await sees("3.0 km");
    await settle();
    fitBounds.mockClear();
    await visit("/tours");
    await visit("/");
    await settle();
    expect(fitBounds).not.toHaveBeenCalled();

    await visit("/tours");
    await inRow("Tour A", /^Open/);
    expect(page).toBe("/");
    await settle();
    expect(fitBounds).toHaveBeenCalledTimes(1);
    await tapTour(A);
    await settle();
    expect(fitBounds).toHaveBeenCalledTimes(2);
  });

  it("closes the opened tour at a new search", async () => {
    startAt("clusters");
    renderApp();
    await tapTour(A);
    await sees("3.0 km");
    await toClusters();
    await findClusters();
    await click(/Plan & export/);
    expect(shownKm()).toBeNull();
    expect(screen.getByText(/^Cluster #1/)).toBeTruthy();
  });

  it("keeps a tour that was opened after the search started", async () => {
    startAt("clusters");
    renderApp();
    const answer = answerLater<unknown>();
    discoverClusters.mockReturnValueOnce(answer.promise);
    await click("Discover clusters");
    await tapTour(A);
    await sees("3.0 km");
    await act(async () => answer.resolve(FOUND));
    expect(shownKm()).toBe("3.0 km");
    await toClusters();
    expect(cards()).toHaveLength(2);
  });

  it("gives up a tour that is still loading when another is planned", async () => {
    startAt("clusters");
    renderApp();
    await findClusters();
    const load = answerLater<SavedTourDetail>();
    getTour.mockReturnValueOnce(load.promise);
    await tapTour(A);
    const answer = answerLater<PlanResult>();
    planLoop.mockReturnValueOnce(answer.promise);
    await click(/^Plan cluster #1/);
    await act(async () => load.resolve(tours.get(A)!));
    await click(/Plan & export/);
    expect(shownKm()).toBeNull();
    await act(async () => answer.resolve(plan(4, [1, 2, 3])));
    await sees("4.0 km");
  });

  it("keeps the tour on screen when an earlier one is saved meanwhile", async () => {
    startAt("clusters");
    renderApp();
    await findClusters();
    await planSecond(4);
    vi.stubGlobal("prompt", () => "My loop");
    const answer = answerLater<SavedTourDetail>();
    saveTour.mockReturnValueOnce(answer.promise);
    await click(/Save tour/);
    await tapTour(B);
    await sees("5.0 km");
    await act(async () =>
      answer.resolve(tour("tour-new", "My loop", plan(4, [4, 5]))),
    );
    await visit("/");
    expect(shownKm()).toBe("5.0 km");
  });

  it("saves nothing when the name is cancelled", async () => {
    startAt("clusters");
    renderApp();
    await findClusters();
    await planSecond(4);
    const prompt = vi.fn(() => null);
    vi.stubGlobal("prompt", prompt);
    await click(/Save tour/);
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(saveTour).not.toHaveBeenCalled();
    expect(page).toBe("/");
    expect(button(/Save tour/).disabled).toBe(false);
  });

  it("can't be saved while offline", async () => {
    startAt("clusters");
    renderApp();
    await findClusters();
    await planSecond(4);
    const offline = (name: RegExp) => {
      expect(button(name).disabled).toBe(true);
      return button(name).title;
    };
    const REASON = "Unavailable offline — reconnect to continue.";
    await visit("/account");
    online = false;
    await visit("/");
    expect(offline(/Save tour/)).toBe(REASON);

    await tapTour(A);
    await sees("3.0 km");
    expect(offline(/Save changes/)).toBe(REASON);
    offline(/Save as a copy/);
  });

  it("says for a moment that the changes are saved", async () => {
    renderApp();
    await tapTour(A);
    await sees("3.0 km");
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout"],
      shouldAdvanceTime: true,
    });
    try {
      await click(/Save changes/);
      await waitFor(() => button("Saved ✓"));
      await act(() => vi.advanceTimersByTimeAsync(3000));
      expect(button("Save changes").disabled).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  describe("when saving fails", () => {
    const MESSAGE = "Not saved. Check your connection and try again.";
    const alert = () => screen.queryByRole("alert")?.textContent ?? null;
    let answer: ReturnType<typeof answerLater<SavedTourDetail>>;
    async function trySaving(): Promise<void> {
      vi.stubGlobal("prompt", () => "My loop");
      answer = answerLater<SavedTourDetail>();
      saveTour.mockReturnValueOnce(answer.promise);
      await click(/Save tour/);
    }
    const fail = () =>
      act(async () => answer.reject(new Error("500 Internal Server Error")));
    beforeEach(async () => {
      startAt("clusters");
      renderApp();
      await findClusters();
      await planSecond(4);
    });

    it("says so by the save buttons, until the next try", async () => {
      await trySaving();
      await fail();
      expect(alert()).toBe(MESSAGE);
      const buttons = button(/Save tour/).closest(".gpx-quick")!;
      expect(buttons.previousElementSibling).toBe(screen.getByRole("alert"));
      expect(screen.queryByText(/500/)).toBeNull();
      expect(page).toBe("/");
      expect(shownKm()).toBe("4.0 km");
      expect(button(/Save tour/).disabled).toBe(false);

      await trySaving();
      expect(alert()).toBeNull();
    });

    it("still says so after coming back from another page", async () => {
      await trySaving();
      await visit("/tours");
      await fail();
      await visit("/");
      expect(alert()).toBe(MESSAGE);
    });

    it("doesn't say so about another tour or plan", async () => {
      await trySaving();
      await fail();
      await replanTo(2);
      expect(alert()).toBeNull();

      await trySaving();
      await tapTour(A);
      await sees("3.0 km");
      await fail();
      expect(alert()).toBeNull();
    });

    it("says that a tour is gone, and saves it as a copy", async () => {
      await tapTour(A);
      await sees("3.0 km");
      await replanTo(2);
      tours.delete(A); // on another device
      updateTour.mockRejectedValueOnce(new ApiError(404, "/tours", "{}"));
      await click(/Save changes/);
      expect(alert()).toBe("This tour no longer exists. Save it as a copy.");

      vi.stubGlobal("prompt", (_: string, suggested: string) => suggested);
      saveTour.mockRejectedValueOnce(new ApiError(404, "/tours", "{}"));
      await click(/Save as a copy/);
      expect(alert()).toBe(MESSAGE); // there is no saved tour to be gone

      await click(/Save as a copy/);
      await screen.findByText("Tour A (copy)");
      expect(tours.get("tour-new")!.totalMeters).toBe(2000);
      await visit("/");
      await sees("2.0 km");
      expect(alert()).toBeNull();
      expect(button(/Save changes/).title).toContain("Tour A (copy)");
    });

    it("doesn't call a tour gone when the server fails", async () => {
      await tapTour(A);
      await sees("3.0 km");
      updateTour.mockRejectedValueOnce(new ApiError(500, "/tours", "{}"));
      await click(/Save changes/);
      expect(alert()).toBe(MESSAGE);
    });

    it("doesn't say so again when a tour is opened anew", async () => {
      await tapTour(A);
      await sees("3.0 km");
      updateTour.mockRejectedValueOnce(new Error("500"));
      await click(/Save changes/);
      expect(alert()).toBe(MESSAGE);
      await tapTour(B);
      await sees("5.0 km");
      await tapTour(A);
      await sees("3.0 km");
      expect(alert()).toBeNull();
    });
  });

  describe("when planning fails", () => {
    const MESSAGE = "Not planned. Check your connection and try again.";
    const alert = () => screen.queryByRole("alert")?.textContent ?? null;
    /** The message is there once, in the same block as the button. */
    const saysSoBy = (name: string | RegExp, block: string) => {
      expect(alert()).toBe(MESSAGE);
      expect(screen.getByRole("alert").closest(block)).toBe(
        button(name).closest(block),
      );
    };
    const noConnection = () => new TypeError("Failed to fetch");
    async function failTo(name: string | RegExp): Promise<void> {
      planLoop.mockRejectedValueOnce(noConnection());
      await click(name);
    }

    it.each([
      ["there is no connection", noConnection()],
      ["the server fails", new ApiError(503, "/tours/plan", "<html>")],
    ])("says so by Replan when %s, until the next try", async (_, error) => {
      renderApp();
      await tapTour(A);
      await sees("3.0 km");
      planLoop.mockRejectedValueOnce(error);
      await click("Replan");
      saysSoBy("Replan", ".command-panel__peek");
      expect(screen.queryByText(/Failed to fetch|503/)).toBeNull();
      expect(shownKm()).toBe("3.0 km");
      expect(button("Replan").disabled).toBe(false);
      expect(planLoop).toHaveBeenCalledTimes(1);

      const answer = answerLater<PlanResult>();
      planLoop.mockReturnValueOnce(answer.promise);
      await click("Replan");
      expect(alert()).toBeNull();
      await act(async () => answer.resolve(plan(2, [1, 2])));
      await sees("2.0 km");
      expect(alert()).toBeNull();
    });

    it("says so by the button of a cluster, also on the next step", async () => {
      startAt("clusters");
      renderApp();
      await findClusters();
      await failTo(/^Plan cluster #1/);
      saysSoBy(/^Plan cluster #1/, ".command-panel__peek");
      expect(screen.queryByText(/Failed to fetch/)).toBeNull();
      await click(/Plan & export/);
      saysSoBy("Plan", ".command-panel__peek");
      expect(screen.queryByText(/Failed to fetch/)).toBeNull();
    });

    it("says so by the button of a selection made by hand", async () => {
      startAt("clusters");
      renderApp();
      await findClusters();
      await act(async () => selectOnMap(new Set([1, 2])));
      await failTo(/^Plan this set/);
      saysSoBy(/^Plan this set/, ".selected-set");
    });

    it("no longer says so once a cache is taken out of that selection", async () => {
      startAt("clusters");
      renderApp();
      await findClusters();
      await act(async () => selectOnMap(new Set([1, 2, 3])));
      await failTo(/^Plan this set/);
      saysSoBy(/^Plan this set/, ".selected-set");
      await click("✕");
      expect(button("Plan this set (2)").disabled).toBe(false);
      expect(alert()).toBeNull();
    });

    it("says so by the button of a drawn area", async () => {
      startAt("clusters");
      renderApp();
      await findClusters();
      await act(async () =>
        drawOnMap([
          [4.99, 51.99],
          [5.02, 51.99],
          [5.02, 52.01],
          [4.99, 52.01],
        ]),
      );
      await waitFor(() =>
        expect(button("Plan your area").disabled).toBe(false),
      );
      await failTo("Plan your area");
      saysSoBy("Plan your area", ".drawn-area");
    });

    it("says so by 'Replan without them', and by Replan after coming back", async () => {
      tours.set(C, {
        ...tour(C, "Tour C", plan(6, [1, 2, 3])),
        unavailableCaches: [{ id: 3, status: "archived" }],
      } as SavedTourDetail);
      renderApp();
      await tapTour(C);
      await sees("6.0 km");
      await failTo("Replan without them");
      saysSoBy("Replan without them", ".tour-cache-notice");
      await visit("/tours");
      await visit("/");
      saysSoBy("Replan", ".command-panel__peek");
      await failTo("Replan without them");
      saysSoBy("Replan without them", ".tour-cache-notice");
      await failTo("Replan");
      saysSoBy("Replan", ".command-panel__peek");
    });

    it.each([
      "Can't plan this: a tour holds up to 50 caches, and an Adventure Lab in it has more.",
      "Can't plan this: not all stages of its Adventure Lab can be reached on foot.",
      "Can't plan this: too few of these caches can be linked on foot.",
    ])(
      "says by the button, without the server's codes: %s",
      async (sentence) => {
        startAt("clusters");
        renderApp();
        await findClusters();
        planLoop.mockRejectedValueOnce(
          new ApiError(
            400,
            "/tours/plan",
            JSON.stringify({
              message: sentence,
              error: "Bad Request",
              statusCode: 400,
            }),
          ),
        );
        await click(/^Plan cluster #1/);
        expect(alert()).toBe(sentence);
        expect(
          screen.getByRole("alert").closest(".command-panel__peek"),
        ).not.toBeNull();
        expect(screen.queryByText(/400|Bad Request/)).toBeNull();
      },
    );

    it("shows any other refusal as before, below the buttons", async () => {
      renderApp();
      await tapTour(A);
      await sees("3.0 km");
      planLoop.mockRejectedValueOnce(
        new ApiError(422, "/tours/plan", "No route"),
      );
      await click("Replan");
      expect(alert()).toBeNull();
      const text = screen.getByText("422 /tours/plan: No route");
      expect(text.closest(".command-panel__peek")).toBeNull();
    });

    it("still says so when it failed on another page", async () => {
      renderApp();
      await tapTour(A);
      await sees("3.0 km");
      const answer = answerLater<PlanResult>();
      planLoop.mockReturnValueOnce(answer.promise);
      await click("Replan");
      await visit("/tours");
      await act(async () => answer.reject(noConnection()));
      await visit("/");
      expect(alert()).toBe(MESSAGE);
      expect(shownKm()).toBe("3.0 km");
      expect(planLoop).toHaveBeenCalledTimes(1);
    });

    it("doesn't say so about another tour", async () => {
      renderApp();
      await tapTour(A);
      await sees("3.0 km");
      await failTo("Replan");
      await tapTour(B);
      await sees("5.0 km");
      expect(alert()).toBeNull();
    });

    it("doesn't say so about another cluster or a new search", async () => {
      startAt("clusters");
      renderApp();
      await findClusters();
      await failTo(/^Plan cluster #1/);
      await click(/#2/);
      expect(alert()).toBeNull();
      await failTo(/^Plan cluster #2/);
      expect(alert()).toBe(MESSAGE);
      await act(async () => circle.onRadiusChange(600));
      await findClusters();
      expect(alert()).toBeNull();
    });

    it("doesn't say so once the tour is deleted", async () => {
      startAt("clusters");
      renderApp();
      await findClusters();
      await tapTour(A);
      await sees("3.0 km");
      await failTo("Replan");
      await visit("/tours");
      vi.stubGlobal("confirm", () => true);
      await inRow("Tour A", /^Delete/);
      await waitFor(() => expect(screen.queryByText("Tour A")).toBeNull());
      await visit("/");
      await toClusters();
      await act(async () => selectOnMap(new Set([1, 2])));
      expect(button(/^Plan this set/).disabled).toBe(false);
      expect(alert()).toBeNull();
    });

    it("doesn't tell the next account", async () => {
      renderApp();
      await tapTour(A);
      await sees("3.0 km");
      await failTo("Replan");
      expect(alert()).toBe(MESSAGE);
      act(() => {
        startAccountEpoch();
        setCurrentAccount(null);
        setCurrentAccount("ben");
      });
      expect(alert()).toBeNull();
      await tapTour(A);
      await sees("3.0 km");
      expect(alert()).toBeNull();
    });
  });

  describe("when a search fails", () => {
    const MESSAGE = "Search failed. Check your connection and try again.";
    const alert = () => screen.queryByRole("alert")?.textContent ?? null;
    const saysSoIn = (block: string) => {
      expect(alert()).toBe(MESSAGE);
      expect(screen.getByRole("alert").closest(block)).not.toBeNull();
      expect(screen.queryByText(/Failed to fetch|503/)).toBeNull();
    };
    const noConnection = () => new TypeError("Failed to fetch");
    async function failTo(target: HTMLElement): Promise<void> {
      discoverClusters.mockRejectedValueOnce(noConnection());
      await act(async () => void fireEvent.click(target));
    }
    /** The button in the panel below, which is there with any clusters. */
    const inPanel = () =>
      document.querySelector<HTMLElement>(".planner-actions button")!;
    beforeEach(async () => {
      startAt("clusters");
      renderApp();
      await waitFor(() =>
        expect(button("Discover clusters").disabled).toBe(false),
      );
    });

    it.each([
      ["there is no connection", noConnection()],
      ["the server fails", new ApiError(503, "/tours/clusters", "<html>")],
    ])("says so by the button when %s, until a new try", async (_, error) => {
      discoverClusters.mockRejectedValueOnce(error);
      await click("Discover clusters");
      saysSoIn(".command-panel__peek");
      expect(button("Discover clusters").disabled).toBe(false);
      expect(discoverClusters).toHaveBeenCalledTimes(1);

      const answer = answerLater<unknown>();
      discoverClusters.mockReturnValueOnce(answer.promise);
      await click("Discover clusters");
      expect(alert()).toBeNull();
      await act(async () => answer.resolve(FOUND));
      expect(cards()).toHaveLength(2);
      expect(alert()).toBeNull();
    });

    it("says so by Re-discover, and keeps the clusters", async () => {
      await findClusters();
      await act(async () => circle.onRadiusChange(600));
      await waitFor(() => expect(button("Re-discover").disabled).toBe(false));
      await failTo(button("Re-discover"));
      saysSoIn(".stale-banner");
      expect(cards()).toEqual(["true", "false"]);
    });

    it("says so by the button in the panel, and in view after coming back", async () => {
      await findClusters();
      await failTo(inPanel());
      saysSoIn(".planner-sidebar");
      expect(
        screen.getByRole("alert").closest(".command-panel__peek"),
      ).toBeNull();
      expect(cards()).toHaveLength(2);
      await visit("/tours");
      await visit("/");
      saysSoIn(".command-panel__peek");
    });

    it("still says so when it failed on another page", async () => {
      const answer = answerLater<unknown>();
      discoverClusters.mockReturnValueOnce(answer.promise);
      await click("Discover clusters");
      await visit("/tours");
      await act(async () => answer.reject(noConnection()));
      await visit("/");
      saysSoIn(".command-panel__peek");
      expect(discoverClusters).toHaveBeenCalledTimes(1);
    });

    it("doesn't say so once a plan or a tour takes over", async () => {
      await findClusters();
      await failTo(inPanel());
      expect(alert()).toBe(MESSAGE);
      planLoop.mockReturnValueOnce(answerLater<PlanResult>().promise);
      await click(/^Plan cluster #1/);
      expect(alert()).toBeNull();

      await failTo(inPanel());
      expect(alert()).toBe(MESSAGE);
      await tapTour(A);
      await sees("3.0 km");
      await toClusters();
      expect(alert()).toBeNull();
    });

    it("shows any other refusal as before, in the panel", async () => {
      discoverClusters.mockRejectedValueOnce(
        new ApiError(422, "/tours/clusters", "Too large"),
      );
      await click("Discover clusters");
      expect(alert()).toBeNull();
      const text = screen.getByText("422 /tours/clusters: Too large");
      expect(text.className).toBe("planner-error");
    });

    it("doesn't tell the next account", async () => {
      await failTo(button("Discover clusters"));
      expect(alert()).toBe(MESSAGE);
      act(() => {
        startAccountEpoch();
        setCurrentAccount(null);
        localStorage.setItem("gctp:account:ben:ui:active-step", '"clusters"');
        setCurrentAccount("ben");
      });
      expect(button("Discover clusters")).toBeTruthy();
      expect(alert()).toBeNull();
    });
  });

  it("hides the unsaved tour while another loads, and gives it up only then", async () => {
    startAt("clusters");
    renderApp();
    await findClusters();
    await planSecond(4);
    const answer = answerLater<SavedTourDetail>();
    getTour.mockReturnValueOnce(answer.promise);
    await tapTour(A);
    expect(shownKm()).toBeNull();
    expect(screen.getByText("Loading…")).toBeTruthy();
    await act(async () => answer.reject(new Error("failed")));

    // Couldn't be opened: nothing is lost.
    await sees("4.0 km");
    expect(screen.getByRole("alert").textContent).toContain(
      "Couldn’t open that tour",
    );
    await click("Dismiss");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(button(/Save tour/).disabled).toBe(false);

    await tapTour(A);
    await sees("3.0 km");
    await visit("/account");
    await visit("/");
    expect(shownKm()).toBe("3.0 km");
    await toClusters();
    expect(cards()).toHaveLength(2);
  });

  it("starts a new tour after a new search", async () => {
    startAt("clusters");
    renderApp();
    await tapTour(A);
    await sees("3.0 km");
    await replanTo(2);
    await toClusters();
    await findClusters();
    await planSecond(4);
    expect(screen.queryByRole("button", { name: /Save changes/ })).toBeNull();
    expect(button(/Save tour/).disabled).toBe(false);
  });
});

describe("the small image of a saved tour (FR-W4)", () => {
  const IMAGE = new Blob(["image"]);
  const withoutImage = (id: string) =>
    tours.set(id, { ...tours.get(id)!, hasPreview: false });
  const thumbs = () => document.querySelectorAll("img.tours-list__thumb");

  it("saved without a new image: My Tours has none, and every opening tries again", async () => {
    updateTour.mockImplementation(async (id, input) => {
      tours.set(id, tour(id, input.name, input.plan));
      withoutImage(id);
      return tours.get(id);
    });
    renderApp();
    await tapTour(A);
    await sees("3.0 km");
    await replanTo(2);
    await click(/Save changes/);
    await waitFor(() => button("Saved ✓"));
    expect(saveTourPreview).not.toHaveBeenCalled();
    await visit("/tours");
    await screen.findByText("Tour A");
    expect(thumbs()).toHaveLength(1); // Tour B's

    await visit("/");
    await tapTour(A);
    await sees("2.0 km");
    await tapTour(B);
    await sees("5.0 km");
    expect(saveTourPreview).not.toHaveBeenCalled();
    captureMapSnapshot.mockResolvedValue(IMAGE);
    await tapTour(A);
    await sees("2.0 km");
    await waitFor(() =>
      expect(saveTourPreview.mock.calls).toEqual([[A, IMAGE]]),
    );
  });

  describe("saving a new route", () => {
    beforeEach(async () => {
      updateTour.mockImplementation(async (id, input) => {
        tours.set(id, tour(id, input.name, input.plan));
        withoutImage(id);
        return tours.get(id);
      });
      saveTourPreview.mockImplementation(async (id) => {
        tours.set(id, { ...tours.get(id)!, hasPreview: true });
      });
      renderApp();
      await tapTour(A);
      await sees("3.0 km");
      await replanTo(2);
    });

    it("has its image in My Tours on arrival", async () => {
      captureMapSnapshot.mockResolvedValue(IMAGE);
      await click(/Save changes/);
      await waitFor(() => button("Saved ✓"));
      expect(saveTourPreview.mock.calls).toEqual([[A, IMAGE]]);
      await visit("/tours");
      await screen.findByText("Tour A");
      expect(thumbs()).toHaveLength(2);
    });

    it.each([
      ["a replan", () => replanTo(4)],
      ["opening another tour", () => tapTour(B).then(() => sees("5.0 km"))],
    ])("stores no image of %s during the save", async (_, change) => {
      const image = answerLater<Blob | null>();
      captureMapSnapshot.mockReturnValueOnce(image.promise);
      await click(/Save changes/);
      await waitFor(() => expect(captureMapSnapshot).toHaveBeenCalled());
      await change();
      await act(async () => image.resolve(IMAGE));
      await waitFor(() => expect(tours.get(A)!.totalMeters).toBe(2000));
      expect(saveTourPreview).not.toHaveBeenCalled();

      captureMapSnapshot.mockResolvedValue(IMAGE);
      await visit("/tours");
      await inRow("Tour A", /^Open/);
      await sees("2.0 km");
      await waitFor(() =>
        expect(saveTourPreview.mock.calls).toEqual([[A, IMAGE]]),
      );
    });
  });

  it("is stored for a tour saved with a leg edited by hand", async () => {
    const route = (lat: number) => ({
      meters: 3000,
      seconds: 60,
      geometry: {
        type: "LineString" as const,
        coordinates: [
          [5, 52],
          [5.01, lat],
        ],
      },
    });
    const withLeg = {
      ...plan(3, [1, 2]),
      legs: [
        {
          index: 0,
          fromCacheId: 1,
          toCacheId: 2,
          ...route(52),
          alternatives: [route(52), route(52.01)],
          selectedAlternativeIndex: 0,
        },
      ],
    } as unknown as PlanResult;
    tours.set(A, tour(A, "Tour A", withLeg));
    localStorage.setItem(
      `gctp:account:anna:plan-edits:${planSignature(withLeg)}`,
      JSON.stringify({ 0: { kind: "alt", altIndex: 1 } }),
    );
    captureMapSnapshot.mockResolvedValue(IMAGE);
    renderApp();
    await tapTour(A);
    await sees("3.0 km");
    await click(/Save changes/);
    await waitFor(() =>
      expect(saveTourPreview.mock.calls).toEqual([[A, IMAGE]]),
    );
    expect(updateTour.mock.calls[0]![1].plan.polyline).toEqual(
      route(52.01).geometry,
    );
  });

  it("is still stored when the user goes to another step meanwhile", async () => {
    withoutImage(A);
    const image = answerLater<Blob | null>();
    captureMapSnapshot.mockReturnValueOnce(image.promise);
    renderApp();
    await tapTour(A);
    await sees("3.0 km");
    await waitFor(() => expect(captureMapSnapshot).toHaveBeenCalled());
    await toClusters();
    expect(shownKm()).toBeNull(); // the save buttons are gone
    await act(async () => image.resolve(IMAGE));
    await waitFor(() =>
      expect(saveTourPreview.mock.calls).toEqual([[A, IMAGE]]),
    );
    expect(captureMapSnapshot).toHaveBeenCalledTimes(1);
  });

  it("isn't made of a route that replaced the saved one on the map meanwhile", async () => {
    withoutImage(A);
    const image = answerLater<Blob | null>();
    captureMapSnapshot.mockReturnValue(image.promise);
    renderApp();
    await tapTour(A);
    await sees("3.0 km");
    await waitFor(() => expect(captureMapSnapshot).toHaveBeenCalled());
    await replanTo(2);
    await act(async () => image.resolve(IMAGE));
    expect(saveTourPreview).not.toHaveBeenCalled();
  });
});

describe("leaving the map and coming back", () => {
  it("keeps the clusters, the pick and the unsaved tour", async () => {
    startAt("clusters");
    renderApp();
    await findClusters();
    await planSecond(4);
    for (const other of ["/tours", "/account"] as const) {
      await visit(other);
      await visit("/");
      expect(shownKm()).toBe("4.0 km");
      expect(button(/Save tour/).disabled).toBe(false);
      expect(screen.queryByText("settings changed")).toBeNull();
    }
    await toClusters();
    expect(cards()).toEqual(["false", "true"]);
    expect(screen.queryByRole("button", { name: "Re-discover" })).toBeNull();
    expect(discoverClusters).toHaveBeenCalledTimes(1);
    expect(planLoop).toHaveBeenCalledTimes(1);
  });

  it("finishes a search that was under way", async () => {
    startAt("clusters");
    renderApp();
    const answer = answerLater<unknown>();
    discoverClusters.mockReturnValueOnce(answer.promise);
    await click("Discover clusters");
    await visit("/tours");
    await visit("/");
    expect(button("Searching…").disabled).toBe(true);
    await visit("/tours");
    await act(async () => answer.resolve(FOUND));
    await visit("/");
    expect(cards()).toEqual(["true", "false"]);
  });

  it("finishes a plan that was under way", async () => {
    startAt("clusters");
    renderApp();
    await findClusters();
    const answer = answerLater<PlanResult>();
    planLoop.mockReturnValueOnce(answer.promise);
    await click(/^Plan cluster #1/);
    await visit("/tours");
    await visit("/");
    expect(button("Planning…").disabled).toBe(true);
    await visit("/tours");
    await act(async () => answer.resolve(plan(4, [1, 2, 3])));
    expect(page).toBe("/tours");
    await visit("/");
    expect(shownKm()).toBe("4.0 km");
  });

  it("shows a normal error when a cache of the cluster is gone", async () => {
    startAt("clusters");
    renderApp();
    await findClusters();
    await visit("/tours");
    await visit("/");
    planLoop.mockRejectedValueOnce(new Error("Caches not found: 4"));
    await click(/^Plan cluster #1/);
    await screen.findByText(/Caches not found: 4/);
    expect(cards()).toHaveLength(2);
    expect(button(/^Plan cluster #1/).disabled).toBe(false);
  });

  it("doesn't make a smaller search circle grow back", async () => {
    // The clusters reach past this circle, so it grows to cover them.
    localStorage.setItem(
      "gctp:account:anna:search",
      JSON.stringify({ center: [4.99, 52], radiusM: 500 }),
    );
    startAt("clusters");
    renderApp();
    await findClusters();
    await planSecond(4);
    await waitFor(() => expect(circle.params.radiusM).toBeGreaterThan(1000));
    await act(async () => circle.onRadiusChange(600));
    expect(circle.params.radiusM).toBe(600);

    await visit("/tours");
    await visit("/");
    await settle();
    expect(circle.params.radiusM).toBe(600);
    expect(shownKm()).toBe("4.0 km");
    // And the clusters are known to be of the larger circle.
    await toClusters();
    expect(button("Re-discover")).toBeTruthy();
  });

  it.each([
    ["outdated clusters outdated", true],
    ["current clusters current", false],
  ])("opening a tour keeps %s", async (_, outdated) => {
    localStorage.setItem(
      "gctp:account:anna:search",
      JSON.stringify({ center: [4.99, 52], radiusM: 500 }),
    );
    startAt("clusters");
    renderApp();
    await findClusters();
    await settle();
    if (outdated) await act(async () => circle.onRadiusChange(600));
    const before = circle.params;
    await tapTour(A);
    await sees("3.0 km");
    await settle();
    expect(circle.params).not.toEqual(before);
    await toClusters();
    expect(
      screen.queryAllByRole("button", { name: "Re-discover" }),
    ).toHaveLength(outdated ? 1 : 0);
  });

  it("shows no message or progress of the account before", async () => {
    startAt("clusters");
    renderApp();
    await findClusters();
    await planSecond(4);
    getTour.mockRejectedValueOnce(new Error("failed"));
    await tapTour(A);
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain(
        "Couldn’t open that tour",
      ),
    );
    vi.stubGlobal("prompt", () => "My loop");
    saveTour.mockReturnValueOnce(answerLater<SavedTourDetail>().promise);
    await click(/Save tour/);
    expect(button("Saving…").disabled).toBe(true);

    act(() => {
      startAccountEpoch();
      setCurrentAccount(null);
      localStorage.setItem("gctp:account:ben:ui:active-step", '"clusters"');
      setCurrentAccount("ben");
    });
    expect(screen.queryByRole("alert")).toBeNull();
    await toClusters();
    await findClusters();
    await planSecond(2);
    expect(button(/Save tour/).disabled).toBe(false);
  });

  it("keeps nothing for the next account, not even a late answer", async () => {
    startAt("clusters");
    renderApp();
    await findClusters();
    await planSecond(4);
    const answer = answerLater<PlanResult>();
    planLoop.mockReturnValueOnce(answer.promise);
    await click("Replan");
    await visit("/account");
    act(() => {
      startAccountEpoch();
      setCurrentAccount(null);
      localStorage.setItem("gctp:account:ben:ui:active-step", '"clusters"');
      setCurrentAccount("ben");
    });
    await visit("/");
    expect(cards()).toHaveLength(0);
    await act(async () => answer.resolve(plan(1, [4, 5])));
    expect(shownKm()).toBeNull();
    expect(cards()).toHaveLength(0);
    expect(button("Discover clusters").disabled).toBe(false);
  });
});
