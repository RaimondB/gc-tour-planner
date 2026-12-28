// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { useEffect } from "react";

// A fake MapLibre map mirroring the two traits that matter for these
// regressions:
//  1. `getLayer` dereferences `this.style` — so a nulled style throws exactly
//     like the real `Map.getLayer(id) { return this.style.getLayer(id) }`.
//  2. `remove()` AND a WebGL context loss both null `style` while the map
//     object stays alive (MapLibre's `webglcontextlost` handler runs
//     `this.style.destroy(); this.style = null`).
interface MapOptions {
  container: HTMLElement;
  style: string | { sources: object };
  center: [number, number];
  zoom: number;
  attributionControl?: { compact?: boolean; customAttribution?: string };
}
let loadsByItself = true;
class FakeMap {
  style: { getLayer: (id: string) => object | undefined } | null = {
    getLayer: () => undefined,
  };
  private handlers = new Map<string, Set<(...a: unknown[]) => void>>();
  private canvas = document.createElement("canvas");
  center: [number, number];
  zoom: number;
  readonly givenStyle: MapOptions["style"];
  readonly credit: MapOptions["attributionControl"];
  constructor(opts: MapOptions) {
    this.givenStyle = opts.style;
    this.credit = opts.attributionControl;
    this.center = opts.center;
    this.zoom = opts.zoom;
    // The style arrives asynchronously like in the real map.
    if (loadsByItself) queueMicrotask(() => this.fire("style.load"));
  }
  /** A camera move that has ended. */
  moveTo(center: [number, number], zoom: number): void {
    this.center = center;
    this.zoom = zoom;
    this.fire("moveend");
  }
  on(event: string, cb: (...a: unknown[]) => void): this {
    if (!this.handlers.has(event)) this.handlers.set(event, new Set());
    this.handlers.get(event)!.add(cb);
    return this;
  }
  off(event: string, cb: (...a: unknown[]) => void): this {
    this.handlers.get(event)?.delete(cb);
    return this;
  }
  once(event: string, cb: (...a: unknown[]) => void): this {
    const wrap = (...a: unknown[]): void => {
      this.off(event, wrap);
      cb(...a);
    };
    return this.on(event, wrap);
  }
  fire(event: string, data: object = {}): void {
    for (const cb of [...(this.handlers.get(event) ?? [])]) cb(data);
  }
  /** What a layer has drawn. */
  drawn = new Set<string>();
  private sources = new Map<string, { setData: () => void }>();
  addSource(id: string): void {
    this.sources.set(id, { setData: () => undefined });
  }
  getSource(id: string): object | undefined {
    return this.sources.get(id);
  }
  addLayer({ id }: { id: string }): void {
    this.drawn.add(id);
    this.style = {
      getLayer: (l) => (this.drawn.has(l) ? { id: l } : undefined),
    };
  }
  moveLayer(): void {}
  setPaintProperty(): void {}
  setLayoutProperty(): void {}
  hasImage(): boolean {
    return true;
  }
  getStyle(): { layers: [] } {
    return { layers: [] };
  }
  private zoomHandler = { isEnabled: () => false };
  scrollZoom = this.zoomHandler;
  touchZoomRotate = this.zoomHandler;
  doubleClickZoom = this.zoomHandler;
  /** Simulate the OS reclaiming the GPU while backgrounded. */
  loseContext(): void {
    this.style = null;
    this.fire("webglcontextlost");
  }
  restoreContext(): void {
    this.restoreContextStillLoading();
    this.finishStyleLoad();
  }
  getLayer(id: string): object | undefined {
    // Throws "Cannot read properties of null (reading 'getLayer')" when dead.
    return this.style!.getLayer(id);
  }
  getCanvas(): HTMLCanvasElement {
    return this.canvas;
  }
  getCenter(): { lng: number; lat: number } {
    return { lng: this.center[0], lat: this.center[1] };
  }
  getZoom(): number {
    return this.zoom;
  }
  isStyleLoaded(): boolean {
    return this.style !== null;
  }
  loaded(): boolean {
    return this.isStyleLoaded();
  }
  /** Restore where MapLibre has re-set the style but it isn't loaded yet. */
  restoreContextStillLoading(): void {
    this.style = { getLayer: () => undefined };
    this.fire("webglcontextrestored");
  }
  /** The restored style is there; its tiles may still be on their way. */
  finishStyleLoad(): void {
    this.fire("style.load");
  }
  resize(): void {}
  triggerRepaint(): void {}
  queryRenderedFeatures(): unknown[] {
    return [];
  }
  remove(): void {
    this.style = null;
  }
}

