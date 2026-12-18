// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Agent } from "undici";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Geo, Routing } from "@gctp/shared";
import {
  cellWithOffPath,
  legWithOffPath,
  type OffPathRange,
} from "./off-path.js";

export interface OsrmLeg {
  meters: number;
  seconds: number;
  /** Runs from the requested endpoints, including any off-path stretch. */
  geometry: Geo.GeoJsonLineString;
  /** Vertex ranges of `geometry` that follow no mapped way (ADR-0051). */
  offPath?: OffPathRange[];
}

export interface OsrmMatrixEntry {
  meters: number;
  seconds: number;
}

export interface OsrmClient {
  /** Foot-route between two coordinate pairs. Returns null on disconnected pair. */
  route(
    from: [number, number],
    to: [number, number],
    profile: Routing.RoutingProfile,
  ): Promise<OsrmLeg | null>;
  /**
   * Like `route`, but asks OSRM for up to `count` alternative geometries (the
   * primary plus alternatives). Always returns at least the primary when OSRM
   * succeeds; the empty array on disconnect. OSRM may return fewer than
   * `count` — alternatives only exist when the road network actually offers
   * distinct paths. Used by the loop-aware leg picker in Pass 2 to choose
   * non-overlapping polylines and stop the tour from retracing its steps.
   */
  routeAlternatives(
    from: [number, number],
    to: [number, number],
    profile: Routing.RoutingProfile,
    count: number,
  ): Promise<OsrmLeg[]>;
  /**
   * Route through a list of coordinates in order, returning the combined
   * geometry as one polyline. Used by the via-waypoint nudge to force OSRM
   * onto a parallel street when its built-in alternative finder doesn't
   * produce a usable variant. OSRM snaps each intermediate point to the
   * nearest walkable node — so a via offset 80 m perpendicular to the
   * straight line A→B effectively says "please route via the street on
   * that side if one exists; otherwise snap back."
   */
  routeMulti(
    coords: readonly [number, number][],
    profile: Routing.RoutingProfile,
  ): Promise<OsrmLeg | null>;
  /**
   * OD matrix in one call. Returns an N×N grid of { meters, seconds } or null
   * per cell (disconnected). Diagonals are { meters: 0, seconds: 0 }. With
   * `sources` / `destinations` (indices into `coords`), only those rows /
   * columns are computed and returned, in that order.
   */
  table(
    coords: readonly [number, number][],
    profile: Routing.RoutingProfile,
    opts?: TableOptions,
  ): Promise<(OsrmMatrixEntry | null)[][]>;
  /**
   * Snap a coordinate to the nearest routable node in the OSRM graph for the
   * given profile. Returns the snapped point or `null` if no road is found
   * within OSRM's default search radius. Used by the planner to keep parking
   * out of the middle of rivers — a raw cluster centroid in a river snaps to
   * the closest footpath/bridge on shore.
   */
  nearest(
    point: [number, number],
    profile: Routing.RoutingProfile,
  ): Promise<[number, number] | null>;
}

export interface TableOptions {
  sources?: readonly number[];
  destinations?: readonly number[];
}

export const OSRM_CLIENT = Symbol.for("@gctp/api/routing/OSRM_CLIENT");

/** Where OSRM joined a coordinate to the network; `distance` is how far off. */
interface OsrmWaypoint {
  distance?: number;
}

interface OsrmRouteResponse {
  code: string;
  routes?: Array<{
    distance: number;
    duration: number;
    geometry: Geo.GeoJsonLineString | { type: string; coordinates: unknown };
  }>;
  waypoints?: OsrmWaypoint[];
}

interface OsrmTableResponse {
  code: string;
  durations?: (number | null)[][];
  distances?: (number | null)[][];
  sources?: OsrmWaypoint[];
  destinations?: OsrmWaypoint[];
}

const snapOf = (w: OsrmWaypoint | undefined): number =>
  w && Number.isFinite(w.distance) ? w.distance! : 0;

