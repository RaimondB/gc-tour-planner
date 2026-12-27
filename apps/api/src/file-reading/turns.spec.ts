// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooManyWaitingError, type TurnLimits, Turns } from "./turns.js";

const make = (limits: Partial<TurnLimits> = {}) =>
  new Turns({
    total: 1,
    perKey: 1,
    maxWaiting: Infinity,
    maxWaitMs: Infinity,
    ...limits,
  });

/** Lets every promise that can go on, go on. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("Turns", () => {
  it("gives waiting keys their turns in rotation", async () => {
    const turns = make();
    const done: string[] = [];
    const work = (name: string) => async () => {
      await settle();
      done.push(name);
    };
    await Promise.all([
      turns.run("a", work("a1")),
      turns.run("a", work("a2")),
      turns.run("a", work("a3")),
      turns.run("b", work("b1")),
      turns.run("b", work("b2")),
      turns.run("c", work("c1")),
    ]);
    // a2 stood in line before b and c came.
    expect(done).toEqual(["a1", "a2", "b1", "c1", "a3", "b2"]);
  });

  it("lets another key go before a key that comes back for more", async () => {
    const turns = make();
    const done: string[] = [];
    const zip = (async () => {
      for (const file of ["a1", "a2", "a3"])
        await turns.run("a", async () => {
          await settle();
          done.push(file);
        });
    })();
    await Promise.all([zip, turns.run("b", async () => void done.push("b1"))]);
    expect(done).toEqual(["a1", "b1", "a2", "a3"]);
  });

  it("holds up only the same key when the total allows more", async () => {
    const turns = make({ total: Infinity });
    const giveBack = await turns.take("a");
    let again = false;
    void turns.take("a").then(() => (again = true));
    await turns.take("b");
    await settle();
    expect(again).toBe(false);
    giveBack();
    await settle();
    expect(again).toBe(true);
  });

  it("refuses one more than may wait, per key", async () => {
    const turns = make({ total: Infinity, maxWaiting: 10 });
    const giveBack = await turns.take("a");
    const waiting = Array.from({ length: 10 }, () => turns.take("a"));
    await expect(turns.take("a")).rejects.toBeInstanceOf(TooManyWaitingError);
    await turns.take("b");
    // The ten that waited still get their turn.
    giveBack();
    for (const next of waiting) (await next)();
  });

  it("gives the turn back when the work fails", async () => {
    const turns = make();
    await expect(
      turns.run("a", () => Promise.reject(new Error("no"))),
    ).rejects.toThrow("no");
    expect(await turns.run("a", async () => "next")).toBe("next");
  });

  it("gives a turn back only once", async () => {
    const turns = make();
    const giveBack = await turns.take("a");
    giveBack();
    giveBack();
    await turns.take("a");
    let second = false;
    void turns.take("b").then(() => (second = true));
    await settle();
    expect(second).toBe(false);
  });

  it("takes one that leaves out of the line", async () => {
    const turns = make({ maxWaiting: 1 });
    const giveBack = await turns.take("a");
    const left = new AbortController();
    const leaving = turns.take("a", left.signal);
    left.abort(new Error("left"));
    await expect(leaving).rejects.toThrow("left");
    const next = turns.take("a"); // its place is free again
    giveBack();
    (await next)();
    await expect(turns.take("a", left.signal)).rejects.toThrow("left");
    (await turns.take("a"))();
  });

  describe("with a longest wait", () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());

    it("refuses who waits longer, and never who has its turn", async () => {
      const turns = make({ maxWaitMs: 100_000 });
      const giveBack = await turns.take("a");
      const refused = expect(turns.take("b")).rejects.toBeInstanceOf(
        TooManyWaitingError,
      );
      await vi.advanceTimersByTimeAsync(99_999);
      const later = turns.take("c");
      await vi.advanceTimersByTimeAsync(1);
      await refused;
      giveBack();
      (await later)();
    });
  });
});
