// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from "zod";
import { CacheType } from "../caches/index.js";
import { LngLat } from "../geo/index.js";
import {
  ParkingAccessChip,
  ParkingFeeFilter,
} from "../parking-facilities/index.js";
import { StartPreference } from "./plan-input.js";

/**
 * Pass 2 input: turn a user-chosen cluster (a set of cache ids picked from
 * `/tours/clusters` candidates) into a routed closed loop.
 *
 * The cache-id list is the source of truth for which caches belong in the
 * loop — the planner does not re-run cluster discovery here. Distance budget
 * is still honored as a soft trim: caches are admitted in soft-score order
 * until the running MST lower bound exceeds the budget. If every cache fits,
 * none are dropped.
 */
/**
 * Most caches one loop plans (the planners' Pass-2 cap). Of a larger set the
 * server plans linked caches near its centre and returns the rest as
 * `candidate-cap` or `unreachable` drops (FR-T3.1).
 */
export const MAX_LOOP_CACHES = 50;

/**
 * Why a plan is refused when fewer than two caches can be chosen. The web shows
 * these texts of the server as they are.
 */
export const LAB_TOO_LARGE_MESSAGE = `Can't plan this: a tour holds up to ${MAX_LOOP_CACHES} caches, and an Adventure Lab in it has more.`;
export const LAB_NOT_REACHABLE_MESSAGE =
  "Can't plan this: not all stages of its Adventure Lab can be reached on foot.";
export const TOO_FEW_LINKED_MESSAGE =
  "Can't plan this: too few of these caches can be linked on foot.";

/** Most ids a request may name: only a safety limit, far above any cluster. */
export const MAX_REQUESTED_CACHES = 2_000;

export const PlanLoopInput = z.object({
  cacheIds: z
    .array(z.number().int().positive())
    .min(2)
    .max(MAX_REQUESTED_CACHES),
  distanceBudgetMeters: z.number().int().positive().max(25_000).default(8_000),
  timeBudgetMinutes: z.number().int().positive().max(720).optional(),
  /**
   * Walking pace for the time budget (ADR-0039): travel time = routed metres ÷
   * this speed, the same model the web uses to display walking time. Default 5.
   */
  walkingKmh: z.number().min(1).max(10).default(5),
  /** Per-cache visit time used in time-budget math. Default per FR-T3 = 5. */
  timePerCacheMinutes: z.number().int().nonnegative().max(120).default(5),
  /**
   * Per-stage visit time for Adventure Lab stages, used instead of
   * `timePerCacheMinutes` for `type==='Adventure Lab'` stops. Labs are quick
   * (answer a question on your phone) and several often sit at one spot, so a
   * separate, smaller default (2 min) keeps tour-time estimates realistic.
   */
  alStageVisitMinutes: z.number().int().nonnegative().max(120).default(2),
  /**
   * Per-cache-type visit minutes overriding `timePerCacheMinutes` (ADR-0039),
   * e.g. `{ Multi: 20 }`. Adventure Lab stages always use
   * `alStageVisitMinutes`. See `visitMinutesFor`.
   */
  visitMinutesByType: z
    .partialRecord(CacheType, z.number().int().nonnegative().max(240))
    .default({}),
  /**
   * FR-I16: include an Adventure Lab **completely or not at all**. The server
   * adds the stages still to find that weren't asked for, and leaves out a lab
   * whose stages can't all be linked on foot; the solver drops a whole lab that
   * doesn't fit the budget. False: exactly the stages asked for, each a cache of
   * its own. Default true.
   */
  completeAdventuresOnly: z.boolean().default(true),
  /**
   * Adventure-Lab solver toggle (FR-I16): allow an Adventure's stages to
   * **interleave** with other caches for the shortest route (default true). When
   * false, the solver keeps each adventure as one contiguous block. Only
   * consulted on the solver path.
   */
  adventureInterleave: z.boolean().default(true),
  /**
   * FR-SF7: extra minutes added per cache that needs a tool (climbing
   * gear, scuba, fishing rod, etc. — see `hasToolRequirement` in
   * `packages/shared/src/caches/attributes.ts`). Default 5 min covers
   * the typical "unpack equipment, get to the right spot" overhead.
   * Bumps `result.totals.visitMinutes` only; doesn't affect planning
   * (distance budget, parking selection, leg picking).
   */
  toolBonusMinutes: z.number().int().nonnegative().max(60).default(5),
  startPreference: StartPreference.default("auto"),
  userSuppliedStart: LngLat.optional(),
  /**
   * Pass-1 link cap, re-supplied for Pass 2 so the parking selection can
   * apply the same "is this parking actually walkable?" rule the cluster
   * discovery used (ADR-0011). Defaults to the same 1500 m as PlanInput.
   */
  maxLinkMeters: z.number().int().min(200).max(5000).default(1500),
  /**
   * Post-leg-pick fringe trim threshold (m). After the loop-aware leg
   * picker has had its chance to find a non-fringe alternative route,
   * any cache whose `leg-in + leg-out - skip-distance` (i.e. the extra
   * walking it costs to visit) exceeds this gets dropped and the legs
   * are rebuilt on the smaller set. Separate from `maxLinkMeters` so the
   * user can be aggressive about fringes without disturbing clustering.
   */
  fringeTrimMeters: z.number().int().min(100).max(3000).default(500),
  /**
   * Applies only when `startPreference === "osm-parking"`. See PlanInput
   * for the full rationale on `permit` being opt-in.
   */
  osmParkingAccessFilter: z
    .array(ParkingAccessChip)
    .default(["yes", "customers"]),
  osmParkingFeeFilter: ParkingFeeFilter.default("any"),
});
export type PlanLoopInput = z.infer<typeof PlanLoopInput>;
