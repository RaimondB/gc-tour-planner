// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment node

import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { build } from "vite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

  it.each([
    "app.example.com",
    "app.example.com:443",
    "/welcome",
    "soon",
    "https://https://app.example.com",
    "https://http://app.example.com",
    "https://app",
    "http://localhost:5173",
  ])("stops the build for %j, which would show no picture", (raw) =>
    expect(() => siteOrigin(raw)).toThrow("VITE_SITE_URL"),
  );
});

/**
 * Builds with the real vite.config.ts and index.html. Only the app's own code
 * is left out: it takes most of the time and has nothing to do with the tags.
 */
describe("a finished build", () => {
  let outDir: string;
  beforeEach(() => {
    outDir = mkdtempSync(join(tmpdir(), "gctp-link-preview-"));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(outDir, { recursive: true, force: true });
  });

  async function buildWith(siteUrl: string) {
    vi.stubEnv("VITE_SITE_URL", siteUrl);
    const root = fileURLToPath(new URL("../..", import.meta.url));
    await build({
      root,
      configFile: join(root, "vite.config.ts"),
      logLevel: "silent",
      build: { outDir, emptyOutDir: true },
      plugins: [
        {
          name: "without-the-app",
          enforce: "pre",
          load: (id) => (id.endsWith("/src/main.tsx") ? "" : null),
        },
      ],
    });
    const html = readFileSync(join(outDir, "index.html"), "utf8");
    return {
      html,
      pictureInTags: /<meta property="og:image" content="([^"]*)"/.exec(
        html,
      )?.[1],
      pictures: (readdirSync(outDir, { recursive: true }) as string[]).filter(
        (file) => /share-.*\.jpg$/.test(file),
      ),
    };
  }

  it("has the picture, and tags that point to it, with the setting", async () => {
    const { html, pictureInTags, pictures } = await buildWith(
      "https://app.example.com",
    );
    expect(pictures).toHaveLength(1);
    expect(pictureInTags).toBe(`https://app.example.com/${pictures[0]}`);
    expect(html).toContain('content="summary_large_image"');
    expect(readFileSync(join(outDir, pictures[0]!))).toEqual(
      readFileSync(
        new URL("../features/landing/pictures/share.jpg", import.meta.url),
      ),
    );
  }, 60_000);

  it("has neither without the setting, only the title and description", async () => {
    const { html, pictures } = await buildWith("");
    expect(pictures).toEqual([]);
    expect(html).not.toMatch(/og:image|twitter:card/);
    expect(html).toContain('<meta property="og:title" content="GC Tour');
    expect(html).toMatch(/<meta property="og:description" content="[^%"]+"/);
  }, 60_000);

  it("isn't made with a wrong address", async () => {
    await expect(buildWith("https://https://app.example.com")).rejects.toThrow(
      "VITE_SITE_URL",
    );
  }, 60_000);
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
  const { document } = new JSDOM(
    readFileSync(new URL("../../index.html", import.meta.url), "utf8"),
  ).window;
  const has = (selector: string) => document.querySelector(selector) !== null;

  it("has the title and description, without the setting too", () => {
    expect(has('meta[name="description"]')).toBe(true);
    expect(has('meta[property="og:title"]')).toBe(true);
    expect(has('meta[property="og:description"]')).toBe(true);
  });

  it("doesn't turn every shared link into one to the same page", () => {
    expect(has('meta[property="og:url"], link[rel="canonical"]')).toBe(false);
  });
});