/** The routed leg extended to the requested endpoints (ADR-0051). */
function toLeg(
  json: OsrmRouteResponse,
  r: NonNullable<OsrmRouteResponse["routes"]>[number],
  from: [number, number],
  to: [number, number],
  allowDirect = true,
): OsrmLeg {
  const wps = json.waypoints ?? [];
  return legWithOffPath(
    {
      meters: r.distance,
      seconds: r.duration,
      geometry: r.geometry as Geo.GeoJsonLineString,
    },
    from,
    to,
    snapOf(wps[0]),
    snapOf(wps[wps.length - 1]),
    allowDirect,
  );
}

/**
 * Thin OSRM HTTP client. Talks to `OSRM_URL` (compose default
 * http://osrm:5000). All routes use the contracted-graph algorithm; the
 * container's bootstrap.sh runs `osrm-contract`.
 *
 * NOTE: OSRM may return `code != "Ok"` for disconnected pairs (NoRoute) —
 * we surface that as `null` rather than throwing, since the matrix needs to
 * keep going even if one pair fails.
 */
@Injectable()
export class HttpOsrmClient implements OsrmClient {
  private readonly logger = new Logger(HttpOsrmClient.name);
  private readonly base: string;
  /**
   * Global concurrency cap on outbound OSRM requests. Configurable via
   * `OSRM_MAX_CONCURRENCY` env (default 8). Keeps the single-process
   * osrm-routed server from being overwhelmed when multiple users plan
   * tours at the same time; surplus requests queue. See `withSemaphore`.
   */
  private readonly maxConcurrency: number;
  /**
   * osrm-routed closes a connection after 512 requests while its last
   * response still says keep-alive, so the next request sent on that socket
   * is reset ("other side closed"). Recycling each connection a little before
   * that avoids it. `OSRM_REQUESTS_PER_CONNECTION`, default 500.
   */
  private readonly dispatcher: Agent;
  private inFlight = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(@Inject(ConfigService) config: ConfigService) {
    this.base = (config.get<string>("OSRM_URL") ?? "http://osrm:5000").replace(
      /\/+$/,
      "",
    );
    const raw = config.get<string>("OSRM_MAX_CONCURRENCY");
    const parsed = raw === undefined ? 8 : Number.parseInt(raw, 10);
    this.maxConcurrency = Number.isFinite(parsed) && parsed > 0 ? parsed : 8;
    const perConn = Number.parseInt(
      config.get<string>("OSRM_REQUESTS_PER_CONNECTION") ?? "",
      10,
    );
    const requestsPerConnection =
      Number.isFinite(perConn) && perConn >= 2 ? perConn : 500;
    // undici resets a connection once it has served MORE than
    // maxRequestsPerClient requests, so N - 1 gives at most N per connection.
    this.dispatcher = new Agent({
      maxRequestsPerClient: requestsPerConnection - 1,
    });
    this.logger.log(
      `OSRM client → ${this.base} (max concurrency ${this.maxConcurrency})`,
    );
  }

  /**
   * Acquire a slot in the global semaphore, run `fn`, release. The queue
   * is FIFO. Failures still release the slot. The bound applies across
   * all instance callers — that's the whole point. The Nest container
   * defaults this provider to a singleton, so all controllers share one
   * counter.
   */
  private async withSemaphore<T>(fn: () => Promise<T>): Promise<T> {
    if (this.inFlight >= this.maxConcurrency) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    this.inFlight += 1;
    try {
      return await fn();
    } finally {
      this.inFlight -= 1;
      const next = this.waiters.shift();
      if (next) next();
    }
  }

  route(
    from: [number, number],
    to: [number, number],
    profile: Routing.RoutingProfile,
  ): Promise<OsrmLeg | null> {
    return this.withSemaphore(async () => {
      const url =
        `${this.base}/route/v1/${profile}/${fmt(from)};${fmt(to)}` +
        `?overview=full&geometries=geojson&steps=false&annotations=false`;
      const res = await this.fetchWithTimeout(url);
      if (!res.ok) {
        const body = await res.text();
        throw new Error(`OSRM /route ${res.status}: ${body.slice(0, 200)}`);
      }
      const json = (await res.json()) as OsrmRouteResponse;
      if (json.code !== "Ok" || !json.routes || json.routes.length === 0)
        return null;
      const r = json.routes[0]!;
      if (r.geometry.type !== "LineString") return null;
      return toLeg(json, r, from, to);
    });
  }

