// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import {
  DeviceSyncRequest,
  DeviceSyncResult,
  ApproveDeviceInput,
  DeviceTourList,
  normalizeUserCode,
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
    };
    expect(DeviceTourList.parse(ok)).toEqual(ok);
    // The pre-FR-D4 five-element row, a negative walk count, a start off the
    // globe and an over-long label are refused.
    expect(
      DeviceTourList.safeParse({ v: 1, t: [["id-1", "x", 1, 1, 1]] }).success,
    ).toBe(false);
    expect(
      DeviceTourList.safeParse({
        v: 1,
        t: [["id-1", "x", 1, 1, 1, -1, 0, 0, "x"]],
      }).success,
    ).toBe(false);
    expect(
      DeviceTourList.safeParse({
        v: 1,
        t: [["id-1", "x", 1, 1, 1, 0, 91, 0, "x"]],
      }).success,
    ).toBe(false);
    expect(
      DeviceTourList.safeParse({
        v: 1,
        t: [["id-1", "x", 1, 1, 1, 0, 0, 0, "x".repeat(41)]],
      }).success,
    ).toBe(false);
  });
});
