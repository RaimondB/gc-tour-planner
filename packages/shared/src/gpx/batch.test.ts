// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { strFromU8, strToU8, zipSync } from "fflate";

import {
  GPX_MAX_FILE_BYTES,
  GPX_MAX_POINTS,
  GPX_MAX_ZIP_MEMBERS,
  IMPORT_TEXTS,
  classifyGpxText,
  hasTooManyPoints,
  isZipBytes,
  listZipGpxMembers,
  orderGpxFiles,
  readZipMember,
  ZipReadError,
  type GpxFileKind,
} from "./batch.js";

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

const zip = (members: Record<string, string>) =>
  zipSync(
    Object.fromEntries(
      Object.entries(members).map(([k, v]) => [k, strToU8(v)]),
    ),
  );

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

describe("the limits", () => {
  it("allows 20,000 caches and waypoints in a file, and no more", () => {
    const points = (n: number) => `<gpx>${"<wpt></wpt>".repeat(n)}</gpx>`;
    expect(hasTooManyPoints(points(GPX_MAX_POINTS))).toBe(false);
    expect(hasTooManyPoints(points(GPX_MAX_POINTS + 1))).toBe(true);
  });

  it("says so in the agreed words", () => {
    expect(IMPORT_TEXTS).toEqual({
      tooManyPoints:
        "Too big: a file can hold up to 20,000 caches and waypoints. Split it into smaller files.",
      tooSlow: "This file takes too long to read. Split it into smaller files.",
      accountFull:
        "Not imported: an account can hold up to 100,000 caches, and this file would go over that.",
      accountFullForLabs:
        "Some new stages weren't added: your account is full (100,000 caches).",
      damaged: "This file is damaged or incomplete. Download it again.",
      hourFull: "You can import 100 files an hour.",
      tooManyWaiting:
        "Too many imports at once. Wait until one is ready, then try again.",
    });
  });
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

describe("zip members", () => {
  it("detects a zip by its bytes", () => {
    expect(isZipBytes(zip({ "a.gpx": CACHES }))).toBe(true);
    expect(isZipBytes(strToU8(CACHES))).toBe(false);
  });

  it("lists a PQ zip's GPX members sorted by path and reads them back", () => {
    const z = zip({ "123.gpx": CACHES, "123-wpts.gpx": WPTS });
    const { members, rejected } = listZipGpxMembers(z);
    expect(members.map((m) => m.name)).toEqual(["123-wpts.gpx", "123.gpx"]);
    expect(rejected).toEqual([]);
    expect(strFromU8(readZipMember(z, "123.gpx"))).toBe(CACHES);
  });

  it("ignores non-GPX members, directories and __MACOSX; keeps base names", () => {
    const { members } = listZipGpxMembers(
      zip({
        "a.gpx": CACHES,
        "readme.txt": "hi",
        "__MACOSX/._a.gpx": "junk",
        "sub/b.gpx": WPTS,
      }),
    );
    expect(members.map((m) => [m.path, m.name])).toEqual([
      ["a.gpx", "a.gpx"],
      ["sub/b.gpx", "b.gpx"],
    ]);
  });

  it(`keeps at most ${GPX_MAX_ZIP_MEMBERS} members and reports the rest`, () => {
    const many = Object.fromEntries(
      Array.from({ length: GPX_MAX_ZIP_MEMBERS + 2 }, (_, i) => [
        `m${String(i).padStart(2, "0")}.gpx`,
        CACHES,
      ]),
    );
    const { members, rejected } = listZipGpxMembers(zip(many));
    expect(members).toHaveLength(GPX_MAX_ZIP_MEMBERS);
    expect(rejected).toHaveLength(2);
  });

  it("rejects a member over the cap by its declared size, without inflating it", () => {
    const { members, rejected } = listZipGpxMembers(
      zipDeclaring(GPX_MAX_FILE_BYTES + 1, "bomb.gpx", "ok.gpx"),
    );
    expect(members.map((m) => m.name)).toEqual(["ok.gpx"]);
    expect(rejected).toEqual([
      { name: "bomb.gpx", reason: "Too large to import" },
    ]);
  });

  it("enforces the total budget across members", () => {
    const { members, rejected } = listZipGpxMembers(
      zip({ "a.gpx": CACHES, "b.gpx": CACHES }),
      CACHES.length + 10,
    );
    expect(members).toHaveLength(1);
    expect(rejected).toHaveLength(1);
  });

  it("throws ZipReadError for a corrupt zip", () => {
    expect(() =>
      listZipGpxMembers(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2])),
    ).toThrow(ZipReadError);
  });
});

describe("orderGpxFiles", () => {
  const f = (name: string, kind: GpxFileKind) => ({ name, kind });

  it("puts cache files before waypoint files, rejected last", () => {
    const out = orderGpxFiles([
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
    const out = orderGpxFiles([f("a.gpx", "waypoints"), f("b.gpx", "caches")]);
    expect(out.map((x) => x.name)).toEqual(["b.gpx", "a.gpx"]);
  });

  it("uses the -wpts name as a tie-breaker within a kind", () => {
    const out = orderGpxFiles([
      f("1-wpts.gpx", "caches"),
      f("1.gpx", "caches"),
    ]);
    expect(out.map((x) => x.name)).toEqual(["1.gpx", "1-wpts.gpx"]);
  });
});
