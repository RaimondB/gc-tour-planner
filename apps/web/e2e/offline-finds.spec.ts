// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { writeFileSync } from "node:fs";
import type { Locator, Page, Route, TestInfo } from "@playwright/test";
import { expect, test } from "./account.js";
import { goOffline, goOnline, knowsConnection } from "./connection.js";
import { importBeforeOpening } from "./import-files.js";
import {
  closeCacheWindow,
  expectMapCredit,
  expectTourDrawn,
  foundOnMap,
  look,
  openCacheWindow,
} from "./map-markers.js";
import { apiOutsidePage } from "./saved-tours.js";
import { storeBeforeOpening } from "./stored-settings.js";
import {
  auditScreen,
  axeFindings,
  knownIssue,
  touchFindings,
} from "./ux-audit.js";

/**
 * Marking caches as found without a connection (FR-W8): on screen at once, sent
 * by itself later. The rules around sending are in `find-list.test.ts`; the
 * same in a production build is in `check:pwa-account`.
 *
 * Runs against the dev stack with `VITE_E2E=1`.
 */

const TOUR = "E2E offline finds";
const MIDDLE: [number, number] = [5.302, 52.201];
const AT: Record<string, [number, number]> = {
  GCOFF01: [5.3, 52.2],
  GCOFF02: [5.304, 52.2],
  GCOFF03: [5.304, 52.202],
  GCOFF04: [5.3, 52.202],
};
const CODES = Object.keys(AT);
const TILES = "https://tile.openstreetmap.org/**";
const FONTS = "https://demotiles.maplibre.org/font/**";

const gpx = () => `<?xml version="1.0" encoding="utf-8"?>
<gpx xmlns="http://www.topografix.com/GPX/1/0"
     xmlns:groundspeak="http://www.groundspeak.com/cache/1/0/1">
  <name>GCTP offline finds</name>
  <time>${new Date().toISOString()}</time>${CODES.map(
    (code, i) => `
  <wpt lat="${AT[code]![1]}" lon="${AT[code]![0]}">
    <name>${code}</name>
    <groundspeak:cache id="${930 + i}" available="True" archived="False">
      <groundspeak:name>Offline find ${i + 1}</groundspeak:name>
      <groundspeak:type>Traditional Cache</groundspeak:type>
      <groundspeak:difficulty>1.5</groundspeak:difficulty>
      <groundspeak:terrain>2</groundspeak:terrain>
    </groundspeak:cache>
  </wpt>`,
  ).join("")}
</gpx>`;

const stillToFind = (page: Page) => page.locator(".tour-find-status");
const waitingNote = (page: Page) => page.locator(".not-sent-note");

/** Every send of a find by the page or another tab, as "POST 12". */
function sends(page: Page): string[] {
  const seen: string[] = [];
  page.context().on("request", (r) => {
    const id = /\/api\/caches\/(\d+)\/finds$/.exec(r.url())?.[1];
    if (id) seen.push(`${r.method()} ${id}`);
  });
  return seen;
}

async function cacheIds(page: Page): Promise<Map<string, number>> {
  const { caches } = await apiOutsidePage<{
    caches: { id: number; code: string }[];
  }>(page, `/caches?lng=${MIDDLE[0]}&lat=${MIDDLE[1]}&radiusM=1000`);
  return new Map(caches.map((c) => [c.code, c.id]));
}

/** Caches, and a saved tour along all of them. */
async function prepare(
  page: Page,
  info: TestInfo,
  hideFound: boolean,
): Promise<Map<string, number>> {
  const file = info.outputPath("offline-finds.gpx");
  writeFileSync(file, gpx());
  await importBeforeOpening(page, file);
  const ids = await cacheIds(page);
  const plan = await apiOutsidePage(page, "/tours/plan", "POST", {
    cacheIds: CODES.map((c) => ids.get(c)!),
    timePerCacheMinutes: 3,
  });
  await apiOutsidePage(page, "/tours", "POST", { name: TOUR, plan });
  // The background fails late, as on a phone without a connection: after the
  // zoom to the tour. The stops must be drawn all the same.
  await page.route(TILES, async (r) => {
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    await r.abort().catch(() => {});
  });
  await storeBeforeOpening(page, {
    "planner-settings": {
      version: 2,
      center: MIDDLE,
      profile: {
        filters: { excludeFound: hideFound, excludeSavedTourCaches: false },
        advanced: { minClusterSize: 2 },
      },
    },
  });
  await page.addInitScript(() =>
    localStorage.setItem("gctp:ui:sheet-snap", JSON.stringify("peek")),
  );
  return ids;
}

