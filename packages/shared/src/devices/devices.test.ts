// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import {
  DeviceSyncRequest,
  DeviceSyncResult,
  ApproveDeviceInput,
  DeviceTourCount,
  DeviceTourList,
  normalizeUserCode,
  parseDeviceNear,
  TokenResponse,
} from "./index.js";

describe("device pairing wire shapes (FR-D1)", () => {
  it("normalises what a person types to XXXX-XXXX", () => {
    expect(normalizeUserCode("bcdf ghjk")).toBe("BCDF-GHJK");
    expect(normalizeUserCode("BCDF-GHJK")).toBe("BCDF-GHJK");
    expect(normalizeUserCode("bcdfghjk")).toBe("BCDF-GHJK");
  });

  it("refuses codes outside the consonant alphabet or of the wrong length", () => {
    expect(
      ApproveDeviceInput.safeParse({ userCode: "ABCD-EFGH", name: "Fenix" })
        .success,
    ).toBe(false);
    expect(
      ApproveDeviceInput.safeParse({ userCode: "BCDF-GHJ", name: "Fenix" })
        .success,
    ).toBe(false);
    expect(
      ApproveDeviceInput.parse({ userCode: "bcdf-ghjk", name: " Fenix 8 " }),
    ).toEqual({
      userCode: "BCDF-GHJK",
      name: "Fenix 8",
    });
  });

  it("token answers are a status union", () => {
    expect(TokenResponse.parse({ status: "pending" })).toEqual({
      status: "pending",
    });
    expect(TokenResponse.safeParse({ status: "ok" }).success).toBe(false);
  });
});

describe("device walk sync wire shapes (FR-D3)", () => {
  it("takes an empty body or the after-activity flag, nothing else", () => {
    expect(DeviceSyncRequest.parse({})).toEqual({});
    expect(DeviceSyncRequest.parse({ a: 1 })).toEqual({ a: 1 });
    expect(DeviceSyncRequest.safeParse({ a: 2 }).success).toBe(false);
  });

  it("answers a status, the walks imported and whether more tries follow", () => {
    expect(DeviceSyncResult.parse({ s: "ok", n: 2, l: 0 })).toEqual({
      s: "ok",
      n: 2,
      l: 0,
    });
    expect(DeviceSyncResult.safeParse({ s: "ok", n: 1, l: true }).success).toBe(
      false,
    );
  });
});

describe("device tour list wire shape (FR-D2, FR-D4)", () => {
  it("rows carry rev, a walk count, the start and the full label", () => {
    const ok = {
      v: 1,
      t: [
        [
          "id-1",
          "Bospa…doost 6.2k",
          6200,
          12,
          1765000000,
          2,
          51.9,
          5.9,
          "Bospark noordoost",
        ],
      ],
      tag: "0123456789abcdef",
    };
    expect(DeviceTourList.parse(ok)).toEqual(ok);
    // The pre-FR-D4 five-element row, a negative walk count, a start off the
    // globe and an over-long label are refused.
    for (const row of [
      ["id-1", "x", 1, 1, 1],
      ["id-1", "x", 1, 1, 1, -1, 0, 0, "x"],
      ["id-1", "x", 1, 1, 1, 0, 91, 0, "x"],
      ["id-1", "x", 1, 1, 1, 0, 0, 0, "x".repeat(41)],
    ])
      expect(DeviceTourList.safeParse({ ...ok, t: [row] }).success).toBe(false);
  });

  it("carries a tag of 16 characters or more, and the mark 'all' only when true (FR-D2.8)", () => {
    const list = { v: 1, t: [], tag: "0123456789abcdef" };
    expect(DeviceTourList.safeParse({ ...list, all: true }).success).toBe(true);
    expect(DeviceTourList.safeParse({ ...list, all: false }).success).toBe(
      false,
    );
    expect(DeviceTourList.safeParse({ ...list, tag: "short" }).success).toBe(
      false,
    );
  });
});

describe("nearest tours on small devices (FR-D2.5)", () => {
  it("rounds the device's position to ~1 km whatever it sent", () => {
    expect(parseDeviceNear("48.85837,2.29448")).toEqual([48.86, 2.29]);
    expect(parseDeviceNear(" -33.8688 , 151.2093 ")).toEqual([-33.87, 151.21]);
    expect(parseDeviceNear("52,6")).toEqual([52, 6]);
  });

  it("treats a missing header as no position and refuses malformed ones", () => {
    expect(parseDeviceNear(undefined)).toBeNull();
    expect(parseDeviceNear("")).toBeNull();
    for (const bad of [
      "51.9",
      "51.9;5.9",
      "abc,def",
      "91,5",
      "51,181",
      "51.9,5.9,1",
    ]) {
      expect(parseDeviceNear(bad)).toBe("invalid");
    }
  });

  it("accepts 1 to 100 tours", () => {
    expect(DeviceTourCount.parse("20")).toBe(20);
    expect(DeviceTourCount.parse("100")).toBe(100);
    for (const bad of ["0", "101", "2.5", "x"]) {
      expect(DeviceTourCount.safeParse(bad).success).toBe(false);
    }
  });
});
