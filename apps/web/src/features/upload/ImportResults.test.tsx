// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { UploadGpxResult } from "../../lib/api.js";
import { ImportResults } from "./ImportResults.js";
import type { ImportItem } from "./use-import-batch.js";

afterEach(cleanup);

function done(stats: Partial<UploadGpxResult["stats"]>): ImportItem {
  return {
    file: {
      name: "area.gpx",
      blob: new Blob([]),
      fromZip: null,
      zip: null,
      kind: "caches",
      adventureLab: false,
      cacheCount: 758,
    },
    status: "done",
    error: null,
    result: {
      uploadId: "u",
      cachesUpserted: 662,
      waypointsInserted: 0,
      findsRecorded: 0,
      warnings: [],
      myFinds: false,
      duplicate: false,
      stats: {
        total: 758,
        byType: {},
        disabled: 0,
        archived: 0,
        new: 0,
        updated: 662,
        stale: 0,
        outdated: 0,
        probablyArchived: { marked: 0, removed: 0 },
        exportedAt: "2026-12-18T08:40:54.608Z",
        ...stats,
      },
    },
  };
}

const show = (item: ImportItem) =>
  render(<ImportResults items={[item]} onForce={() => {}} disabled={false} />);

describe("ImportResults — caches kept from a newer file (FR-I11)", () => {
  it("overlapping Pocket Queries: a neutral 'already newer', no warning", () => {
    // The reported case: PQs of one run overlap, so caches also in a file
    // generated moments later are skipped. Nothing is out of date.
    show(done({ stale: 96, outdated: 0 }));
    expect(screen.getByText(/96 already newer/)).toBeTruthy();
    expect(screen.queryByText(/stale/i)).toBeNull();
    expect(screen.queryByText(/older than your data/i)).toBeNull();
  });

  it("a file days older than what you have: warns, and says what to do", () => {
    show(done({ stale: 40, outdated: 30 }));
    expect(screen.getByText(/10 already newer/)).toBeTruthy();
    const warning = screen.getByText(/30 kept from newer data/);
    expect(warning.getAttribute("title")).toMatch(/fresh Pocket Query/);
  });
});
