// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment node

import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";

import {
  MAX_GPX_BYTES,
  MAX_ZIP_MEMBERS,
  classifyGpxText,
  expandBatch,
  orderBatch,
  type BatchFile,
} from "./gpx-batch.js";

const GS = 'xmlns:groundspeak="http://www.groundspeak.com/cache/1/0/1"';
const CACHES = `<?xml version="1.0"?><gpx ${GS}>
<wpt lat="52.1" lon="5.1"><name>GC1</name><groundspeak:cache id="1"/></wpt>
<wpt lat="52.2" lon="5.2"><name>GC2</name><groundspeak:cache id="2"/></wpt>
</gpx>`;
const WPTS = `<?xml version="1.0"?><gpx>
<wpt lat="52.1" lon="5.1"><name>PK0001</name><sym>Parking Area</sym></wpt>
</gpx>`;
const LAB = `<?xml version="1.0"?><gpx ${GS} xmlns:lab2gpx="https://lab2gpx.gcutils.de">
<wpt lat="52.1" lon="5.1"><name>LC1</name><groundspeak:cache id="1"/></wpt></gpx>`;

const file = (name: string, text: string) => ({ name, blob: new Blob([text]) });
const zip = (name: string, members: Record<string, string>) => ({
  name,
  blob: new Blob([
    zipSync(
      Object.fromEntries(
        Object.entries(members).map(([k, v]) => [k, strToU8(v)]),
      ),
    ) as BlobPart,
  ]),
});

describe("classifyGpxText", () => {
  it("recognises a Pocket Query cache file and counts its caches", () => {
    expect(classifyGpxText(CACHES)).toMatchObject({
      kind: "caches",
      cacheCount: 2,
      adventureLab: false,
    });
  });

  it("recognises a Lab2Gpx Adventure Lab file as a cache file", () => {
    expect(classifyGpxText(LAB)).toMatchObject({
      kind: "caches",
      adventureLab: true,
    });
  });

  it("recognises a waypoints file", () => {
    expect(classifyGpxText(WPTS).kind).toBe("waypoints");
  });

  it("rejects non-GPX and GPX without waypoints", () => {
    expect(classifyGpxText("hello world").kind).toBe("rejected");
    expect(classifyGpxText("<html><body>no</body></html>").kind).toBe(
      "rejected",
    );
    expect(classifyGpxText("<gpx><trk></trk></gpx>").kind).toBe("rejected");
  });
});

describe("expandBatch", () => {
  it("passes a loose GPX through", async () => {
    const [f] = await expandBatch([file("view.gpx", CACHES)]);
    expect(f).toMatchObject({
      name: "view.gpx",
      kind: "caches",
      fromZip: null,
    });
  });

  it("expands a Pocket Query zip into its cache and waypoint files", async () => {
    const out = await expandBatch([
      zip("123.zip", { "123.gpx": CACHES, "123-wpts.gpx": WPTS }),
    ]);
    expect(out.map((f) => [f.name, f.kind, f.fromZip])).toEqual(
      expect.arrayContaining([
        ["123.gpx", "caches", "123.zip"],
        ["123-wpts.gpx", "waypoints", "123.zip"],
      ]),
    );
    expect(out).toHaveLength(2);
    expect(await out.find((f) => f.name === "123.gpx")!.blob.text()).toBe(
      CACHES,
    );
  });

  it("detects a zip by its bytes, not its name", async () => {
    const z = zip("shared-file", { "a.gpx": CACHES });
    const out = await expandBatch([z]);
    expect(out.map((f) => f.name)).toEqual(["a.gpx"]);
  });

  it("ignores non-GPX members, directories and __MACOSX", async () => {
    const out = await expandBatch([
      zip("x.zip", {
        "a.gpx": CACHES,
        "readme.txt": "hi",
        "__MACOSX/._a.gpx": "junk",
        "sub/b.gpx": WPTS,
      }),
    ]);
    expect(out.map((f) => f.name).sort()).toEqual(["a.gpx", "b.gpx"]);
  });

  it("rejects a zip with no GPX members", async () => {
    const [f] = await expandBatch([zip("x.zip", { "readme.txt": "hi" })]);
    expect(f).toMatchObject({ kind: "rejected", name: "x.zip" });
  });

  it("rejects a corrupt zip", async () => {
    const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]);
    const [f] = await expandBatch([
      { name: "bad.zip", blob: new Blob([bytes]) },
    ]);
    expect(f).toMatchObject({
      kind: "rejected",
      reason: "Couldn't open this zip",
    });
  });

  it(`keeps at most ${MAX_ZIP_MEMBERS} members`, async () => {
    const members = Object.fromEntries(
      Array.from({ length: MAX_ZIP_MEMBERS + 5 }, (_, i) => [
        `m${String(i).padStart(2, "0")}.gpx`,
        CACHES,
      ]),
    );
    const out = await expandBatch([zip("many.zip", members)]);
    expect(out).toHaveLength(MAX_ZIP_MEMBERS);
  });

  it("rejects a member whose declared size is over the cap without inflating it", async () => {
    // A highly compressible member just over the cap: tiny zip, huge output.
    const big = new Uint8Array(MAX_GPX_BYTES + 1).fill(0x20);
    const z = zipSync({ "bomb.gpx": big, "ok.gpx": strToU8(CACHES) });
    const out = await expandBatch([
      { name: "bomb.zip", blob: new Blob([z as BlobPart]) },
    ]);
    expect(out.find((f) => f.name === "bomb.gpx")).toMatchObject({
      kind: "rejected",
      blob: expect.objectContaining({ size: 0 }),
    });
    expect(out.find((f) => f.name === "ok.gpx")?.kind).toBe("caches");
  });

  it("rejects a loose file over the per-file cap", async () => {
    const blob = new Blob([new Uint8Array(MAX_GPX_BYTES + 1)]);
    const [f] = await expandBatch([{ name: "huge.gpx", blob }]);
    expect(f?.kind).toBe("rejected");
  });
});

describe("orderBatch", () => {
  const f = (name: string, kind: BatchFile["kind"]): BatchFile => ({
    name,
    kind,
    blob: new Blob(),
    fromZip: null,
    adventureLab: false,
    cacheCount: 0,
    reason: null,
  });

  it("puts cache files before waypoint files, rejected last", () => {
    const out = orderBatch([
      f("123-wpts.gpx", "waypoints"),
      f("junk.txt", "rejected"),
      f("123.gpx", "caches"),
      f("view.gpx", "caches"),
    ]);
    expect(out.map((x) => x.name)).toEqual([
      "123.gpx",
      "view.gpx",
      "123-wpts.gpx",
      "junk.txt",
    ]);
  });

  it("orders by content, so a renamed waypoint file still goes last", () => {
    const out = orderBatch([f("a.gpx", "waypoints"), f("b.gpx", "caches")]);
    expect(out.map((x) => x.name)).toEqual(["b.gpx", "a.gpx"]);
  });

  it("uses the -wpts name as a tie-breaker within a kind", () => {
    const out = orderBatch([f("1-wpts.gpx", "caches"), f("1.gpx", "caches")]);
    expect(out.map((x) => x.name)).toEqual(["1.gpx", "1-wpts.gpx"]);
  });
});
