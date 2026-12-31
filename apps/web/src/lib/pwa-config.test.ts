// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment node

import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ACCOUNT_CACHES } from "./local-data.js";
import {
  NAVIGATE_FALLBACK_DENYLIST,
  PRECACHE_FILES,
  SHARE_TARGET,
  SHARE_TARGET_SW,
} from "./pwa-config.js";

const denied = (path: string) =>
  NAVIGATE_FALLBACK_DENYLIST.some((re) => re.test(path));

const NGINX = readFileSync(
  new URL("../../../../infra/nginx.conf", import.meta.url),
  "utf8",
);

describe("SW navigateFallback denylist", () => {
  it.each([
    "/api/auth/google",
    "/cdn-cgi/access/authorized",
    "/_gpx/x/a.gpx",
    "/share-target",
    // Files that aren't stored up front, opened on their own.
    "/assets/share-1234abcd.jpg",
    "/assets/share-1234abcd.jpg?v=1",
    "/sw.js",
    "/map-symbols/ofm-1/LICENSE.txt",
    "/.well-known/security",
  ])("never serves the SPA shell for %s", (path) =>
    expect(denied(path)).toBe(true),
  );

  it.each([
    "/",
    "/tours",
    "/shared/abc",
    "/share-targets-page",
    "/region-requests/withdraw/aB3_-x",
    "/login?next=/a.b",
    "/?share=x.gpx",
    // A link at the end of a sentence, copied with its full stop.
    "/welcome.",
  ])("still serves the SPA shell for %s", (path) =>
    expect(denied(path)).toBe(false),
  );
});

describe("Web Share Target (FR-I21)", () => {
  it("posts multipart files to /share-target", () => {
    expect(SHARE_TARGET).toMatchObject({
      action: "/share-target",
      method: "POST",
      enctype: "multipart/form-data",
    });
    expect(SHARE_TARGET.params.files[0]!.name).toBe("files");
  });

  it("accepts GPX and zip by extension and MIME", () => {
    expect(SHARE_TARGET.params.files[0]!.accept).toEqual(
      expect.arrayContaining([
        ".gpx",
        ".zip",
        "application/gpx+xml",
        "application/zip",
      ]),
    );
  });

  it("imports the share handler the nginx config keeps revalidating", () => {
    expect(SHARE_TARGET_SW).toBe("/share-target-sw.js");
    expect(NGINX).toMatch(
      /location = \/share-target-sw\.js \{\s*add_header Cache-Control "no-cache";/,
    );
  });

  it("has an nginx fallback for a share POST no SW answered", () => {
    expect(NGINX).toMatch(
      /location = \/share-target \{[^}]*return 303 \/\?share=failed;/,
    );
  });
});

const VITE = readFileSync(
  new URL("../../vite.config.ts", import.meta.url),
  "utf8",
);

describe("the files that every browser and installed app downloads up front", () => {
  const types = /^\*\*\/\*\.\{(.*)\}$/.exec(PRECACHE_FILES)![1]!.split(",");
  const pictures = ["src", "public"].flatMap((folder) =>
    (
      readdirSync(new URL(`../../${folder}`, import.meta.url), {
        recursive: true,
      }) as string[]
    )
      .map((file) => `${folder}/${file.replaceAll("\\", "/")}`)
      .filter((file) => /\.(png|webp|jpe?g|gif|avif|ico)$/.test(file)),
  );
  const isStored = (file: string) => types.includes(file.split(".").pop()!);
  const ofWelcomePage = (file: string) =>
    file.startsWith("src/features/landing/pictures/");

  it("are the ones of this list", () => {
    expect(VITE).toContain("globPatterns: [PRECACHE_FILES]");
  });

  it("have the symbols of the saved map, a picture and a json (FR-W9)", () => {
    expect(types).toEqual(expect.arrayContaining(["png", "json"]));
  });

  it("don't have the pictures of the welcome page", () => {
    expect(pictures.filter(ofWelcomePage)).not.toEqual([]);
    expect(pictures.filter(ofWelcomePage).filter(isStored)).toEqual([]);
  });

  it("have every other picture: another type would be missing offline", () => {
    expect(
      pictures.filter((file) => !ofWelcomePage(file) && !isStored(file)),
    ).toEqual([]);
  });
});

describe("saved-tour reads in the service worker", () => {
  it("are network-first: fresh online, the cached answer only offline", () => {
    // Stale-while-revalidate answered every list with the previous response:
    // after a deploy "walked 0×" (a field the old answer lacked), after a
    // sync or delete the list one step behind (2026-12-14).
    expect(VITE).toMatch(
      /handler: "NetworkFirst",\s*options: \{\s*cacheName: "saved-tours",\s*networkTimeoutSeconds: \d+,/,
    );
    expect(VITE).not.toMatch(/StaleWhileRevalidate/);
  });

  it("and the session check only store answers of the current account", () => {
    for (const name of ACCOUNT_CACHES)
      expect(VITE).toMatch(
        new RegExp(
          `cacheName: "${name}",\\s*networkTimeoutSeconds: \\d+,(\\s*//.*)*\\s*plugins: \\[dropAnswersOfOlderEpoch[,\\]]`,
        ),
      );
  });

  it("never answers the live session check (`/auth/me/`) from a cache", () => {
    // Sending unsent finds relies on the server's own answer (FR-W8).
    expect(VITE).toContain('url.pathname === "/api/auth/me"');
    const tours = /\/\^(.+)\$\/\.test\(/.exec(VITE)![1]!;
    expect(new RegExp(`^${tours}$`).test("/api/auth/me/")).toBe(false);
  });
});
