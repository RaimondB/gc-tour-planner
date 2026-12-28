// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { createHash } from "node:crypto";
import { Logger } from "@nestjs/common";
import { GPX_MAX_POINTS, IMPORT_TEXTS } from "@gctp/shared/gpx";
import { strToU8, zipSync } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  GpxReader,
  READING_LIMITS,
  type ReadingLimits,
} from "./gpx-reader.service.js";

const caches = (count: number, text = "") =>
  `<gpx xmlns:groundspeak="http://www.groundspeak.com/cache/1/0/1">${Array.from(
    { length: count },
    (_, i) =>
      `<wpt lat="52" lon="5"><name>GCX${i}</name><groundspeak:cache><groundspeak:name>Made up</groundspeak:name><groundspeak:type>Traditional Cache</groundspeak:type><groundspeak:long_description>${text}</groundspeak:long_description></groundspeak:cache></wpt>`,
  ).join("")}</gpx>`;

const WAYPOINTS = `<gpx><wpt lat="52" lon="5"><name>PKX1</name></wpt></gpx>`;

const TRACK = `<gpx><trk><trkseg>${[0, 1, 2]
  .map(
    (i) =>
      `<trkpt lat="52.00${i}" lon="5"><time>2026-01-01T10:0${i}:00Z</time></trkpt>`,
  )
  .join("")}</trkseg></trk></gpx>`;

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

