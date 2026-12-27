// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it, vi } from "vitest";
import { AccountFullException } from "../../gpx/gpx.service.js";
import {
  AdventureLabAreaSync,
  MAX_REQUESTS,
  TILE_LIMIT_ADVENTURES,
  adventureCount,
} from "./al-area-sync.service.js";
import type { AdventureLabEnricher } from "./al-enricher.service.js";
import type { AdventureLabSyncCoverageRepository } from "./al-sync-coverage.repository.js";
import type { Circle } from "./sync-tiles.js";

/** A Lab2Gpx answer holding `n` single-stage adventures. */
function gpxWith(n: number): string {
  const wpts = Array.from(
    { length: n },
    (_, i) => `<wpt lat="52.0" lon="5.0"><name>LC${i}A1</name><desc>Stage</desc>
      <url>https://labs.geocaching.com/goto/${i.toString(16).padStart(8, "0")}-0000-0000-0000-000000000000</url>
      <type>Geocache|Lab Cache</type>
      <groundspeak:cache xmlns:groundspeak="http://www.groundspeak.com/cache/1/0/1" id="${i}" available="True" archived="False">
        <groundspeak:name>Adventure ${i} : Stage 1</groundspeak:name>
        <groundspeak:type>Lab Cache</groundspeak:type>
      </groundspeak:cache></wpt>`,
  );
  return `<?xml version="1.0"?><gpx version="1.0" xmlns="http://www.topografix.com/GPX/1/0">${wpts.join("")}</gpx>`;
}

type Answer =
  | { kind: "ok"; gpx: string }
  | { kind: "empty" }
  | { kind: "error"; status: number }
  | "throw";

function setup(answer: (tile: Circle, n: number) => Answer) {
  const fetched: Circle[] = [];
  const recorded: Circle[] = [];
  const enricher = {
    enabled: true,
    gcUserGuidOf: async () => null,
    fetchArea: async (tile: Circle) => {
      fetched.push(tile);
      const a = answer(tile, fetched.length);
      if (a === "throw") throw new Error("aborted");
      return a;
    },
    importAreaGpx: async () => ({ importedCaches: 3, crossedOff: 0 }),
  } as unknown as AdventureLabEnricher;
  const coverage = {
    record: async (_o: string, c: Circle) => void recorded.push(c),
  } as unknown as AdventureLabSyncCoverageRepository;
  const sync = new AdventureLabAreaSync(enricher, coverage);
  sync.sleep = async () => {};
  return { sync, enricher, fetched, recorded };
}

const small: Circle = { center: [5.66, 52.04], radiusM: 2000 };

describe("AdventureLabAreaSync", () => {
  it("counts adventures, not stages", () => {
    expect(adventureCount(gpxWith(3))).toBe(3);
  });

  it("fetches a small area in one request and records it covered", async () => {
    const { sync, fetched, recorded } = setup(() => ({
      kind: "ok",
      gpx: gpxWith(4),
    }));
    const r = await sync.sync("u", small);
    expect(fetched).toHaveLength(1);
    expect(fetched[0]!.radiusM).toBe(2500); // + the edge buffer
    expect(recorded).toEqual(fetched);
    expect(r).toMatchObject({
      requests: 1,
      complete: true,
      incompleteReason: null,
    });
  });

  it("an area without labs is covered and empty", async () => {
    const { sync, recorded } = setup(() => ({ kind: "empty" }));
    const r = await sync.sync("u", small);
    expect(recorded).toHaveLength(1);
    expect(r).toMatchObject({ importedCaches: 0, complete: true });
  });

  it("splits a circle that returned the full limit, and doesn't record it", async () => {
    const { sync, fetched, recorded } = setup((_t, n) => ({
      kind: "ok",
      gpx: gpxWith(n === 1 ? TILE_LIMIT_ADVENTURES : 2),
    }));
    const r = await sync.sync("u", small);
    expect(fetched).toHaveLength(8);
    expect(fetched.slice(1).every((t) => t.radiusM < 2500)).toBe(true);
    expect(recorded).toHaveLength(7);
    expect(r).toMatchObject({ requests: 8, complete: true });
  });

  it("stops at the request ceiling and says the area isn't complete", async () => {
    const { sync, fetched } = setup(() => ({
      kind: "ok",
      gpx: gpxWith(TILE_LIMIT_ADVENTURES),
    }));
    const r = await sync.sync("u", { ...small, radiusM: 9000 });
    expect(fetched).toHaveLength(MAX_REQUESTS);
    expect(r).toMatchObject({
      complete: false,
      incompleteReason: "area_not_reached",
    });
  });

  it("splits a timed-out circle, and stops after three failures in a row", async () => {
    const { sync, fetched } = setup(() => "throw");
    const r = await sync.sync("u", small);
    expect(fetched).toHaveLength(3);
    expect(r.complete).toBe(false);
  });

  it("skips a part that doesn't fit in a full account, and goes on", async () => {
    const { sync, enricher, fetched, recorded } = setup(() => ({
      kind: "ok",
      gpx: gpxWith(2),
    }));
    vi.spyOn(enricher, "importAreaGpx").mockRejectedValueOnce(
      new AccountFullException(),
    );
    const r = await sync.sync("u", { ...small, radiusM: 9000 });
    expect(fetched.length).toBeGreaterThan(1);
    expect(recorded).toEqual(fetched.slice(1));
    expect(r).toMatchObject({
      importedCaches: 3 * recorded.length,
      complete: false,
      incompleteReason: "account_full",
    });
  });

  it("a full account is the reason, also when the area wasn't reached either", async () => {
    // Another update, or a smaller area, wouldn't add the stages.
    const { sync, enricher } = setup((_t, n) =>
      n === 1
        ? { kind: "error", status: 400 }
        : { kind: "ok", gpx: gpxWith(2) },
    );
    vi.spyOn(enricher, "importAreaGpx").mockRejectedValueOnce(
      new AccountFullException(),
    );
    const r = await sync.sync("u", { ...small, radiusM: 9000 });
    expect(r.incompleteReason).toBe("account_full");
    const { sync: other, enricher: full } = setup((_t, n) =>
      n === 2
        ? { kind: "error", status: 400 }
        : { kind: "ok", gpx: gpxWith(2) },
    );
    vi.spyOn(full, "importAreaGpx").mockRejectedValueOnce(
      new AccountFullException(),
    );
    const r2 = await other.sync("u", { ...small, radiusM: 9000 });
    expect(r2.incompleteReason).toBe("account_full");
  });

  it("stops when an import fails for another reason", async () => {
    const { sync, enricher } = setup(() => ({ kind: "ok", gpx: gpxWith(2) }));
    vi.spyOn(enricher, "importAreaGpx").mockRejectedValueOnce(new Error("no"));
    await expect(sync.sync("u", small)).rejects.toThrow("no");
  });

  it("doesn't split on a refusal", async () => {
    const { sync, fetched } = setup(() => ({ kind: "error", status: 400 }));
    const r = await sync.sync("u", small);
    expect(fetched).toHaveLength(1);
    expect(r.complete).toBe(false);
  });
});
