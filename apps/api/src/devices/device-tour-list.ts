// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { createHash } from "node:crypto";
import { Devices } from "@gctp/shared";

/** 22 base64url characters: 132 bits, safe in a URL as it is. */
const TAG_LENGTH = 22;

/** Size on the wire: the API answers with this same compact JSON, in UTF-8. */
function bytesOf(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

const isOpen = (row: Devices.DeviceTourRow): boolean => row[5] === 0;

/**
 * Not the ETag of ADR-0053: that one changes with any of the user's data, and
 * a device can't read response headers (design/devices.md §2a). The rows are
 * sorted first, so the same tours in another order keep their tag.
 */
function tagOf(rows: Devices.DeviceTourRow[], all: boolean): string {
  const content = rows.map((r) => JSON.stringify(r)).sort();
  return createHash("sha256")
    .update(JSON.stringify([content, all]))
    .digest("base64url")
    .slice(0, TAG_LENGTH);
}

/**
 * The tour list as a device gets it (FR-D2.8): the first of `rows` that fit in
 * DEVICE_TOUR_MAX tours and DEVICE_TOUR_LIST_BYTES. It stops at the first row
 * that doesn't fit, so no tour takes the place of one listed before it.
 * `openTours` is how many tours without a walk the user has.
 */
export function deviceTourList(
  rows: Devices.DeviceTourRow[],
  openTours: number,
): Devices.DeviceTourList {
  const t: Devices.DeviceTourRow[] = [];
  // `all` always counts, so that adding it can't push the list over the limit.
  let bytes = bytesOf({ v: 1, t: [], all: true, tag: "x".repeat(TAG_LENGTH) });
  for (const row of rows.slice(0, Devices.DEVICE_TOUR_MAX)) {
    bytes += bytesOf(row) + (t.length > 0 ? 1 : 0); // 1: the comma
    if (bytes > Devices.DEVICE_TOUR_LIST_BYTES) break;
    t.push(row);
  }
  const all = t.filter(isOpen).length === openTours;
  return { v: 1, t, ...(all ? { all } : {}), tag: tagOf(t, all) };
}
