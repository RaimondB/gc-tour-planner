// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Makes the pictures of the welcome page again, eight for the page and one for
// a shared link, from the real planner:
//
//   pnpm --filter @gctp/web shoot:welcome [folder]
//
// Needs `pnpm dev` running in this checkout, and the internet for the maps and
// the font. Signs up an account of its own, imports the invented Pocket Query
// beside this file, does the steps of the page in the app, writes the pictures
// to src/features/landing/pictures/ (or the folder) and deletes the account.
// Time and position are fixed, so a second run gives the same pictures as long
// as the planner and the maps stay the same.
//
// Only invented caches: requests for Adventure Labs, which are real, are
// blocked, and it stops when the server or the screen has a cache that isn't in
// the file. LOOK AT EVERY PICTURE before a push: no check can read them.

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect, request } from "@playwright/test";

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const BASE = execFileSync(
  "bash",
  [here("../../../scripts/dev-slot.sh"), "url"],
  {
    encoding: "utf8",
  },
).trim();
const OUT = process.argv[2] ?? here("../src/features/landing/pictures");
const GPX = here("./shoot-welcome.gpx");

/** Position by code; the first ones in the file make the walk. */
const INVENTED = new Map(
  [
    ...readFileSync(GPX, "utf8").matchAll(
      /<wpt lat="([\d.]+)" lon="([\d.]+)">\s*<name>(GC\w+)</g,
    ),
  ].map(([, lat, lng, code]) => [code, [Number(lng), Number(lat)]]),
);
const WALK = [...INVENTED.values()].slice(0, 14);

/** A spring morning, the day after the Pocket Query was made. */
const NOW = new Date("2026-05-16T10:00:00+02:00");
const PARK = [4.829, 52.3122];
/** At the car park of the invented Pocket Query. */
const START = { longitude: 4.82125, latitude: 52.31156, accuracy: 5 };

const PHONE = { width: 390, height: 780 };
const COMPUTER = { width: 1280, height: 800 };
/** On a phone: the map between the step bar and the panel. */
const PHONE_MAP = { x: 0, y: 121, width: 390, height: 340 };
/** The app's first-choice font, which not every computer has. */
const FONT =
  "https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=block";

/** The caches seen that aren't invented. */
const strangers = new Set();
/** The new pictures: written when all of them are there. */
const pictures = new Map();

// ── The account ─────────────────────────────────────────────────────────────

const login = {
  email: `welcome-${randomBytes(8).toString("hex")}@example.test`,
  password: randomBytes(16).toString("hex"),
};
const api = await request.newContext({
  baseURL: BASE,
  // Sign-up is limited per address: this run gets its own.
  extraHTTPHeaders: { "CF-Connecting-IP": `shoot-${login.email}` },
});

async function call(method, path, data) {
  const { cookies } = await api.storageState();
  const csrf = cookies.find((c) => c.name === "csrf")?.value;
  const res = await api.fetch(`/api${path}`, {
    method,
    data,
    headers: csrf ? { "X-CSRF-Token": decodeURIComponent(csrf) } : {},
  });
  if (!res.ok())
    throw new Error(`${method} ${path}: ${res.status()} ${await res.text()}`);
  return res.status() === 204 ? null : res.json();
}

/** Give the new account a "Forest walk" profile of 2 h 30 min. */
async function prepareAccount() {
  const { id, email } = await call("GET", "/auth/me");
  // Without a session the dev stack answers as its dev user.
  if (email !== login.email)
    throw new Error("Not signed in as the new account");
  const { profiles } = await call("GET", "/route-profiles");
  const { name, settings } = profiles.find((p) => p.name === "Forest walk");
  const profile = await call("POST", "/route-profiles", {
    name,
    settings: {
      ...settings,
      budget: { ...settings.budget, durationMinutes: 150 },
    },
  });
  return { id, profile };
}

// ── Only invented caches ────────────────────────────────────────────────────

/** Every cache that the server sends. */
async function checkAnswer(res) {
  if (!res.url().includes("/api/")) return;
  const text = await res.text().catch(() => "");
  for (const [, code] of text.matchAll(/"code":"([^"]*)"/g))
    if (!INVENTED.has(code)) strangers.add(code);
}