/** The opened tour is on the map, with its stops in view. */
async function tourShown(page: Page): Promise<void> {
  await expect
    .poll(async () => Object.keys(await foundOnMap(page, "stops")).sort(), {
      timeout: 20_000,
    })
    .toEqual(CODES);
  await page.waitForFunction(() => !(window as any).__gctp.map.isMoving());
  await look(page, MIDDLE, 16);
}

async function openTour(page: Page): Promise<void> {
  await page.goto("/tours");
  await page
    .locator(".tours-list__item")
    .filter({ hasText: TOUR })
    .getByRole("button", { name: "Open" })
    .click({ timeout: 15_000 });
  await tourShown(page);
}

/** In the middle of the map, clear of the bars, the buttons and the panel. */
async function openWindowOf(page: Page, code: string): Promise<Locator> {
  await look(page, AT[code]!, 16);
  return openCacheWindow(page, code, AT[code]!);
}

const stopIsFound = (page: Page, code: string) =>
  expect.poll(async () => (await foundOnMap(page, "stops"))[code]);

for (const [size, hideFound, use] of [
  ["desktop", true, { viewport: { width: 1280, height: 800 } }],
  [
    "phone",
    false,
    { viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true },
  ],
] as const) {
  test.describe(`${size}, Hide found ${hideFound ? "on" : "off"}`, () => {
    test.use({ ...use, contextOptions: { reducedMotion: "reduce" } });

    test("a stop marked offline fades at once and is sent by itself once online", async ({
      page,
    }, info) => {
      test.setTimeout(90_000);
      const ids = await prepare(page, info, hideFound);
      await openTour(page);
      const sent = sends(page);
      await goOffline(page);
      await expect(page.locator(".offline-banner")).toContainText(
        "You’re offline. You can open your tours and mark finds, but not plan.",
      );

      await expectMapCredit(page);

      const popup = await openWindowOf(page, "GCOFF03");
      await expect(popup).toContainText("Details need a connection.");
      await popup.getByRole("button", { name: "Mark as found" }).click();
      await stopIsFound(page, "GCOFF03").toBe(1);
      await expect(popup).toContainText("Not sent yet.");
      await expect(stillToFind(page)).toContainText("3 of 4");
      await expect(waitingNote(page)).toHaveText("1 change not sent yet.");
      // By the distance and time, so without scrolling.
      await expect(waitingNote(page)).toBeInViewport({ ratio: 1 });
      expect(sent).toEqual([]);
      if (size === "desktop") {
        await auditScreen(page, "tour-offline-find-waits");
      } else {
        // Not the whole audit: the window's link and close button, and "Reset
        // to profile", were smaller than a finger before this.
        const { violations } = await axeFindings(page);
        expect(violations.filter((f) => !knownIssue(f))).toEqual([]);
        const small = await touchFindings(page);
        expect(
          small.filter((f) => f.element.includes("cache-popup__btn")),
        ).toEqual([]);
      }

      // The window stays open: it follows by itself.
      await goOnline(page);
      await expect.poll(() => sent).toEqual([`POST ${ids.get("GCOFF03")}`]);
      await expect(waitingNote(page)).toHaveText("");
      await expect(popup).not.toContainText("Not sent yet.");
      await expect(popup).toContainText("D 1.5 / T 2");
      await expect(
        popup.getByRole("button", { name: "Unmark as found" }),
      ).toBeEnabled();
      await expect(stillToFind(page)).toContainText("3 of 4");
      expect(sent).toHaveLength(1);
      await page.goto("/tours");
      await expect(
        page.locator(".tours-list__item").filter({ hasText: TOUR }),
      ).toContainText("3 of 4 still to find");
    });

    test("a find survives closing the app, and is sent once with two tabs open", async ({
      page,
    }, info) => {
      test.setTimeout(90_000);
      const ids = await prepare(page, info, hideFound);
      await openTour(page);
      const sent = sends(page);
      await goOffline(page);
      const popup = await openWindowOf(page, "GCOFF02");
      await popup.getByRole("button", { name: "Mark as found" }).click();
      await expect(popup).toContainText("Not sent yet.");

      await page.reload();
      await tourShown(page);
      await knowsConnection(page, false);
      await stopIsFound(page, "GCOFF02").toBe(1);
      await expect(waitingNote(page)).toHaveText("1 change not sent yet.");
      await expect(stillToFind(page)).toContainText("3 of 4");

      const other = await page.context().newPage();
      await other.goto("/tours");
      await page.context().unroute("**/api/**");
      await Promise.all([
        knowsConnection(page, true),
        knowsConnection(other, true),
      ]);
      await expect.poll(() => sent.length).toBeGreaterThan(0);
      await expect(waitingNote(page)).toHaveText("");
      await expect(
        other.locator(".tours-list__item").filter({ hasText: TOUR }),
      ).toContainText("3 of 4 still to find");
      expect(sent).toEqual([`POST ${ids.get("GCOFF02")}`]);
    });
  });
}

