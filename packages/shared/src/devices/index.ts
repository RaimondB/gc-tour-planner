// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// Wire shapes for the Garmin companion app (FR-D1/FR-D2, ADR-0043): the
// device-code pairing flow, the signed-in user's device list, and the compact
// device API under /device/v1.

import { z } from "zod";

/**
 * RFC 8628 §6.1 user-code alphabet: consonants only (no vowels → no words, no
 * 0/O or 1/I confusion). 8 characters → 20^8 ≈ 2.6·10^10 codes.
 */
export const USER_CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ";

/** Shown and typed as `XXXX-XXXX`. */
export const USER_CODE_PATTERN =
  /^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/;

/** Normalise what a person typed (case, spaces, missing dash) to `XXXX-XXXX`. */
export function normalizeUserCode(raw: string): string {
  const letters = raw.toUpperCase().replace(/[^A-Z]/g, "");
  return letters.length === 8
    ? `${letters.slice(0, 4)}-${letters.slice(4)}`
    : letters;
}

/**
 * Scopes a device token can carry: list tours and fetch courses; ask for the
 * user's walks to be fetched from Garmin now (FR-D3).
 */
export const DeviceScope = z.enum(["device:tours:read", "device:walks:sync"]);
export type DeviceScope = z.infer<typeof DeviceScope>;

// ---- device side (pre-auth) ------------------------------------------------

export const PairRequest = z.object({
  /** Device model as the app reports it (e.g. a part number), for the Account page. */
  model: z.string().trim().max(40).optional(),
});
export type PairRequest = z.infer<typeof PairRequest>;

export const PairResponse = z.object({
  userCode: z.string(),
  deviceCode: z.string(),
  /** Seconds until the pairing expires. */
  expiresIn: z.number().int(),
  /** Seconds the device waits between token polls. */
  interval: z.number().int(),
});
export type PairResponse = z.infer<typeof PairResponse>;

export const TokenRequest = z.object({
  deviceCode: z.string().min(16).max(128),
});
export type TokenRequest = z.infer<typeof TokenRequest>;

/**
 * Poll answer. Always HTTP 200 with a status: the Connect IQ relay does not
 * reliably pass the body of an error response to the app, so RFC 8628's
 * `authorization_pending` / `expired_token` errors travel as `status` here.
 */
export const TokenResponse = z.discriminatedUnion("status", [
  z.object({ status: z.literal("pending") }),
  z.object({ status: z.literal("expired") }),
  z.object({ status: z.literal("ok"), token: z.string() }),
]);
export type TokenResponse = z.infer<typeof TokenResponse>;

// ---- web side (session) ----------------------------------------------------

export const ApproveDeviceInput = z.object({
  userCode: z
    .string()
    .transform(normalizeUserCode)
    .pipe(
      z
        .string()
        .regex(
          USER_CODE_PATTERN,
          "Enter the 8-letter code shown on the device",
        ),
    ),
  name: z.string().trim().min(1).max(40),
});
export type ApproveDeviceInput = z.input<typeof ApproveDeviceInput>;

export const DeviceSummary = z.object({
  id: z.guid(),
  name: z.string(),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
});
export type DeviceSummary = z.infer<typeof DeviceSummary>;

export const DeviceList = z.array(DeviceSummary);
export type DeviceList = z.infer<typeof DeviceList>;

// ---- device API (bearer) ---------------------------------------------------

/**
 * Longest tour name sent to a device; also the native course name. Short so it
 * fits the device's course list without truncation.
 */
export const DEVICE_NAME_MAX = 16;

/**
 * Longest tour name a device app lists (the row's `label`): the whole place
 * part, without the distance. The course keeps the short name.
 */
export const DEVICE_LABEL_MAX = 40;

/** Tours per part of the device list when the device doesn't say (`?n=`). */
export const DEVICE_TOUR_DEFAULT = 30;

/** At most this many tours in one list, all parts together. */
export const DEVICE_TOUR_MAX = 100;

/** At most this many bytes (UTF-8) in one list, everything included. */
export const DEVICE_TOUR_LIST_BYTES = 15_000;

/**
 * `?n=`: at most this many tours per part, 1 to DEVICE_TOUR_MAX; a device app
 * with little memory asks for fewer. Anything else is refused.
 */
export const DeviceTourCount = z.coerce
  .number()
  .int()
  .min(1)
  .max(DEVICE_TOUR_MAX);

/**
 * `GET /device/v1/tours/:id/caches.gpx?p=`: at most this many caches per part
 * (FR-D2.6), in tour order. A device app asks for parts `0` to
 * `ceil(caches / DEVICE_CACHE_PART) - 1`, `caches` being the tour row's count.
 * With hints of up to DEVICE_HINT_MAX characters a part stays under ~32 KB;
 * a 33 KB file passed the phone relay.
 */
export const DEVICE_CACHE_PART = 35;

/** Longest hint in the cache file, in characters; a longer one is cut. */
export const DEVICE_HINT_MAX = 200;