/** Every cache on the map and in the texts. */
async function checkScreen(page) {
  const codes = await page.evaluate(async () => {
    const { map } = window.__gctp;
    const codes = new Set(
      document.body.innerText.match(/\b(GC|LC|LB)[0-9A-Z]{2,}\b/g),
    );
    codes.delete("GCTP");
    for (const id of Object.keys(map.getStyle().sources)) {
      const source = map.getSource(id);
      if (source.type !== "geojson") continue;
      for (const f of (await source.getData())?.features ?? [])
        if (f.properties?.code) codes.add(f.properties.code);
    }
    return [...codes];
  });
  for (const code of codes) if (!INVENTED.has(code)) strangers.add(code);
  if (strangers.size > 0)
    throw new Error(`Not an invented cache: ${[...strangers].join(", ")}`);
  if (codes.length === 0) throw new Error("No cache on the screen to check");
}

// ── The screen ──────────────────────────────────────────────────────────────

/** The app in a new window, signed in, at a step of the planner. */
async function open(browser, user, viewport, step, tweaks = {}) {
  const phone = viewport === PHONE;
  const context = await browser.newContext({
    baseURL: BASE,
    storageState: await api.storageState(),
    viewport,
    deviceScaleFactor: 2,
    hasTouch: phone,
    isMobile: phone,
    reducedMotion: "reduce",
    locale: "en-GB",
    timezoneId: "Europe/Amsterdam",
    permissions: ["geolocation"],
    geolocation: START,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  await page.clock.setFixedTime(NOW);
  await context.route("**/api/adventure-labs/**", (r) => r.abort());
  page.on("response", (res) => void checkAnswer(res));

  const mine = (name) => `gctp:account:${user.id}:${name}`;
  const items = {
    [mine("planner-settings")]: {
      version: 2,
      center: PARK,
      profileId: user.profile.id,
      profile: user.profile.settings,
      tweaks,
    },
    [mine("ui:active-step")]: step,
    "gctp:ui:sheet-snap": "peek",
  };
  await page.addInitScript((items) => {
    if (sessionStorage.getItem("prepared")) return;
    sessionStorage.setItem("prepared", "yes");
    for (const [key, value] of Object.entries(items))
      localStorage.setItem(key, JSON.stringify(value));
  }, items);
  await page.goto("/");
  await expect(page.locator(".maplibregl-canvas")).toBeVisible();
  // Before anything is measured: another font changes the size of the map.
  await page.addStyleTag({ url: FONT });
  await page.evaluate(() =>
    Promise.all(
      [400, 500, 600, 700].map((w) => document.fonts.load(`${w} 16px Inter`)),
    ),
  );
  return page;
}

/**
 * Bring the walk's caches, or other points, into a part of the screen. First it
 * waits until the map stands still for a second: the app zooms to a new tour
 * itself, a moment after the tour is there.
 */
async function frame(page, area, points = WALK) {
  await page.evaluate(
    async ([points, area]) => {
      const { map } = window.__gctp;
      await new Promise((done) => {
        let timer;
        const wait = () => {
          clearTimeout(timer);
          timer = setTimeout(() => {
            map.off("move", wait);
            done();
          }, 1_000);
        };
        map.on("move", wait);
        wait();
      });
      const box = map.getContainer().getBoundingClientRect();
      const [lng, lat] = [0, 1].map((i) => points.map((p) => p[i]));
      map.stop();
      map.fitBounds(
        [
          [Math.min(...lng), Math.min(...lat)],
          [Math.max(...lng), Math.max(...lat)],
        ],
        {
          animate: false,
          padding: {
            left: area.x - box.left,
            top: area.y - box.top,
            right: box.right - area.x - area.width,
            bottom: box.bottom - area.y - area.height,
          },
        },
      );
      window.movedSinceFrame = false;
      map.on("move", () => (window.movedSinceFrame = true));
    },
    [points, area],
  );
}

/**
 * Keep a part of the screen, `width` pixels wide, as sharp as fits in `maxKb`.
 * Chromium converts it, so no image library is needed.
 */
async function shoot(page, name, clip, width = 720, maxKb = 70, type = "webp") {
  await page.waitForFunction(() => {
    const map = window.__gctp?.map;
    return map?.loaded() && map.areTilesLoaded() && !map.isMoving();
  });
  await page.waitForTimeout(700); // the names on the map fade in
  await checkScreen(page);
  const png = await page.screenshot({ clip });
  if (await page.evaluate(() => window.movedSinceFrame))
    throw new Error(`${name}: the map moved after it was framed`);

  const converter = await page.context().newPage();
  const { data, height } = await converter.evaluate(
    async ([png, width, maxBytes, type]) => {
      const img = new Image();
      img.src = `data:image/png;base64,${png}`;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = Math.round((width * img.height) / img.width);
      const draw = canvas.getContext("2d");
      draw.imageSmoothingQuality = "high";
      draw.drawImage(img, 0, 0, canvas.width, canvas.height);
      for (let quality = 0.86; quality > 0.3; quality -= 0.04) {
        const data = canvas.toDataURL(`image/${type}`, quality).split(",")[1];
        if ((data.length * 3) / 4 < maxBytes)
          return { data, height: canvas.height };
      }
      throw new Error("Too large, also at the lowest quality");
    },
    [png.toString("base64"), width, maxKb * 1024, type],
  );
  await converter.close();
  const file = Buffer.from(data, "base64");
  pictures.set(`${name}.${type === "jpeg" ? "jpg" : type}`, file);
  console.log(
    `${name}: ${width} × ${height}, ${Math.round(file.length / 1024)} KB`,
  );
}

// ── The steps ───────────────────────────────────────────────────────────────

const panel = (page) => page.locator(".command-panel");

async function importCaches(page) {
  await page
    .getByRole("button", { name: /^Your caches/ })
    .filter({ visible: true })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: "Your caches" });
  await dialog.locator('input[type="file"]').setInputFiles(GPX);
  await expect(dialog.locator(".dropzone__success")).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();
}

