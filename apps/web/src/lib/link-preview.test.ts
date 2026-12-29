// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment node

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { pictureTags, siteOrigin } from "./link-preview.js";

describe("siteOrigin", () => {
  it.each([undefined, "", "  "])("is null when it isn't set: %j", (raw) =>
    expect(siteOrigin(raw)).toBeNull(),
  );

  it.each([
    "https://app.example.com",
    " https://app.example.com/ ",
    "https://app.example.com/welcome?x=1",
  ])("is the address without a path: %j", (raw) =>
    expect(siteOrigin(raw)).toBe("https://app.example.com"),
  );

  it.each(["app.example.com", "app.example.com:443", "/welcome", "soon"])(
    "stops the build for %j, which would show no picture",
    (raw) => expect(() => siteOrigin(raw)).toThrow("VITE_SITE_URL"),
  );
});

it("the picture has its full address and its size", () => {
  const tags = pictureTags("https://app.example.com", {
    path: "/assets/share-1234.jpg",
    type: "image/jpeg",
    width: 1200,
    height: 630,
    alt: "A walk",
  });
  const content = Object.fromEntries(
    tags.map(({ attrs }) => [attrs.property ?? attrs.name, attrs.content]),
  );
  expect(content).toEqual({
    "og:image": "https://app.example.com/assets/share-1234.jpg",
    "og:image:type": "image/jpeg",
    "og:image:width": "1200",
    "og:image:height": "630",
    "og:image:alt": "A walk",
    "twitter:card": "summary_large_image",
  });
});

describe("index.html, the same file for every page", () => {
  const html = readFileSync(
    new URL("../../index.html", import.meta.url),
    "utf8",
  ).replace(/<!--.*?-->/gs, "");

  it("has the title and description, without the setting too", () => {
    expect(html).toContain('<meta name="description"');
    expect(html).toContain('<meta property="og:title"');
    expect(html).toContain('<meta property="og:description"');
  });

  it("doesn't turn every shared link into one to the same page", () => {
    expect(html).not.toMatch(/og:url|canonical/);
  });
});
