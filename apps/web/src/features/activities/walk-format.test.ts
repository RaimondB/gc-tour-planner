// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { IMPORT_REFUSALS, IMPORT_TEXTS } from "@gctp/shared/gpx";
import { ApiError } from "../../lib/api.js";
import {
  OUTCOME_RULE,
  outingLine,
  sportWords,
  walkErrorMessage,
} from "./walk-format.js";

describe("walkErrorMessage", () => {
  const refused = (status: number, body: unknown) =>
    walkErrorMessage(
      new ApiError(status, "/activities/preview", JSON.stringify(body)),
    );

  it("too many uploads of the account are waiting: says that (FR-I25)", () => {
    expect(
      refused(429, {
        code: IMPORT_REFUSALS.tooManyWaiting,
        message: IMPORT_TEXTS.tooManyWaiting,
      }),
    ).toBe(IMPORT_TEXTS.tooManyWaiting);
  });

  it("a file that can't be used: the server's reason", () => {
    expect(refused(400, { message: IMPORT_TEXTS.tooSlow })).toBe(
      IMPORT_TEXTS.tooSlow,
    );
    expect(refused(400, null)).toBe("This file couldn't be read as a walk.");
  });

  it("anything else: a general line, never the server's internals", () => {
    expect(refused(500, { message: "Internal server error" })).toMatch(
      /^Something went wrong/,
    );
  });
});

describe("walk-format", () => {
  it("explains that a long stop at a cache still unfound is a didn't-find", () => {
    expect(OUTCOME_RULE).toMatch(
      /didn't find when you stopped there for 2 minutes/,
    );
  });

  it("sums up an outing, leaving out the zeros", () => {
    expect(
      outingLine({ caches: 12, found: 9, dnf: 2, skipped: 1, pending: 0 }),
    ).toBe("12 caches · 9 found · 2 not found · 1 skipped");
    expect(
      outingLine({ caches: 1, found: 0, dnf: 0, skipped: 0, pending: 1 }),
    ).toBe("1 cache · 0 found · 1 not synced yet");
  });

  it("speaks of a ride for a cycled recording", () => {
    expect(sportWords("cycling")).toEqual({
      noun: "ride",
      done: "cycled",
      moving: "cycling",
    });
    expect(sportWords("walking").done).toBe("walked");
  });
});