let lastMap: FakeMap | null = null;
const setWorkerUrl = vi.hoisted(() => vi.fn());
vi.mock("maplibre-gl", () => ({
  setWorkerUrl,
  addProtocol: vi.fn(),
  Map: function (opts: MapOptions): FakeMap {
    const m = new FakeMap(opts);
    lastMap = m;
    return m; // a constructor returning an object makes `new Map()` yield it
  },
}));
vi.mock("maplibre-gl/dist/maplibre-gl.css", () => ({}));

beforeEach(() => {
  lastMap = null;
  loadsByItself = true;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

// Imported AFTER the mock is registered.
const { MapView } = await import("./MapView.js");
const { useMap, isMapStyleLive, MapContext } = await import("./MapContext.js");
const { RadiusLayer } = await import("./RadiusLayer.js");
const { DEFAULT_SEARCH } = await import("../../lib/search-params.js");

/** A layer whose cleanup drops its layer the way the real layers do. */
function LayerWithGetLayerCleanup(): null {
  const { map } = useMap();
  useEffect(() => {
    return () => {
      if (map.getLayer("some-layer")) map.removeLayer?.("some-layer");
    };
  }, [map]);
  return null;
}

/**
 * A realistic layer: every real layer's style-effect opens with `if (!ready)
 * return` and only then touches the map. `tick` stands in for a focus-driven
 * dependency change (e.g. a React Query refetch) that re-runs the effect.
 */
function RealisticLayer({ tick }: { tick: number }): null {
  const { map, ready } = useMap();
  useEffect(() => {
    if (!ready) return;
    map.getLayer("gctp-some-layer");
  }, [map, ready, tick]);
  return null;
}

describe("maplibre worker", () => {
  // maplibre-gl 6 can't find its worker inside a bundle on its own; without an
  // explicit setWorkerUrl the production build renders a blank map.
  it("points maplibre at the bundled worker before any map is created", () => {
    expect(setWorkerUrl).toHaveBeenCalledTimes(1);
    expect(setWorkerUrl.mock.calls[0]?.[0]).toEqual(expect.any(String));
  });
});

describe("MapView teardown", () => {
  it("does not crash when a child layer's cleanup touches the map on unmount", async () => {
    let view!: ReturnType<typeof render>;
    await act(async () => {
      view = render(
        <MapView>
          <LayerWithGetLayerCleanup />
        </MapView>,
      );
      await Promise.resolve();
    });
    expect(() => {
      act(() => view.unmount());
    }).not.toThrow();
  });
});

// The zoom to a tour that was just opened often ends before the map has loaded.
describe("a map that is still loading", () => {
  const START = { center: [5, 52] as [number, number], zoom: 11 };
  const TOUR = { center: [5.2, 52.1] as [number, number], zoom: 15 };
  const viewOf = (m: FakeMap | null) => ({ center: m!.center, zoom: m!.zoom });
  let stored: typeof START;
  const onPick = vi.fn();
  const show = () =>
    render(
      <MapView
        initialCenter={stored.center}
        initialZoom={stored.zoom}
        onViewportChange={(v) => (stored = v)}
        onPickCenter={onPick}
      />,
    );
  beforeEach(() => {
    loadsByItself = false;
    stored = START;
  });

  it("comes back at the view it had when the user left", () => {
    const view = show();
    act(() => lastMap!.moveTo(TOUR.center, TOUR.zoom));
    act(() => lastMap!.fire("style.load"));
    view.unmount();
    show();
    expect(viewOf(lastMap)).toEqual(TOUR);
  });

  it("keeps the stored view when it is only measured again", () => {
    show();
    // MapLibre ends a resize with a `moveend` too.
    act(() => lastMap!.fire("moveend"));
    expect(stored).toEqual(START);
  });

  it("is rebuilt at its last view when the context is lost", async () => {
    show();
    const first = lastMap!;
    act(() => first.moveTo(TOUR.center, TOUR.zoom));
    act(() => first.loseContext());
    await act(async () => void window.dispatchEvent(new Event("focus")));
    expect(lastMap).not.toBe(first);
    expect(viewOf(lastMap)).toEqual(TOUR);
    act(() => lastMap!.fire("moveend"));
    expect(stored).toEqual(TOUR);
  });

  // The tiles never arrive here: MapLibre fires no `load` and no `idle`.
  it("draws no search circle and keeps the search centre until its style is there", () => {
    const onCenterChange = vi.fn();
    render(
      <MapView initialCenter={START.center} initialZoom={START.zoom}>
        <RadiusLayer
          params={DEFAULT_SEARCH}
          interactive
          onCenterChange={onCenterChange}
        />
      </MapView>,
    );
    const byUser = { originalEvent: {} };
    lastMap!.center = TOUR.center;
    act(() => lastMap!.fire("moveend", byUser));
    expect([...lastMap!.drawn]).toEqual([]);
    expect(onCenterChange).not.toHaveBeenCalled();

    act(() => lastMap!.fire("style.load"));
    expect(lastMap!.drawn.size).toBeGreaterThan(0);
    act(() => lastMap!.fire("moveend"));
    expect(onCenterChange).not.toHaveBeenCalled(); // not moved by the user
    act(() => lastMap!.fire("moveend", byUser));
    expect(onCenterChange).toHaveBeenCalledExactlyOnceWith(TOUR.center);
  });

  // MapLibre only becomes idle while drawing, and a tile that fails asks for no
  // drawing.
  it("hints that we may be offline when its last tile fails", () => {
    const onBasemapError = vi.fn();
    render(<MapView onBasemapError={onBasemapError} />);
    const map = lastMap!;
    act(() => map.fire("style.load"));
    map.triggerRepaint = () => map.fire("idle");
    act(() => map.fire("error", { error: { message: "a tile" } }));
    expect(onBasemapError).toHaveBeenCalledOnce();
  });

  it("reacts to a tap once its style is there, also after a restored context", () => {
    show();
    const tap = { lngLat: { lng: 5.1, lat: 52 } };
    act(() => lastMap!.fire("click", tap));
    expect(onPick).not.toHaveBeenCalled();
    act(() => lastMap!.fire("style.load"));
    act(() => lastMap!.loseContext());
    act(() => lastMap!.restoreContext());
    act(() => lastMap!.fire("click", tap));
    expect(onPick).toHaveBeenCalledExactlyOnceWith([5.1, 52]);
  });
});

// MapLibre never finishes loading when a style by URL doesn't arrive, and then
// no route, stop or position is drawn either (FR-W3).
describe("the deployment's own map style", () => {
  const STYLE = "https://tiles.example.org/style.json";
  const VIEW = { center: [5.2, 52.1] as [number, number], zoom: 15 };
  const fetchStyle = vi.fn();
  const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  const isPlain = () =>
    typeof lastMap!.givenStyle === "object" &&
    Object.keys(lastMap!.givenStyle.sources).length === 0;
  beforeEach(() => {
    loadsByItself = false;
    vi.useFakeTimers();
    vi.stubEnv("VITE_MAP_STYLE_URL", STYLE);
    vi.stubGlobal("fetch", fetchStyle);
    fetchStyle.mockReset().mockRejectedValue(new TypeError("Failed to fetch"));
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it("can't be loaded: a plain map in the same place, and its own once online", async () => {
    const view = render(<MapView online={false} />);
    expect(lastMap!.givenStyle).toBe(STYLE);
    act(() => lastMap!.moveTo(VIEW.center, VIEW.zoom));
    act(() => lastMap!.fire("error", { error: { message: "offline" } }));
    expect(isPlain()).toBe(true);
    expect(lastMap!.center).toEqual(VIEW.center);
    await pass(120_000);
    expect(fetchStyle).not.toHaveBeenCalled();

    // Online, but the style isn't there yet: the plain map stays as it is.
    const plain = lastMap;
    view.rerender(<MapView online />);
    await pass(10);
    expect(fetchStyle).toHaveBeenCalledTimes(1);
    expect(lastMap).toBe(plain);
    fetchStyle.mockResolvedValue({ ok: true });
    await pass(60_000);
    expect(lastMap!.givenStyle).toBe(STYLE);
    expect(lastMap!.center).toEqual(VIEW.center);
    act(() => lastMap!.fire("style.load"));
    await pass(120_000);
    expect(fetchStyle).toHaveBeenCalledTimes(2);
  });

  it("credits OpenStreetMap on the plain map too, never folded away", () => {
    render(<MapView online={false} />);
    // This style brings its own credit.
    expect(lastMap!.credit).toEqual({ compact: false });
    act(() => lastMap!.fire("error", { error: { message: "offline" } }));
    expect(isPlain()).toBe(true);
    expect(lastMap!.credit?.compact).toBe(false);
    const credit = document.createElement("p");
    credit.innerHTML = lastMap!.credit?.customAttribution ?? "";
    expect(credit.textContent).toBe("© OpenStreetMap contributors");
  });

  it("doesn't answer at all: a plain map after 10 seconds", async () => {
    render(<MapView online={false} />);
    await pass(9_900);
    expect(isPlain()).toBe(false);
    await pass(200);
    expect(isPlain()).toBe(true);
  });

  it("has arrived: a part of the map that fails changes nothing", async () => {
    render(<MapView />);
    const map = lastMap!;
    act(() => map.fire("style.load"));
    act(() => map.fire("error", { error: { message: "a tile" } }));
    await pass(20_000);
    expect(lastMap).toBe(map);
  });
});

describe("WebGL context loss", () => {
  it("treats a null-style map as not-ready so layer effects skip it", () => {
    const dead = { style: null } as unknown as Parameters<
      typeof isMapStyleLive
    >[0];
    expect(isMapStyleLive(dead)).toBe(false);

    let seenReady: boolean | null = null;
    function Probe(): null {
      seenReady = useMap().ready;
      return null;
    }
    // Context says ready:true, but the map's style is gone (context lost).
    render(
      <MapContext.Provider value={{ map: dead, ready: true }}>
        <Probe />
      </MapContext.Provider>,
    );
    expect(seenReady).toBe(false);
  });

  it("does not call getLayer on a re-render after the WebGL context is lost", async () => {
    let view!: ReturnType<typeof render>;
    await act(async () => {
      view = render(
        <MapView>
          <RealisticLayer tick={0} />
        </MapView>,
      );
      await Promise.resolve();
    });

    const map = lastMap!;
    const getLayer = vi.spyOn(map, "getLayer");

    // GPU reclaimed while backgrounded → style nulled + event fired.
    act(() => map.loseContext());
    // App regains focus → a refetch re-runs the layer effect (tick change).
    expect(() => {
      act(() => {
        view.rerender(
          <MapView>
            <RealisticLayer tick={1} />
          </MapView>,
        );
      });
    }).not.toThrow();
    // The effect must have bailed (ready gated false) rather than touching the
    // dead style.
    expect(getLayer).not.toHaveBeenCalled();
  });

  it("recreates the map on refocus when the context was lost and never restored", async () => {
    await act(async () => {
      render(<MapView />);
      await Promise.resolve();
    });
    const first = lastMap!;

    // GPU reclaimed while backgrounded; `webglcontextrestored` never fires, so
    // the style stays null (blank canvas).
    act(() => first.loseContext());
    expect(isMapStyleLive(first as never)).toBe(false);

    // App regains focus → MapView detects the dead style and rebuilds the map.
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await Promise.resolve();
    });

    expect(lastMap).not.toBe(first); // a fresh map instance was built
    expect(isMapStyleLive(lastMap as never)).toBe(true); // and it's live
  });

  it("rebuilds on refocus when the WebGL context died WITHOUT a webglcontextlost event (silent loss)", async () => {
    await act(async () => {
      render(<MapView />);
      await Promise.resolve();
    });
    const first = lastMap!;

    // Some Android PWAs discard the GPU context on background WITHOUT firing
    // `webglcontextlost` — so the style stays "live" (non-null) yet the canvas
    // is dead. The event-driven recreate path can't see this; MapView must probe
    // the live GL context directly. Simulate it: no loseContext() event, but the
    // canvas reports its context lost.
    expect(isMapStyleLive(first as never)).toBe(true);
    vi.spyOn(first.getCanvas(), "getContext").mockReturnValue({
      isContextLost: () => true,
    } as never);

    // App regains focus → MapView probes the context, sees it's dead, rebuilds.
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await Promise.resolve();
    });

    expect(lastMap).not.toBe(first); // a fresh map instance was built
    expect(isMapStyleLive(lastMap as never)).toBe(true);
  });

  it("waits for the restored style to load before re-enabling layers (no addSource on an unloaded style)", async () => {
    let ready: boolean | null = null;
    function Probe(): null {
      ready = useMap().ready;
      return null;
    }
    await act(async () => {
      render(
        <MapView>
          <Probe />
        </MapView>,
      );
      await Promise.resolve();
    });
    const map = lastMap!;
    expect(ready).toBe(true); // initial load

    act(() => map.loseContext());
    expect(ready).toBe(false);

    // Context restored, but MapLibre's re-applied style isn't loaded yet —
    // `ready` must stay false so layer effects don't call addSource (which would
    // throw "Style is not done loading").
    act(() => map.restoreContextStillLoading());
    expect(ready).toBe(false);

    // The style is there → now safe to re-enable layers, without its tiles.
    act(() => map.finishStyleLoad());
    expect(ready).toBe(true);
  });

  it("does NOT recreate the map when the context restores normally", async () => {
    await act(async () => {
      render(<MapView />);
      await Promise.resolve();
    });
    const first = lastMap!;

    act(() => first.loseContext());
    act(() => first.restoreContext()); // browser restores the same context

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await Promise.resolve();
    });

    expect(lastMap).toBe(first); // same map — a repaint, not a rebuild
  });
});
