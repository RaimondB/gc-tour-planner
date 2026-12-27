// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { postLoginUrl, signInFailedUrl } from "./post-login-redirect.js";

describe("signInFailedUrl", () => {
  it.each([
    ["/", ""],
    ["", ""],
    ["/tours?walked=no#map", ""],
    ["https://app.example.com", "https://app.example.com"],
    ["https://app.example.com/", "https://app.example.com"],
    ["http://localhost:5173/x?a=1#b", "http://localhost:5173"],
    ["https://", ""],
    ["about:blank", ""],
  ])("is the sign-in page on the site of '%s'", (configured, site) => {
    expect(signInFailedUrl(configured)).toBe(`${site}/login?google=failed`);
  });
});

describe("postLoginUrl", () => {
  it.each([
    ["/", "/?google_linked=1"],
    ["/?from=google", "/?from=google&google_linked=1"],
    ["/?", "/?google_linked=1"],
    ["/tours?walked=no&", "/tours?walked=no&google_linked=1"],
    ["/#map", "/?google_linked=1#map"],
    ["/?a=1#b?c", "/?a=1&google_linked=1#b?c"],
    ["https://app.example.com", "https://app.example.com?google_linked=1"],
    [
      "https://app.example.com/x?a=1",
      "https://app.example.com/x?a=1&google_linked=1",
    ],
  ])("adds the marker to %s", (configured, expected) => {
    expect(postLoginUrl(configured, true)).toBe(expected);
  });

  it("leaves the address alone when nothing was reset", () => {
    expect(postLoginUrl("/?a=1", false)).toBe("/?a=1");
  });
});