  routeAlternatives(
    from: [number, number],
    to: [number, number],
    profile: Routing.RoutingProfile,
    count: number,
  ): Promise<OsrmLeg[]> {
    if (count < 1) return Promise.resolve([]);
    return this.withSemaphore(async () => {
      // OSRM's `alternatives` parameter accepts an integer = additional routes
      // beyond the primary (alternatives=2 → up to 3 total routes). Capped at
      // 5 — anything higher rarely produces useful variants for foot routing
      // on dense urban networks.
      const altParam = Math.min(Math.max(0, count - 1), 5);
      const url =
        `${this.base}/route/v1/${profile}/${fmt(from)};${fmt(to)}` +
        `?overview=full&geometries=geojson&steps=false&annotations=false` +
        `&alternatives=${altParam}`;
      const res = await this.fetchWithTimeout(url);
      if (!res.ok) {
        const body = await res.text();
        throw new Error(`OSRM /route ${res.status}: ${body.slice(0, 200)}`);
      }
      const json = (await res.json()) as OsrmRouteResponse;
      if (json.code !== "Ok" || !json.routes || json.routes.length === 0) {
        return [];
      }
      const legs: OsrmLeg[] = [];
      for (const r of json.routes) {
        if (r.geometry.type !== "LineString") continue;
        const leg = toLeg(json, r, from, to);
        legs.push(leg);
        // Straight across (closer to each other than to any path): the
        // network alternatives don't apply.
        if (leg.offPath?.length === 1 && leg.geometry.coordinates.length === 2)
          break;
      }
      return legs;
    });
  }

  routeMulti(
    coords: readonly [number, number][],
    profile: Routing.RoutingProfile,
  ): Promise<OsrmLeg | null> {
    if (coords.length < 2) return Promise.resolve(null);
    return this.withSemaphore(async () => {
      const url =
        `${this.base}/route/v1/${profile}/${coords.map(fmt).join(";")}` +
        `?overview=full&geometries=geojson&steps=false&annotations=false`;
      const res = await this.fetchWithTimeout(url);
      if (!res.ok) {
        const body = await res.text();
        throw new Error(`OSRM /route ${res.status}: ${body.slice(0, 200)}`);
      }
      const json = (await res.json()) as OsrmRouteResponse;
      if (json.code !== "Ok" || !json.routes || json.routes.length === 0)
        return null;
      const r = json.routes[0]!;
      if (r.geometry.type !== "LineString") return null;
      // Middle coordinates shape the route (via nudges) — only the ends
      // get off-path stretches.
      return toLeg(json, r, coords[0]!, coords[coords.length - 1]!, false);
    });
  }

  table(
    coords: readonly [number, number][],
    profile: Routing.RoutingProfile,
    opts: TableOptions = {},
  ): Promise<(OsrmMatrixEntry | null)[][]> {
    if (coords.length === 0) return Promise.resolve([]);
    const rows = opts.sources ?? coords.map((_, i) => i);
    const cols = opts.destinations ?? coords.map((_, i) => i);
    if (coords.length === 1)
      return Promise.resolve(
        rows.map(() => cols.map(() => ({ meters: 0, seconds: 0 }))),
      );
    return this.withSemaphore(async () => {
      const subset =
        (opts.sources ? `&sources=${opts.sources.join(";")}` : "") +
        (opts.destinations
          ? `&destinations=${opts.destinations.join(";")}`
          : "");
      const url =
        `${this.base}/table/v1/${profile}/${coords.map(fmt).join(";")}` +
        `?annotations=distance,duration${subset}`;
      const res = await this.fetchWithTimeout(url);
      if (!res.ok) {
        const body = await res.text();
        throw new Error(`OSRM /table ${res.status}: ${body.slice(0, 200)}`);
      }
      const json = (await res.json()) as OsrmTableResponse;
      if (json.code !== "Ok" || !json.durations || !json.distances) {
        throw new Error(`OSRM /table returned code=${json.code}`);
      }
      const out: (OsrmMatrixEntry | null)[][] = [];
      for (let i = 0; i < rows.length; i += 1) {
        const row: (OsrmMatrixEntry | null)[] = [];
        for (let j = 0; j < cols.length; j += 1) {
          const d = json.distances[i]?.[j];
          const t = json.durations[i]?.[j];
          if (d === null || d === undefined || t === null || t === undefined) {
            row.push(null);
          } else {
            row.push(
              cellWithOffPath(
                { meters: d, seconds: t },
                coords[rows[i]!]!,
                coords[cols[j]!]!,
                snapOf(json.sources?.[i]),
                snapOf(json.destinations?.[j]),
              ),
            );
          }
        }
        out.push(row);
      }
      return out;
    });
  }