describe("GpxReader", () => {
  let reader: GpxReader;
  const start = (limits: Partial<ReadingLimits> = {}) =>
    (reader = new GpxReader({ ...READING_LIMITS, ...limits }));
  afterEach(async () => {
    vi.restoreAllMocks();
    await reader.onModuleDestroy();
  });

  it("reads a file, and hands it back with its hash", async () => {
    const gpx = caches(2);
    const reading = await start().readGpx("a", strToU8(gpx));
    if (reading.status !== "read") throw new Error(reading.status);
    expect(reading.parsed.caches.map((c) => c.code)).toEqual(["GCX0", "GCX1"]);
    expect(reading.sha256).toBe(sha(gpx));
    expect(Buffer.from(reading.gpx).toString("utf8")).toBe(gpx);
  });

  it("doesn't read a file it knows", async () => {
    const gpx = caches(1);
    expect(await start().readGpx("a", gpx, [sha(gpx)])).toEqual({
      status: "known",
      sha256: sha(gpx),
    });
  });

  it("leaves other small buffers alone that share memory with the file", async () => {
    const other = Buffer.from("still here");
    const file = Buffer.from(WAYPOINTS);
    expect((await start().readGpx("a", file)).status).toBe("read");
    expect(other.toString()).toBe("still here");
  });

  it("refuses a file with too many points", async () => {
    const many = `<gpx>${'<wpt lat="1" lon="1"/>'.repeat(GPX_MAX_POINTS + 1)}</gpx>`;
    expect(await start().readGpx("a", many)).toEqual({
      status: "unreadable",
      message: IMPORT_TEXTS.tooManyPoints,
    });
  });

  it("says that a file cut off halfway is damaged; the log says where, without what is in it", async () => {
    const warn = vi
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);
    const whole = caches(2, "private text");
    const cut = whole.slice(0, whole.lastIndexOf("<groundspeak:long") + 9);
    const damaged = {
      status: "unreadable",
      message: "This file is damaged or incomplete. Download it again.",
      detail: expect.stringMatching(
        /^readTagExp returned undefined at position \d+$/,
      ),
    };
    expect(await start().readGpx("a", cut)).toEqual(damaged);

    const zip = await reader.openZip("a", zipSync({ "a.gpx": strToU8(cut) }));
    if (zip.status !== "open") throw new Error(zip.status);
    expect(
      await reader.readZipMember("a", zip.zip, "a.gpx", {
        known: [],
        postponeWaypoints: false,
      }),
    ).toEqual({ ...damaged, kind: "caches" });

    expect(warn.mock.calls.map(([line]) => line)).toEqual([
      expect.stringMatching(/^damaged file: readTagExp .* position \d+$/),
      expect.stringMatching(/^damaged file: readTagExp .* position \d+$/),
    ]);
  });

  it("stops a file that takes too long, and reads the next one", async () => {
    // A short limit only for the slow file. The files around it get the usual
    // one: on a busy machine, starting a worker alone can take seconds.
    const limits = { ...READING_LIMITS };
    reader = new GpxReader(limits);
    // The worker runs, so the limit stops it while it reads.
    expect((await reader.readGpx("a", caches(1))).status).toBe("read");
    const slow = caches(GPX_MAX_POINTS, "text ".repeat(600));
    limits.timeoutMs = 200;
    const stopped = await reader.readGpx("a", slow);
    // First, so that a failure doesn't print the whole file.
    expect(stopped.status).toBe("unreadable");
    expect(stopped).toMatchObject({ message: IMPORT_TEXTS.tooSlow });
    limits.timeoutMs = READING_LIMITS.timeoutMs;
    expect((await reader.readGpx("a", caches(1))).status).toBe("read");
  });

  it("stops a file that takes too much memory, and reads the next one", async () => {
    start({ memoryMb: 48 });
    const big = caches(15_000, "text ".repeat(100));
    expect(await reader.readGpx("a", big)).toEqual({
      status: "unreadable",
      message: IMPORT_TEXTS.tooSlow,
    });
    expect((await reader.readGpx("a", caches(1))).status).toBe("read");
  });

  it("reads the files of a zip, waypoint files later when asked", async () => {
    const zip = await start().openZip(
      "a",
      zipSync({
        "a.gpx": strToU8(`\uFEFF${caches(1)}`),
        "a-wpts.gpx": strToU8(WAYPOINTS),
        "empty.gpx": strToU8("<html></html>"),
      }),
    );
    if (zip.status !== "open") throw new Error(zip.status);
    expect(zip.listing.members).toHaveLength(3);
    const read = (path: string, postponeWaypoints: boolean) =>
      reader.readZipMember("a", zip.zip, path, {
        known: [],
        postponeWaypoints,
      });

    // The hash is over the text without its byte order mark.
    expect(await read("a.gpx", true)).toMatchObject({
      status: "read",
      kind: "caches",
      sha256: sha(caches(1)),
    });
    expect(await read("a-wpts.gpx", true)).toEqual({ status: "postponed" });
    expect(await read("a-wpts.gpx", false)).toMatchObject({
      status: "read",
      kind: "waypoints",
    });
    expect(await read("empty.gpx", false)).toEqual({
      status: "rejected",
      message: "Not a GPX file",
    });
  });

  it("says that a zip is corrupt", async () => {
    const corrupt = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]);
    expect((await start().openZip("a", corrupt)).status).toBe("unreadable");
  });

  it("reads a recorded walk, or says what is wrong with it", async () => {
    const reading = await start().readTrack("a", TRACK);
    if (reading.status !== "read") throw new Error(reading.message);
    expect(reading.track.startedAt).toBe("2026-01-01T10:00:00.000Z");
    expect((await reader.readTrack("a", "<gpx></gpx>")).status).toBe(
      "unreadable",
    );
    // A walk has its own words: it isn't always a download.
    expect(await reader.readTrack("a", TRACK.slice(0, -60))).toEqual({
      status: "unreadable",
      message: "This file isn't valid GPX.",
    });
  });

  it("reads the accounts' files in rotation", async () => {
    start();
    const done: string[] = [];
    const read = async (account: string, name: string) => {
      await reader.readGpx(account, caches(1, name));
      done.push(name);
    };
    await Promise.all([
      (async () => {
        await read("a", "a1");
        await read("a", "a2");
      })(),
      read("b", "b1"),
    ]);
    expect(done).toEqual(["a1", "b1", "a2"]);
  });
});