test.describe("the background of the map doesn't come", () => {
  test.use({ viewport: { width: 412, height: 915 } });

  for (const [how, answer] of [
    // A weak connection: no picture and no letters, and no error either.
    ["never answers, nor do its fonts", () => {}],
    // One after the other, the last one when nothing else asks for a drawing.
    [
      "fails bit by bit",
      async (r: Route, n: number) => {
        await new Promise((done) => setTimeout(done, 200 + n * 150));
        await r.abort().catch(() => {});
      },
    ],
  ] as const)
    test(`it ${how}: the route and the stops are drawn all the same`, async ({
      page,
    }, info) => {
      await prepare(page, info, false);
      let asked = 0;
      await page.route(TILES, (r) => answer(r, asked++));
      await page.route(FONTS, (r) => answer(r, 0));
      await page.goto("/tours");
      await page
        .locator(".tours-list__item")
        .filter({ hasText: TOUR })
        .getByRole("button", { name: "Open" })
        .click({ timeout: 15_000 });
      await expectTourDrawn(page, CODES.length, 20_000);
      expect(asked).toBeGreaterThan(0);
    });
});

test("the wrong stop, unmarked while offline, stays not found; an older find stays found", async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  const ids = await prepare(page, info, false);
  const older = ids.get("GCOFF01")!;
  await apiOutsidePage(page, `/caches/${older}/finds`, "POST");
  await openTour(page);
  const sent = sends(page);
  await goOffline(page);

  let popup = await openWindowOf(page, "GCOFF04");
  await popup.getByRole("button", { name: "Mark as found" }).click();
  await stopIsFound(page, "GCOFF04").toBe(1);
  await popup.getByRole("button", { name: "Unmark as found" }).click();
  await stopIsFound(page, "GCOFF04").toBe(0);
  await expect(popup).not.toContainText("Not sent yet.");
  await expect(waitingNote(page)).toHaveText("");
  await closeCacheWindow(popup);

  popup = await openWindowOf(page, "GCOFF01");
  await expect(popup).toContainText("Unmarking needs a connection.");
  await expect(
    popup.getByRole("button", { name: "Unmark as found" }),
  ).toBeDisabled();

  await goOnline(page);
  await expect(
    popup.getByRole("button", { name: "Unmark as found" }),
  ).toBeEnabled();
  await expect(popup).not.toContainText("Unmarking needs a connection.");
  await expect
    .poll(() => foundOnMap(page, "stops"))
    .toMatchObject({
      GCOFF01: 1,
      GCOFF04: 0,
    });
  expect(sent).toEqual([]);

  // Switching off under a keyboard user leaves them where they were.
  const unmark = popup.getByRole("button", { name: "Unmark as found" });
  await unmark.focus();
  await goOffline(page);
  await expect(unmark).toBeDisabled();
  await expect(unmark).toBeFocused();
  await expect(unmark).toHaveAccessibleDescription(
    "Unmarking needs a connection.",
  );
});

test("slow details appear, also when the cache is marked and unmarked meanwhile", async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  await prepare(page, info, false);
  await openTour(page);
  await page.route(/\/api\/caches\/\d+$/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 6_000));
    await route.continue().catch(() => {});
  });
  const sent = sends(page);
  const popup = await openWindowOf(page, "GCOFF03");
  await expect(popup).toContainText("Loading details…");
  await popup.getByRole("button", { name: "Mark as found" }).click();
  await expect.poll(() => sent.length).toBe(1);
  await popup.getByRole("button", { name: "Unmark as found" }).click();
  await expect.poll(() => sent.length).toBe(2);
  await expect(popup).toContainText("D 1.5 / T 2", { timeout: 20_000 });
  await expect(popup).not.toContainText("Details need a connection.");
});

