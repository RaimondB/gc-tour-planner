// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeIndexedDb } from "./fake-indexed-db.js";
import type * as WaitingFinds from "./waiting-finds-store.js";

let store: typeof WaitingFinds;
beforeEach(async () => {
  const db = fakeIndexedDb();
  vi.stubGlobal("indexedDB", db.factory);
  vi.stubGlobal("IDBKeyRange", db.keyRange);
  vi.resetModules();
  store = await import("./waiting-finds-store.js");
});
afterEach(() => vi.unstubAllGlobals());

const waiting = async (account: string) => [
  ...(await store.loadWaitingFinds(account))!,
];
const only = async (account: string) => (await waiting(account))[0]![1];

describe("finds that wait to be sent (FR-W8)", () => {
  it("belong to their account, also when its id starts like another", async () => {
    await store.storeFind("anna", 1, true);
    await store.storeFind("anna2", 2, true);
    await store.storeFind("ben", 3, true);
    const ids = async (a: string) => (await waiting(a)).map(([id]) => id);
    expect(await ids("ann")).toEqual([]);
    expect(await ids("anna")).toEqual([1]);
    await store.removeWaitingFindsOf("anna");
    expect(await ids("anna")).toEqual([]);
    expect(await ids("anna2")).toEqual([2]);
    expect(await ids("ben")).toEqual([3]);
  });

  it("a wrong tap that is undone before sending leaves nothing", async () => {
    await store.storeFind("anna", 1, true);
    await store.storeFind("anna", 1, false);
    expect(await waiting("anna")).toEqual([]);
  });

  it("one that may have arrived is undone on the server too", async () => {
    await store.storeFind("anna", 1, true);
    const { at } = await only("anna");
    expect(await store.markFindTried("anna", 1, at)).toBe(true);
    await store.storeFind("anna", 1, false);
    const undo = await only("anna");
    expect(undo).toMatchObject({ found: false, tried: true });
    // The answer to the first one comes in late: the undo stays.
    await store.removeSentFind("anna", 1, at);
    expect(await only("anna")).toEqual(undo);
    await store.removeSentFind("anna", 1, undo.at);
    expect(await waiting("anna")).toEqual([]);
  });

  it("the same tap twice, as in two tabs, is one change", async () => {
    await store.storeFind("anna", 1, true);
    const first = await only("anna");
    await store.storeFind("anna", 1, true);
    expect(await only("anna")).toEqual(first);
  });

  it("isn't sent when it was undone just before", async () => {
    await store.storeFind("anna", 1, true);
    const { at } = await only("anna");
    await store.storeFind("anna", 1, false);
    expect(await store.markFindTried("anna", 1, at)).toBe(false);
    expect(await waiting("anna")).toEqual([]);
  });
});
