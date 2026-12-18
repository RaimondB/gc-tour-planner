// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// Wire shapes for the public coverage map and region requests (FR-R1–R4,
// ADR-0054): the covered regions' outlines, the aggregated demand, and a
// request to support a region (a circle + the email to tell once).

import { z } from "zod";
import { GeoJsonMultiPolygon } from "../geo/index.js";

/** A request is a circle 10–100 km across: specific, not half a continent. */
export const MIN_RADIUS_KM = 5;
export const MAX_RADIUS_KM = 50;
/** Live requests one email may hold; a fourth is refused. */
export const MAX_REQUESTS_PER_EMAIL = 3;
/** A request is deleted this long after it was made, if not before. */
export const RETENTION_MONTHS = 24;
/** H3 resolution of the public demand (cells of ~1 800 km²). */
export const DEMAND_H3_RES = 4;

export const RegionRequestInput = z.object({
  email: z.email().max(254),
  /** The unticked "email me once when this region is supported" box. */
  consent: z.literal(true),
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  radiusKm: z.number().min(MIN_RADIUS_KM).max(MAX_RADIUS_KM),
  /** Cloudflare Turnstile token; required when the deployment configures it. */
  turnstileToken: z.string().max(4096).optional(),
});
export type RegionRequestInput = z.infer<typeof RegionRequestInput>;

export const RegionRequestCreated = z.object({
  /** Shown once: withdraws the request via `/region-requests/withdraw/:token`. */
  withdrawToken: z.string(),
});
export type RegionRequestCreated = z.infer<typeof RegionRequestCreated>;

export const CoverageRegion = z.object({
  /** Extract path as configured, e.g. `europe/netherlands`. */
  region: z.string(),
  /** Display name, e.g. `Netherlands`. */
  name: z.string(),
  geometry: GeoJsonMultiPolygon,
});
export type CoverageRegion = z.infer<typeof CoverageRegion>;

/** One demand cell: how many people ask for it, never who. */
export const DemandCell = z.object({
  h3: z.string(),
  /** Distinct emails whose circle covers the cell. */
  count: z.number().int().positive(),
  /** The cell's outline, `[lon, lat]`, closed. */
  boundary: z.array(z.tuple([z.number(), z.number()])),
});
export type DemandCell = z.infer<typeof DemandCell>;

export const Coverage = z.object({
  regions: z.array(CoverageRegion),
  /** Demand outside the covered regions, at DEMAND_H3_RES. */
  demand: z.array(DemandCell),
});
export type Coverage = z.infer<typeof Coverage>;

/** `europe/germany/nordrhein-westfalen` → `Nordrhein Westfalen`. */
export function regionName(region: string): string {
  const leaf = region.split("/").filter(Boolean).pop() ?? region;
  return leaf
    .split(/[-_]+/)
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join(" ");
}

// ---- operator view (admin) ---------------------------------------------------

export const AdminRegionRequests = z.object({
  total: z.number().int().nonnegative(),
  emails: z.number().int().nonnegative(),
  /** The busiest demand cells, most first. */
  top: z.array(
    z.object({
      h3: z.string(),
      count: z.number().int().positive(),
      lat: z.number(),
      lon: z.number(),
    }),
  ),
  /** Requests now (≥ 90%) covered by a region added since: ready for the one email. */
  ready: z.number().int().nonnegative(),
});
export type AdminRegionRequests = z.infer<typeof AdminRegionRequests>;

/** The requests the operator emailed: deleted afterwards (FR-R4). */
export const MarkNotifiedInput = z.object({
  ids: z.array(z.guid()).min(1).max(1000),
});
export type MarkNotifiedInput = z.infer<typeof MarkNotifiedInput>;
