// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Injectable } from "@nestjs/common";
import { Tours } from "@gctp/shared";
import type { z } from "zod";
import { UNITS, getHexagonAreaAvg } from "h3-js";
import { CachesRepository } from "../caches/caches.repository.js";
import { buildDensityGrid, densityFetchBbox } from "./density-grid.js";
import { SavedToursRepository } from "../saved-tours/saved-tours.repository.js";
import { collapseAdventures } from "./strategies/greedy/collapse-adventures.js";

/** Refuse a view that would hold more hexagons than this at the asked resolution. */
const MAX_GRID_CELLS = 20_000;
const M_PER_DEG = 111_320;

type Input = z.output<typeof Tours.DensityGridInput>;

/**
 * Cache-density overlay (ADR-0050, FR-M17). The pool is cluster discovery's:
 * the map's filters, never found caches, minus saved-tour caches when the
 * user excludes those, Adventure Labs collapsed to one stop each (or left out
 * when they don't join clusters). Landuse filters aren't applied — landuse is
 * only loaded around the search area, so they'd blank the rest of the map.
 */
@Injectable()
export class DensityGridService {
  constructor(
    private readonly caches: CachesRepository,
    private readonly savedTours: SavedToursRepository,
  ) {}

  async grid(ownerId: string, q: Input): Promise<Tours.DensityGrid> {
    const midLat = ((q.south + q.north) / 2) * (Math.PI / 180);
    const viewKm2 =
      ((q.north - q.south) *
        M_PER_DEG *
        (q.east - q.west) *
        M_PER_DEG *
        Math.cos(midLat)) /
      1e6;
    if (viewKm2 / getHexagonAreaAvg(q.res, UNITS.km2) > MAX_GRID_CELLS) {
      throw new RangeError("view too large for this resolution");
    }

    const fetch = densityFetchBbox(q, q.res);
    const center: [number, number] = [
      (fetch.west + fetch.east) / 2,
      (fetch.south + fetch.north) / 2,
    ];
    const halfW =
      ((fetch.east - fetch.west) / 2) *
      M_PER_DEG *
      Math.cos((center[1] * Math.PI) / 180);
    const halfH = ((fetch.north - fetch.south) / 2) * M_PER_DEG;
    const radiusM = Math.ceil(Math.hypot(halfW, halfH));

    const excludeCacheIds = q.excludeSavedTourCaches
      ? await this.savedTours.savedCacheIds(ownerId)
      : undefined;
    const hf = q.hardFilters;
    const found = await this.caches.find({
      ownerId,
      center,
      radiusM,
      types: hf.types,
      attributeGroups: hf.attributes,
      solvedMysteriesOnly: hf.solvedMysteriesOnly,
      multiSubtype: hf.multiSubtype,
      hideToolCaches: hf.hideToolCaches,
      difficulty: hf.difficulty,
      terrain: hf.terrain,
      excludeFound: true,
      excludeCacheIds,
    });
    const pool = q.includeAdventuresInClustering
      ? found
      : found.filter((c) => c.type !== "Adventure Lab");
    const points = collapseAdventures(pool)
      .collapsed.map((c) => ({
        lng: c.location.coordinates[0]!,
        lat: c.location.coordinates[1]!,
      }))
      .filter(
        (p) =>
          p.lng >= fetch.west &&
          p.lng <= fetch.east &&
          p.lat >= fetch.south &&
          p.lat <= fetch.north,
      );
    return buildDensityGrid(points, q, q.res);
  }
}