test("online, but sending fails: the stop stays faded, and it is tried again every minute", async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  await prepare(page, info, true);
  await page.clock.install();
  await openTour(page);
  const sent = sends(page);
  let works = false;
  await page.route("**/api/caches/*/finds", (r) =>
    works ? r.continue() : r.fulfill({ status: 503, json: {} }),
  );
  const popup = await openWindowOf(page, "GCOFF03");
  await popup.getByRole("button", { name: "Mark as found" }).click();
  await expect(popup).toContainText("Not sent yet.");
  await expect(waitingNote(page)).toHaveText("1 change not sent yet.");
  await stopIsFound(page, "GCOFF03").toBe(1);
  expect(sent).toHaveLength(1);

  // A jump of a minute can also end the check of the connection, and coming
  // back sends too. Once a minute exactly is in `FindsProvider.test.tsx`.
  await page.clock.runFor(61_000);
  await expect.poll(() => sent.length).toBeGreaterThan(1);
  await expect(popup).toContainText("Not sent yet.");
  works = true;
  await page.clock.runFor(61_000);
  await expect(waitingNote(page)).toHaveText("");
  await stopIsFound(page, "GCOFF03").toBe(1);
  expect(new Set(sent).size).toBe(1);
});

test("marked in a drop too short to show as offline: sent as soon as the connection is back", async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  await prepare(page, info, false);
  await openTour(page);
  const popup = await openWindowOf(page, "GCOFF03");
  const down = /\/api\/(health|auth\/me|caches\/\d+\/finds)/;
  await page.route(down, (r) => r.abort());
  await popup.getByRole("button", { name: "Mark as found" }).click();
  await expect(waitingNote(page)).toHaveText("1 change not sent yet.");
  // The app checks now, and the check fails.
  const failedCheck = page.waitForEvent("requestfailed", (r) =>
    r.url().endsWith("/api/health"),
  );
  await page.evaluate(() => void window.dispatchEvent(new Event("offline")));
  await failedCheck;
  await page.unroute(down);
  // Well before the next try of every minute.
  await expect(waitingNote(page)).toHaveText("", { timeout: 15_000 });
  await expect(page.locator(".offline-banner")).toHaveCount(0);
  await stopIsFound(page, "GCOFF03").toBe(1);
});

for (const hideFound of [true, false])
  test(`with clusters shown and slow lists, Hide found ${hideFound ? "on" : "off"}: a marked cache never looks unfound again`, async ({
    page,
  }, info) => {
    test.setTimeout(90_000);
    await prepare(page, info, hideFound);
    await storeBeforeOpening(page, { "ui:active-step": '"clusters"' });
    await page.goto("/");
    await page
      .locator(".command-panel")
      .getByRole("button", { name: "Discover clusters" })
      .first()
      .click({ timeout: 15_000 });
    const cards = page.getByRole("option");
    await expect(cards).toHaveCount(1, { timeout: 30_000 });

    // From now on every list takes a while.
    let lists = 0;
    await page.route(/\/api\/caches(\?|\/by-ids)/, async (route) => {
      const res = await route.fetch();
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      await route.fulfill({ response: res }).catch(() => {});
      lists += 1;
    });
    const popup = await openWindowOf(page, "GCOFF03");
    await popup.getByRole("button", { name: "Mark as found" }).click();
    await expect
      .poll(async () => (await foundOnMap(page, "caches")).GCOFF03)
      .toBe(1);
    // Until the lists are back, and a little longer. Hidden then is fine.
    for (let after = 0; after < 10; after += lists > 0 ? 1 : 0) {
      expect((await foundOnMap(page, "caches")).GCOFF03 ?? 1).toBe(1);
      await page.waitForTimeout(100);
    }
    await expect(popup).not.toContainText("Not sent yet.");
    await expect(
      popup.getByRole("button", { name: "Unmark as found" }),
    ).toBeEnabled();
    await expect(cards).toHaveCount(1);
  });