  nearest(
    point: [number, number],
    profile: Routing.RoutingProfile,
  ): Promise<[number, number] | null> {
    return this.withSemaphore(async () => {
      const url = `${this.base}/nearest/v1/${profile}/${fmt(point)}?number=1`;
      const res = await this.fetchWithTimeout(url);
      if (!res.ok) {
        const body = await res.text();
        throw new Error(`OSRM /nearest ${res.status}: ${body.slice(0, 200)}`);
      }
      const json = (await res.json()) as {
        code: string;
        waypoints?: Array<{ location?: [number, number] }>;
      };
      if (json.code !== "Ok" || !json.waypoints || json.waypoints.length === 0)
        return null;
      const loc = json.waypoints[0]?.location;
      if (!loc) return null;
      return [loc[0], loc[1]];
    });
  }

  private async fetchWithTimeout(url: string): Promise<Response> {
    try {
      return await this.fetchOnce(url);
    } catch (err) {
      // A connection closed with no response ("other side closed") — e.g.
      // one that reached osrm-routed's per-connection limit despite the
      // recycling above. Every OSRM call is a read, so one retry on a fresh
      // connection is safe; a timeout is not retried.
      if (!isConnectionDropped(err)) throw err;
      this.logger.warn(`OSRM closed the connection; retrying once`);
      return await this.fetchOnce(url);
    }
  }

  private async fetchOnce(url: string): Promise<Response> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30_000);
    try {
      return await fetch(url, {
        signal: ctrl.signal,
        // Node's fetch takes an undici dispatcher; the DOM RequestInit type
        // doesn't know the field.
        ...({ dispatcher: this.dispatcher } as object),
        headers: {
          "User-Agent":
            "gc-tour-planner/0.0 (+https://github.com/RaimondB/gc-tour-planner)",
        },
      });
    } catch (err) {
      // `fetch failed` from undici is opaque — surface the actual cause and
      // a hint about the OSRM_URL env so the dev knows what to fix. The most
      // common gotcha: `OSRM_URL` defaults to `http://osrm:5000` (the compose
      // hostname); running the API outside compose needs `http://localhost:5000`.
      const cause = (err as { cause?: Error }).cause;
      const detail = cause?.message ?? (err as Error).message;
      throw new Error(
        `OSRM request to ${this.base} failed: ${detail}. ` +
          `Check that the OSRM container is up (docker compose ps osrm) and that ` +
          `OSRM_URL points to it — host-side dev typically wants ` +
          `OSRM_URL=http://localhost:5000.`,
        { cause: err as Error },
      );
    } finally {
      clearTimeout(timer);
    }
  }
}

function fmt(p: [number, number]): string {
  return `${p[0]},${p[1]}`;
}

/** The connection closed or reset before a response (undici `UND_ERR_SOCKET`). */
function isConnectionDropped(err: unknown): boolean {
  let e: unknown = err;
  for (let depth = 0; e && depth < 4; depth += 1) {
    const code = (e as { code?: string }).code;
    if (code === "UND_ERR_SOCKET" || code === "ECONNRESET") return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}
