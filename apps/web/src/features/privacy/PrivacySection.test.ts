// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { ApiError } from "../../lib/api.js";
import { deleteErrorMessage } from "./PrivacySection.js";

const refused = (status: number, body = "") =>
  deleteErrorMessage(new ApiError(status, "/privacy/delete-account", body));

describe("the message when deleting the account didn't succeed (FR-P15)", () => {
  it("says it isn't certain when no answer came, and what to do", () => {
    // The server deletes first and cleans up after that: an error of its own,
    // or of a proxy, doesn't say that the account is still there.
    for (const message of [
      deleteErrorMessage(new TypeError("Failed to fetch")),
      refused(500),
      refused(504),
    ])
      expect(message).toBe(
        "The server didn't confirm that your account was deleted. Reload this page while you're online. If you're signed out, your account was deleted. If you're still signed in, try again.",
      );
  });

  it("says why when the server refused", () => {
    expect(refused(400)).toMatch(/email doesn't match/);
    expect(refused(403)).toMatch(/password is incorrect/);
    expect(refused(429)).toMatch(/Too many attempts/);
    expect(refused(404)).toMatch(/^Couldn't delete the account/);
    expect(refused(404, '{"message":"Account not found"}')).toMatch(
      /^This account no longer exists/,
    );
  });
});
