// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment node

import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";

import { MAX_GPX_BYTES, MAX_ZIP_MEMBERS, expandBatch } from "./gpx-batch.js";

// Classification, zip listing and ordering are tested in
// packages/shared/src/gpx/batch.test.ts; this covers the Blob wrapper.

const GS = 'xmlns:groundspeak="http://www.groundspeak.com/cache/1/0/1"';
const CACHES = `<?xml version="1.0"?><gpx ${GS}>
<wpt lat="52.1" lon="5.1"><name>GC1</name><groundspeak:cache id="1"/></wpt>
<wpt lat="52.2" lon="5.2"><name>GC2</name><groundspeak:cache id="2"/></wpt>
</gpx>`;
const WPTS = `<?xml version="1.0"?><gpx>
<wpt lat="52.1" lon="5.1"><name>PK0001</name><sym>Parking Area</sym></wpt>
</gpx>`;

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

/**
 * A zip whose first member declares `size` bytes in the central directory but
 * holds only a small GPX. The limits read the declared size, so building (and
 * deflating) 64 MiB is not needed; that timed out on a busy machine.
 */
const zipDeclaring = (size: number, first: string, second: string) => {
  const z = zipSync({ [first]: strToU8(CACHES), [second]: strToU8(CACHES) });
  const view = new DataView(z.buffer, z.byteOffset, z.byteLength);
  let at = 0;
  while (view.getUint32(at, true) !== 0x02014b50) at++;
  view.setUint32(at + 24, size, true);
  // Break the first member's packed data: any attempt to inflate it throws.
  z[30 + first.length] = 0xff;
  return z;
};

describe("expandBatch", () => {
  it("passes a loose GPX through, with no zip", async () => {
    const [f] = await expandBatch([file("view.gpx", CACHES)]);
    expect(f).toMatchObject({
      name: "view.gpx",
      kind: "caches",
      cacheCount: 2,
      fromZip: null,
      zip: null,
    });
  });

  it("expands a Pocket Query zip and keeps the original zip for upload", async () => {
    const z = zip("123.zip", { "123.gpx": CACHES, "123-wpts.gpx": WPTS });
    const out = await expandBatch([z]);
    expect(out.map((f) => [f.name, f.kind, f.fromZip])).toEqual([
      ["123-wpts.gpx", "waypoints", "123.zip"],
      ["123.gpx", "caches", "123.zip"],
    ]);
    expect(out.every((f) => f.zip === z.blob)).toBe(true);
    expect(await out[1]!.blob.text()).toBe(CACHES);
  });

  it("detects a zip by its bytes, not its name", async () => {
    const out = await expandBatch([zip("shared-file", { "a.gpx": CACHES })]);
    expect(out.map((f) => f.name)).toEqual(["a.gpx"]);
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

  it(`shows members past the first ${MAX_ZIP_MEMBERS} as rejected rows`, async () => {
    const members = Object.fromEntries(
      Array.from({ length: MAX_ZIP_MEMBERS + 5 }, (_, i) => [
        `m${String(i).padStart(2, "0")}.gpx`,
        CACHES,
      ]),
    );
    const out = await expandBatch([zip("many.zip", members)]);
    expect(out.filter((f) => f.kind === "caches")).toHaveLength(
      MAX_ZIP_MEMBERS,
    );
    expect(out.filter((f) => f.kind === "rejected")).toHaveLength(5);
  });

  it("rejects an over-cap member without inflating it", async () => {
    const z = zipDeclaring(MAX_GPX_BYTES + 1, "bomb.gpx", "ok.gpx");
    const out = await expandBatch([
      { name: "bomb.zip", blob: new Blob([z as BlobPart]) },
    ]);
    expect(out.find((f) => f.name === "bomb.gpx")).toMatchObject({
      kind: "rejected",
      reason: "Too large to import",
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
