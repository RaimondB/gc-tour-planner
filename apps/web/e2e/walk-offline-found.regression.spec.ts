// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { expect, test, type Page } from "@playwright/test";
import { importFiles } from "./import-files.js";

/**
 * Regression: a Found tapped offline during an ad-hoc walk was lost when the
 * walk ended before the phone was back online (FR-W6). Uses the browser's real
 * IndexedDB, which the unit tests replace.
 *
 * Offline here means that no API call gets through; the page itself still
 * loads, because the service worker is off in a dev build (ADR-0029).
 *
 * Runs against the dev stack with the dev-login bypass + `VITE_E2E=1`.
 */

const CODE = "GCWOF01";
const START: [number, number] = [5.45, 52.24];
const GPX = `<?xml version="1.0" encoding="utf-8"?>
<gpx xmlns="http://www.topografix.com/GPX/1/0"
     xmlns:groundspeak="http://www.groundspeak.com/cache/1/0/1">
  <name>GCTP walk offline found</name>
  <time>2026-01-01T00:00:00Z</time>
  <wpt lat="${START[1] + 0.002}" lon="${START[0]}">
    <name>${CODE}</name>
    <groundspeak:cache id="970" available="True" archived="False">
      <groundspeak:name>Walk offline found</groundspeak:name>
      <groundspeak:type>Traditional Cache</groundspeak:type>
    </groundspeak:cache>
  </wpt>
</gpx>`;

test.use({
  viewport: { width: 412, height: 915 },
  hasTouch: true,
  isMobile: true,
  permissions: ["geolocation"],
  geolocation: { longitude: START[0], latitude: START[1], accuracy: 5 },
});

async function setOnline(page: Page, online: boolean): Promise<void> {
  if (online) await page.context().unroute("**/api/**");
  else await page.context().route("**/api/**", (r) => r.abort());
  await probe(page);
}

/** Make the app check its connection now instead of within 20 s. */
async function probe(page: Page): Promise<void> {
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
}

async function snapTo(page: Page, snap: string): Promise<void> {
  const sheet = page.locator(".command-panel");
  for (let i = 0; i < 4; i++) {
    if ((await sheet.getAttribute("data-snap")) === snap) return;
    await sheet.locator(".command-panel__grip-toggle").tap();
    await page.waitForTimeout(250);
  }
  await expect(sheet).toHaveAttribute("data-snap", snap);
}

/** The cache as the server has it for this user. */
async function onServer(page: Page): Promise<{ id: number; found: boolean }> {
  const res = await page.request.get(
    `/api/caches?lng=${START[0]}&lat=${START[1]}&radiusM=1000`,
  );
  const { caches } = (await res.json()) as {
    caches: { id: number; code: string }[];
  };
  const { id } = caches.find((c) => c.code === CODE)!;
  const detail = (await (
    await page.request.get(`/api/caches/${id}`)
  ).json()) as {
    findSource: string | null;
  };
  return { id, found: detail.findSource !== null };
}

async function clearFind(page: Page): Promise<void> {
  const { id } = await onServer(page);
  const csrf = (await page.context().cookies()).find((c) => c.name === "csrf");
  const res = await page.request.delete(`/api/caches/${id}/finds`, {
    headers: csrf ? { "X-CSRF-Token": csrf.value } : {},
  });
  expect(res.ok()).toBe(true);
}

/** What the walk database holds: finds still to send, and the walk itself. */
async function walkRecords(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open("gctp-walk", 1);
        open.onupgradeneeded = () => open.result.createObjectStore("session");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const count = open.result
            .transaction("session")
            .objectStore("session")
            .count();
          count.onsuccess = () => {
            open.result.close();
            resolve(count.result);
          };
        };
      }),
  );
}

/** Start a walk here, go offline, tap Found and end the walk. */
async function foundOfflineThenEnd(page: Page): Promise<void> {
  await page.goto("/");
  await page.evaluate(() =>
    localStorage.setItem("gctp:ui:sheet-snap", JSON.stringify("peek")),
  );
  await page.reload();
  await expect(page.locator(".maplibregl-canvas")).toBeVisible({
    timeout: 15_000,
  });
  await importFiles(page, {
    name: "walk-offline-found.gpx",
    mimeType: "application/gpx+xml",
    buffer: Buffer.from(GPX),
  });
  await clearFind(page);

  await page.getByRole("button", { name: "Start an ad-hoc walk" }).tap();
  await snapTo(page, "full");
  await page.getByRole("button", { name: /^Start walk/ }).tap();
  const next = page.locator(".walk-next");
  await expect(next).toContainText(CODE, { timeout: 30_000 });

  await setOnline(page, false);
  await expect(page.locator(".walk-note")).toContainText("Offline");
  await next.getByRole("button", { name: "Found" }).tap();
  await expect(page.locator(".walk-log")).toContainText(CODE);
  page.once("dialog", (d) => void d.accept());
  await page.getByRole("button", { name: "End walk" }).tap();
  await expect(page.locator(".walk-peek")).toBeHidden();
  expect((await onServer(page)).found).toBe(false);
}

test("a Found tapped offline reaches the server after the walk was ended and the app reopened", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await foundOfflineThenEnd(page);

  // The read waits for the write that End started; a write takes a moment.
  expect(await walkRecords(page)).toBe(1);

  // Reopened while still offline: nothing sent, nothing lost.
  await page.reload();
  await expect(async () => {
    // StrictMode drops the first probe in a dev build; ask until one counts.
    await probe(page);
    await expect(page.locator(".offline-banner")).toBeVisible({ timeout: 500 });
  }).toPass({ timeout: 15_000 });
  expect(await walkRecords(page)).toBe(1);

  await setOnline(page, true);
  await expect
    .poll(async () => (await onServer(page)).found, { timeout: 15_000 })
    .toBe(true);
  await expect.poll(() => walkRecords(page)).toBe(0);
  await clearFind(page);
});

test("deleting the account also deletes finds still to send", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await foundOfflineThenEnd(page);
  await expect.poll(() => walkRecords(page)).toBe(1);

  // Every send fails, so the find is still waiting when the account goes. The
  // deletion itself is faked: the dev user has to stay.
  await page.route("**/api/caches/*/finds", (r) =>
    r.fulfill({ status: 503, json: {} }),
  );
  await page.route("**/api/privacy/delete-account", (r) =>
    r.fulfill({ status: 204, body: "" }),
  );
  await setOnline(page, true);
  await page.goto("/account");
  await page.getByRole("button", { name: "Delete my account…" }).click();
  await page
    .getByLabel("Type your account email to confirm")
    .fill("someone@example.org");
  expect(await walkRecords(page)).toBe(1);
  // The page is loaded afresh after a deletion.
  const loaded = page.waitForEvent("load");
  await page
    .getByRole("button", { name: "Delete my account permanently" })
    .click();
  await loaded;
  await expect(page).toHaveURL(/\/(welcome)?$/);
  expect(await walkRecords(page)).toBe(0);
});
