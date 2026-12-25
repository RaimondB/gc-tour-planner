// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import {
  accountItems,
  accountKey,
  labelStoredItems,
  readStored,
  removeForAllAccounts,
  setCurrentAccount,
  writeStored,
} from "./account-storage.js";
import {
  prunePlanEditKeys,
  useAccountState,
  useDeviceState,
} from "./persistent-state.js";
import {
  readMapOverlay,
  writeMapOverlay,
} from "../features/map/map-overlay-pref.js";
import {
  readSavedToursFilter,
  writeSavedToursFilter,
} from "../features/map/saved-tours-filter.js";
import {
  markPqLinkOpened,
  pqLinkOpenedAt,
} from "../features/upload/pq-return.js";
import {
  setSkipShareReview,
  useSkipShareReview,
} from "../features/upload/share-review-pref.js";

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  setCurrentAccount(null);
});

/** Anna, then Ben, then Anna again. */
function eachInTurn(steps: { anna: () => void; ben: () => void }) {
  act(() => setCurrentAccount("anna"));
  steps.anna();
  act(() => setCurrentAccount(null));
  act(() => setCurrentAccount("ben"));
  steps.ben();
  act(() => setCurrentAccount(null));
  act(() => setCurrentAccount("anna"));
}

describe("stored items belong to an account", () => {
  it.each([
    "drawn-area",
    "viewport",
    "plan-edits:0badcafe",
    "walk-profile-id",
    "location-enabled",
  ])("%s: each account has its own, also after a switch", (name) => {
    const { result } = renderHook(() => useAccountState(name, "default"));
    eachInTurn({
      anna: () => act(() => result.current[1]("Anna's")),
      ben: () => {
        expect(result.current[0]).toBe("default");
        act(() => result.current[1]("Ben's"));
      },
    });
    expect(result.current[0]).toBe("Anna's");
    expect(readStored(accountKey(name, "ben"))).toBe('"Ben\'s"');
  });

  it("the map overlay, tours filter, review choice and Pocket Queries tap too", () => {
    const review = renderHook(() => useSkipShareReview()[0]);
    const all = () => [
      readMapOverlay(),
      readSavedToursFilter(),
      review.result.current,
      pqLinkOpenedAt(2000),
    ];
    const none = ["none", "all", false, null];
    let hers: unknown[] = [];
    eachInTurn({
      anna: () => {
        writeMapOverlay("density");
        writeSavedToursFilter("done");
        act(() => setSkipShareReview(true));
        markPqLinkOpened(1000);
        hers = all();
      },
      ben: () => {
        review.rerender();
        expect(all()).toEqual(none);
      },
    });
    review.rerender();
    expect(hers).toEqual(["density", "done", true, 1000]);
    expect(all()).toEqual(hers);
  });

  it("nothing is stored while nobody is signed in", () => {
    const { result } = renderHook(() => useAccountState("viewport", 1));
    act(() => result.current[1](2));
    expect(result.current[0]).toBe(2);
    expect(localStorage.length).toBe(0);
  });

  it("a name change loads that item and leaves the other one alone", () => {
    setCurrentAccount("anna");
    writeStored(accountKey("plan-edits:b"), "2");
    const { result, rerender } = renderHook(
      ({ name }) => useAccountState(name, 0),
      { initialProps: { name: "plan-edits:a" } },
    );
    act(() => result.current[1](1));
    rerender({ name: "plan-edits:b" });
    expect(result.current[0]).toBe(2);
    expect(readStored(accountKey("plan-edits:a"))).toBe("1");
  });

  it("clearing old route edits leaves another account's alone", () => {
    writeStored(accountKey("plan-edits:a", "ben"), "1");
    setCurrentAccount("anna");
    writeStored(accountKey("plan-edits:a"), "1");
    writeStored(accountKey("plan-edits:b"), "1");
    prunePlanEditKeys("b");
    expect(accountItems("plan-edits:")).toEqual(["plan-edits:b"]);
    expect(readStored(accountKey("plan-edits:a", "ben"))).toBe("1");
  });

  it("removes one item for all accounts", () => {
    writeStored(accountKey("opened-tour-id", "anna"), "1");
    writeStored(accountKey("opened-tour-id", "ben"), "1");
    writeStored(accountKey("viewport", "ben"), "1");
    removeForAllAccounts("opened-tour-id");
    expect(Object.keys(localStorage)).toEqual(["gctp:account:ben:viewport"]);
  });

  it("removes one item only where it holds a given value", () => {
    writeStored(accountKey("ui:active-step", "anna"), '"tour"');
    writeStored(accountKey("ui:active-step", "ben"), '"clusters"');
    removeForAllAccounts("ui:active-step", "tour");
    expect(Object.keys(localStorage)).toEqual([
      "gctp:account:ben:ui:active-step",
    ]);
  });

  it("a device preference is the same for everyone", () => {
    const { result } = renderHook(() =>
      useDeviceState("reticle-hint-seen", false),
    );
    eachInTurn({
      anna: () => act(() => result.current[1](true)),
      ben: () => expect(result.current[0]).toBe(true),
    });
  });
});

describe("items stored before they carried an account", () => {
  beforeEach(() => {
    localStorage.setItem("gctp:planner-settings", "old");
    localStorage.setItem("gctp:plan-edits:0badcafe", "old");
    localStorage.setItem("gctp.share.skipReview", "1");
    localStorage.setItem("gctp:ui:sheet-snap", "device");
    localStorage.setItem("another-app", "x");
  });

  it("go to the last user, once", () => {
    labelStoredItems("anna");
    expect({ ...localStorage }).toEqual({
      "gctp:account:anna:planner-settings": "old",
      "gctp:account:anna:plan-edits:0badcafe": "old",
      "gctp:account:anna:share.skipReview": "1",
      "gctp:ui:sheet-snap": "device",
      "another-app": "x",
    });
    localStorage.setItem("gctp:planner-settings", "older tab");
    labelStoredItems("anna");
    expect(readStored(accountKey("planner-settings", "anna"))).toBe("old");
    expect(localStorage.getItem("gctp:planner-settings")).toBeNull();
  });

  it("are removed when the last user isn't known", () => {
    labelStoredItems(null);
    expect(Object.keys(localStorage).sort()).toEqual([
      "another-app",
      "gctp:ui:sheet-snap",
    ]);
  });
});