/** `?p=` of the cache file: the part, from 0. Anything else is refused. */
export const DeviceCachePartIndex = z.coerce.number().int().min(0).max(99);

/** Decimals kept of a position a device sends: 2 ≈ 1 km. */
export const DEVICE_NEAR_DECIMALS = 2;

/**
 * `X-GCTP-Near: <lat>,<lon>`: the device's rough position, so the list holds
 * the tours that start closest to it (FR-D2.5). Used only to sort that answer:
 * the API rounds it to DEVICE_NEAR_DECIMALS whatever the device sent, never
 * stores or logs it. A header, not a query parameter, because request logs
 * keep the query string. `null` when absent; a malformed value is refused.
 */
export function parseDeviceNear(
  header: string | undefined,
): [number, number] | null | "invalid" {
  if (header === undefined || header.trim() === "") return null;
  const m = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(
    header,
  );
  if (!m) return "invalid";
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return "invalid";
  const f = 10 ** DEVICE_NEAR_DECIMALS;
  return [Math.round(lat * f) / f, Math.round(lon * f) / f];
}

/**
 * `GET /device/v1/tours`: flat rows `[id, name, meters, caches, rev, walks,
 * lat, lon, label]`,
 * newest first, or closest first with `X-GCTP-Near` (parseDeviceNear). `?w=0` lists only tours still to do (tourDone(); the ones the user can choose
 * to keep as courses, FR-D4); `?w=1` those and then the done ones, each part at most
 * `?n=` (DeviceTourCount), and the whole answer at most DEVICE_TOUR_MAX tours
 * and DEVICE_TOUR_LIST_BYTES. `rev` (seconds) changes whenever the tour does, so a device app
 * knows a course it stored is out of date; `walks` counts the tour's walks,
 * and is 1 for a tour done without one, so 0 always means still to do;
 * `lat, lon` is the tour's start (5 decimals), for "distance to the start" and
 * nearest-first on the device; `label` is the full name to list (`name`
 * stays the short native course name). Flat arrays + short keys: the
 * relay's binary form scales with objects/keys.
 */
export const DeviceTourRow = z.tuple([
  z.string(),
  z.string(),
  z.number().int(),
  z.number().int(),
  z.number().int(),
  z.number().int().nonnegative(),
  z.number().min(-90).max(90),
  z.number().min(-180).max(180),
  z.string().max(DEVICE_LABEL_MAX),
]);
export type DeviceTourRow = z.infer<typeof DeviceTourRow>;
export const DeviceTourList = z.object({
  v: z.literal(1),
  t: z.array(DeviceTourRow).max(DEVICE_TOUR_MAX),
  /** Every tour still to do is in `t`. Absent, never false, when one isn't. */
  all: z.literal(true).optional(),
  /** Code for the content, whatever the order of the tours; for `?tag=`. */
  tag: z.string().min(16),
});
export type DeviceTourList = z.infer<typeof DeviceTourList>;

/** The answer to `?tag=` with the tag this list would have: nothing changed. */
export const DeviceTourListSame = z.object({
  v: z.literal(1),
  same: z.literal(true),
});
export type DeviceTourListSame = z.infer<typeof DeviceTourListSame>;

/**
 * `GET /device/v1/tours/:id/places` (FR-D2.7): where the tour's caches are.
 * `r` is the tour's `rev`, as in its list row. `c` is flat, `lat, lon` per
 * cache in tour order (5 decimals), so the n-th pair is the cache numbered n
 * on the web map. A cache missing from the saved tour keeps its place as
 * `null, null`: the numbers after it must not shift.
 */
export const DeviceCachePlaces = z.object({
  v: z.literal(1),
  r: z.number().int(),
  c: z.array(z.number().nullable()),
});
export type DeviceCachePlaces = z.infer<typeof DeviceCachePlaces>;

/**
 * `POST /device/v1/walks/sync` (FR-D3): fetch the user's new walks from Garmin
 * now. `a: 1` when the device sends it because an activity just ended — the
 * walk reaches Garmin Connect only once the phone uploaded it, so the server
 * tries again a few times over the next minutes.
 */
export const DeviceSyncRequest = z.object({ a: z.literal(1).optional() });
export type DeviceSyncRequest = z.infer<typeof DeviceSyncRequest>;

/**
 * Always HTTP 200 with a status (see {@link TokenResponse}): `ok`, or why not —
 * Garmin isn't connected in GCTP, the key has a problem (expired, rejected),
 * or the import is unavailable right now. `n` walks imported by this sync;
 * `l: 1` when more tries follow (after an activity, nothing in yet).
 */
export const DeviceSyncStatus = z.enum([
  "ok",
  "not_connected",
  "key_problem",
  "unavailable",
]);
export const DeviceSyncResult = z.object({
  s: DeviceSyncStatus,
  n: z.number().int().nonnegative(),
  l: z.union([z.literal(0), z.literal(1)]),
});
export type DeviceSyncResult = z.infer<typeof DeviceSyncResult>;
