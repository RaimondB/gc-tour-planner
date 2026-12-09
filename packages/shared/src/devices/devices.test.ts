// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import {
  ApproveDeviceInput,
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
