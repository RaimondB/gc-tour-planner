// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { Redis } from "ioredis";
import { describe, expect, it } from "vitest";
import { SessionService } from "./session.service.js";

/**
 * Just enough of ioredis for SCAN/MGET/DEL, paging two keys at a time. Like
 * real SCAN, keys present for the whole scan are returned even when others are
 * deleted in between (paging over a snapshot taken at cursor 0), and a page is
 * empty when none of its keys match. Without keys, MGET and DEL are errors.
 */
class FakeValkey {
  private snapshot: string[] = [];
  constructor(public store: Map<string, string>) {}
  async scan(
    cursor: string,
    _m: string,
    pattern: string,
  ): Promise<[string, string[]]> {
    const prefix = pattern.replace(/\*$/, "");
    if (cursor === "0") this.snapshot = [...this.store.keys()].sort();
    const keys = this.snapshot;
    const start = Number(cursor);
    const page = keys
      .slice(start, start + 2)
      .filter((k) => k.startsWith(prefix));
    const next = start + 2 >= keys.length ? "0" : String(start + 2);
    return [next, page];
  }
  private needsKeys(keys: string[]): void {
    if (keys.length === 0) throw new Error("ERR wrong number of arguments");
  }
  async mget(...keys: string[]): Promise<(string | null)[]> {
    this.needsKeys(keys);
    return keys.map((k) => this.store.get(k) ?? null);
  }
  async del(...keys: string[]): Promise<number> {
    this.needsKeys(keys);
    let n = 0;
    for (const k of keys) if (this.store.delete(k)) n++;
    return n;
  }
}

const session = (sub: string) =>
  JSON.stringify({
    sub,
    email: "",
    displayName: "",
    isAdmin: false,
    csrf: "",
    iat: 0,
  });

describe("SessionService.get (FR-P7)", () => {
  it("doesn't bring back a session that ends at the same moment", async () => {
    const store = new Map([
      [
        "sess:a",
        JSON.stringify({
          ...JSON.parse(session("u1")),
          iat: Math.floor(Date.now() / 1000),
        }),
      ],
    ]);
    // A sign-out right after the session was read. Only what can't make a key
    // is there: writing it back would throw.
    const valkey = {
      get: async (key: string) => {
        const raw = store.get(key) ?? null;
        store.delete(key);
        return raw;
      },
      expire: async (key: string) => (store.has(key) ? 1 : 0),
    };
    const svc = new SessionService(valkey as unknown as Redis);
    expect(await svc.get("a")).toBeNull();
    expect(store.size).toBe(0);
  });

  it.each([undefined, null, "yesterday"])(
    "ends a session without a usable time of the sign-in (%s)",
    async (iat) => {
      const store = new Map([
        ["sess:a", JSON.stringify({ ...JSON.parse(session("u1")), iat })],
      ]);
      const valkey = Object.assign(new FakeValkey(store), {
        get: async (key: string) => store.get(key) ?? null,
        expire: async () => 1,
      });
      const svc = new SessionService(valkey as unknown as Redis);
      expect(await svc.get("a")).toBeNull();
      expect(store.size).toBe(0);
    },
  );
});

describe("SessionService.destroyAllForUser (FR-P15)", () => {
  it("deletes every session of the user across scan pages, and nothing else", async () => {
    const store = new Map([
      ["sess:a", session("u1")],
      ["sess:b", session("u2")],
      ["sess:c", session("u1")],
      ["sess:d", "not json"],
      ["sess:e", session("u1")],
      ["other:x", session("u1")],
    ]);
    const svc = new SessionService(new FakeValkey(store) as unknown as Redis);
    expect(await svc.destroyAllForUser("u1")).toBe(3);
    expect([...store.keys()].sort()).toEqual(["other:x", "sess:b", "sess:d"]);
  });

  it("finds a session behind many other keys and other users' sessions", async () => {
    const store = new Map([
      ["authlimit:1", "1"],
      ["authlimit:2", "1"],
      ["sess:a", session("u2")],
      ["sess:b", session("u2")],
      ["sess:c", session("u1")],
    ]);
    const svc = new SessionService(new FakeValkey(store) as unknown as Redis);
    expect(await svc.destroyAllForUser("u1")).toBe(1);
    expect(store.has("sess:c")).toBe(false);
    expect(store.size).toBe(4);
  });
});