async function pickFirstCluster(page) {
  await panel(page)
    .getByRole("button", { name: "Discover clusters" })
    .first()
    .click();
  await page.locator(".cluster-card__main").first().click();
}

async function planCluster(page) {
  await page.getByRole("button", { name: /^Plan cluster #/ }).click();
  await expect(
    page.getByRole("heading", { name: "Planned loop" }),
  ).toBeAttached();
}

async function findCaches(browser, user) {
  const page = await open(browser, user, COMPUTER, "caches", {
    radiusM: 5_000,
  });
  await importCaches(page);
  await shoot(page, "step-1", { x: 136, y: 134, width: 660, height: 575 });
  await page.context().close();
}

async function onComputer(browser, user) {
  const page = await open(browser, user, COMPUTER, "clusters");
  await pickFirstCluster(page);
  const settings = await page.locator(".profile-bar").boundingBox();
  await shoot(page, "plan", {
    x: settings.x - 6,
    y: settings.y - 16,
    width: 340,
    height: 255,
  });
  await planCluster(page);
  // The route goes further north than its caches.
  await frame(page, { x: 60, y: 215, width: 760, height: 430 });
  // Without the last strip, where the map has a box with its coordinates.
  await shoot(
    page,
    "hero-desktop",
    { ...COMPUTER, x: 0, y: 0, height: 708 },
    1280,
    110,
  );
  await forSharedLink(page);
  await page.context().close();
}

/**
 * The walk on the map alone, with the map's credit: other sites show it small.
 * jpeg, because not all of them read webp; under 300 KB, because some skip more.
 */
async function forSharedLink(page) {
  await page.addStyleTag({
    content: `
      .app-main * { visibility: hidden !important; }
      .maplibregl-canvas, .maplibregl-ctrl-attrib, .maplibregl-ctrl-attrib * {
        visibility: visible !important;
      }`,
  });
  const map = await page.locator(".maplibregl-canvas").boundingBox();
  const height = (map.width * 630) / 1200;
  const clip = { ...map, y: map.y + map.height - height, height };
  await frame(page, {
    x: clip.x + 60,
    y: clip.y + 70,
    width: clip.width - 120,
    height: height - 115,
  });
  await shoot(page, "share", clip, 1200, 290, "jpeg");
}

async function onPhone(browser, user) {
  const page = await open(browser, user, PHONE, "clusters");
  const clear = { x: 30, y: 145, width: 290, height: 290 };
  await pickFirstCluster(page);
  await frame(page, clear);
  await shoot(page, "step-2", PHONE_MAP);

  await planCluster(page);
  await frame(page, clear);
  await shoot(page, "step-3", PHONE_MAP);
  await frame(page, { x: 30, y: 145, width: 290, height: 360 });
  await shoot(page, "hero-phone", { ...PHONE, x: 0, y: 0 }, 620);

  await noSignal(page);
  await page.context().close();
}

/** Save the planned tour and its map, lose the connection, find four caches. */
async function noSignal(page) {
  page.once("dialog", (d) => void d.accept("Round the park"));
  await panel(page).getByRole("button", { name: "Save tour" }).first().click();
  await page.waitForURL("**/tours");
  await page.getByRole("button", { name: "Open", exact: true }).click();
  const row = page.locator(".saved-map");
  await row.getByRole("button", { name: "Save map offline" }).click();
  await expect(row).toContainText("Offline map ·", { timeout: 60_000 });

  await page.context().route("**/api/**", (r) => r.abort());
  await page.evaluate(() => void window.dispatchEvent(new Event("online")));
  // The app takes three failed checks, so about 10 seconds.
  await expect(page.locator(".offline-banner")).toBeVisible({
    timeout: 20_000,
  });

  const stops = await page.evaluate(async () => {
    const data = await window.__gctp.map.getSource("gctp-tour-stops").getData();
    return data.features
      .toSorted((a, b) => a.properties.order - b.properties.order)
      .map((f) => f.geometry.coordinates);
  });
  // The map's credit is full of links and grows when the saved map comes in.
  await page.addStyleTag({
    content:
      ".maplibregl-ctrl-attrib, .maplibregl-ctrl-attrib * { pointer-events: none !important; }",
  });
  for (const at of stops.slice(0, 4)) {
    const point = await page.evaluate(async (at) => {
      const { map } = window.__gctp;
      map.jumpTo({ center: at, zoom: 16.5 });
      const box = map.getCanvas().getBoundingClientRect();
      // Just above the map's credit, so that nothing lies over it.
      const credit = document.querySelector(".maplibregl-ctrl-attrib");
      const y = credit.getBoundingClientRect().top - box.y - 30;
      map.panBy([0, map.project(at).y - y], { animate: false });
      await new Promise((done) => map.once("idle", done));
      const p = map.project(at);
      return { x: box.x + p.x, y: box.y + p.y };
    }, at);
    await page.mouse.click(point.x, point.y);
    const popup = page.locator(".maplibregl-popup");
    await popup.getByRole("button", { name: "Mark as found" }).click();
    // Its close button can lie under the step bar.
    await popup
      .locator(".maplibregl-popup-close-button")
      .dispatchEvent("click");
    await expect(popup).toHaveCount(0);
  }
  const { y } = await page.locator(".offline-banner").boundingBox();
  // Between the step bar and the strip where the page puts the map's credit.
  await frame(page, { x: 40, y: y + 134, width: 280, height: 128 });
  await shoot(page, "offline", { x: 0, y, width: 390, height: 293 });
}

async function onTheWay(browser, user) {
  const page = await open(browser, user, PHONE, "caches");
  await page.getByRole("button", { name: "Start an ad-hoc walk" }).tap();
  const more = panel(page).locator(".command-panel__grip-toggle");
  await more.tap();
  await page.getByRole("button", { name: "2 h", exact: true }).click();
  await page.getByRole("button", { name: /^Start walk/ }).click();
  await expect(page.locator(".walk-next")).toContainText("GCDEMO");
  while ((await panel(page).getAttribute("data-snap")) !== "peek") {
    await more.tap();
    await page.waitForTimeout(300);
  }
  await page.waitForTimeout(1_000); // the panel takes its new height
  const { y } = await panel(page).boundingBox();
  // The visitor and the next cache, in the strip of map above the panel.
  const next = await page.locator(".walk-next").innerText();
  await frame(page, { x: 60, y: y - 112, width: 270, height: 40 }, [
    [START.longitude, START.latitude],
    INVENTED.get(next.match(/GCDEMO\d+/)[0]),
  ]);
  await shoot(page, "go-now", { x: 0, y: y - 135, width: 390, height: 293 });
  await page.context().close();
}

// ── All of it ───────────────────────────────────────────────────────────────

await call("POST", "/auth/register", { ...login, displayName: "Demo" });
try {
  const user = await prepareAccount();
  const browser = await chromium.launch();
  try {
    await findCaches(browser, user);
    await Promise.all([onComputer(browser, user), onTheWay(browser, user)]);
    // Last: a saved tour's caches are left out of the next plan.
    await onPhone(browser, user);
  } finally {
    await browser.close();
  }
  await mkdir(OUT, { recursive: true });
  for (const [name, file] of pictures) await writeFile(`${OUT}/${name}`, file);
  console.log(`Now look at every picture in ${OUT}`);
} finally {
  await call("POST", "/privacy/delete-account", login);
  await api.dispose();
}
