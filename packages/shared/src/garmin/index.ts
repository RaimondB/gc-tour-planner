// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// Automatic walk import from Garmin Connect (FR-A6, ADR-0052). GCTP hands the
// user's Garmin Personal API key once to a separate Garmin sync service
// (outside this repository), which keeps it, polls Garmin and posts new walks
// back to GCTP. This module is GCTP's side of both contracts and the browser
// ↔ api shapes; see docs/design/activities.md#garmin-sync-service.

import { z } from "zod";
import { ActivitySport } from "../activities/index.js";

const isoDateTime = z.iso.datetime({ offset: true });

/** Lifetimes Garmin offers when creating a Personal API key, in days. */
export const KEY_LIFETIMES = [30, 90, 180, 365] as const;

/** Days before a key expires that GCTP starts reminding the user. */
export const EXPIRY_REMINDER_DAYS = 7;

/** Body of "connect Garmin": the key the user created and its lifetime. */
export const GarminConnectInput = z.object({
  key: z.string().trim().min(16).max(4096),
  lifetimeDays: z.union([
    z.literal(30),
    z.literal(90),
    z.literal(180),
    z.literal(365),
  ]),
});
export type GarminConnectInput = z.infer<typeof GarminConnectInput>;

/**
 * Why the last attempt failed, for the user:
 * - `key_rejected`: Garmin refused the key (deleted, mistyped);
 * - `key_expired`: the key's lifetime has passed;
 * - `garmin_unavailable`: Garmin didn't answer properly; retried later.
 */
export const GarminProblem = z.enum([
  "key_rejected",
  "key_expired",
  "garmin_unavailable",
]);
export type GarminProblem = z.infer<typeof GarminProblem>;

/** The sync service's view of one user's connection. Never includes the key. */
export const SyncStatus = z.object({
  connected: z.boolean(),
  expiresAt: isoDateTime.nullable(),
  /** The key no longer works: expired or refused by Garmin. */
  expired: z.boolean(),
  problem: GarminProblem.nullable(),
  lastSyncAt: isoDateTime.nullable(),
  /** Walks handed to GCTP and stored so far. */
  importedWalks: z.number().int().nonnegative(),
});
export type SyncStatus = z.infer<typeof SyncStatus>;

/** What the Account page shows (GET /garmin/connection). */
export const GarminConnection = SyncStatus.extend({
  /** The feature is set up on this server (a sync service is configured). */
  available: z.boolean(),
});
export type GarminConnection = z.infer<typeof GarminConnection>;

/** The outcome of "Sync now" (POST /garmin/sync). */
export const SyncResult = z.object({
  imported: z.number().int().nonnegative(),
  ignored: z.number().int().nonnegative(),
  problem: GarminProblem.nullable(),
});
export type SyncResult = z.infer<typeof SyncResult>;

/** The users the sync service holds a key for (daily reconciliation). */
export const KeyHolders = z.object({ userIds: z.array(z.guid()) });
export type KeyHolders = z.infer<typeof KeyHolders>;

/** What the sync service keeps about a user, for the data export (FR-P16). */
export const SyncExport = z.object({
  status: SyncStatus,
  seen: z.array(
    z.object({
      garminId: z.string(),
      imported: z.boolean(),
      seenAt: isoDateTime,
    }),
  ),
});
export type SyncExport = z.infer<typeof SyncExport>;

/** Longest walk accepted from the sync service, in recorded fixes. */
export const MAX_PUSHED_FIXES = 50_000;

/**
 * A walk the sync service hands to GCTP (POST /internal/garmin/walks):
 * Garmin's activity id, its name, whether the recording carries heart rate
 * (a worn device — a watch rather than a handheld) and the recorded fixes
 * `[epochMs, lng, lat]`.
 */
export const PushedWalk = z.object({
  userId: z.guid(),
  garminId: z.string().regex(/^\d{1,20}$/),
  name: z.string().max(200).nullable(),
  heartRate: z.boolean().default(false),
  /** Walked or cycled (Garmin's activity type). */
  sport: ActivitySport.default("walking"),
  fixes: z
    .array(z.tuple([z.number(), z.number(), z.number()]))
    .min(2)
    .max(MAX_PUSHED_FIXES),
});
export type PushedWalk = z.infer<typeof PushedWalk>;

/**
 * GCTP's answer: stored, or deliberately not (no cache visited, or a better
 * recording of the same outing is stored). `replaced`: Garmin ids of stored
 * walks this one replaced (worse recordings of the same outing).
 */
export const PushResult = z.object({
  result: z.enum(["imported", "ignored"]),
  replaced: z.array(z.string()).default([]),
});
export type PushResult = z.infer<typeof PushResult>;
