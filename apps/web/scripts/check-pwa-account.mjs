// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Checks with the real service worker that client state belongs to the
// signed-in account (FR-P6): what it stored is cleared when the account
// changes, a late answer isn't stored after that, and the same person still
// has the session and tours offline.
// Run after `pnpm --filter @gctp/web build`:
// `pnpm --filter @gctp/web check:pwa-account [folder for screenshots]`.
// Serves dist/ with a stub API to Chromium (skill frontend-pwa-offline: the
// service worker only runs in a production build).
import { createServer } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { chromium } from "@playwright/test";

const dist = process.env.DIST ?? new URL("../dist", import.meta.url).pathname;
const shots = process.argv[2];
const PORT = 4311;
const BASE = `http://localhost:${PORT}`;
const SLOW_MS = 8000; // over the service worker's 5 s

const at = (dx) => ({ type: "Point", coordinates: [5.45 + dx, 52.24] });
const line = {
  type: "LineString",
  coordinates: [at(0), at(0.002), at(0)].map((p) => p.coordinates),
};
function account(n, name) {
  const id = `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
  const cache = {
    id: 990000 + n,
    code: `GC${name}`,
    type: "Traditional",
    name: `${name} cache`,
    location: at(0.002),
  };
  const summary = {
    id: `${String(n).repeat(8)}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`,
    name: `${name} tour`,
    totalMeters: 1000,
    totalSeconds: 900,
    cacheCount: 1,
    isShared: false,
    hasPreview: false,
    startPoint: at(0),
    createdAt: "2026-01-01T00:00:00.000Z",
    stillToFind: 1,
  };
  return {
    name,
    user: {
      id,
      email: `${name.toLowerCase()}@example.test`,
      displayName: name,
      isAdmin: false,
    },
    caches: [
      {
        ...cache,
        disabled: false,
        foundByMe: false,
        parkingPoints: [],
        requiresTool: false,
      },
    ],
    summary,
    detail: {
      ...summary,
      parkingPoint: at(0),
      plan: {
        orderedCacheIds: [cache.id],
        polyline: line,
        totals: { meters: 1000, seconds: 900, visitMinutes: 5 },
        parking: { type: "user", point: at(0), reason: "" },
        scoreBreakdown: {},
        caches: [cache],
      },
    },
  };
}
const ANNA = account(1, "ANNAMARK");
const BEN = account(2, "BENMARK");

let session = null;
/** Per kind of request: how long the answer takes, or "drop" for none. */
let tours = 0;
let me = 0;
let down = false;

const types = {
  ".js": "text/javascript",
  ".css": "text/css",
  ".html": "text/html",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};
const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, BASE);
  if (!pathname.startsWith("/api/")) {
    let file = join(dist, pathname);
    if (!existsSync(file) || statSync(file).isDirectory())
      file = join(dist, "index.html");
    res.writeHead(200, {
      "Content-Type": types[extname(file)] ?? "application/octet-stream",
      "Cache-Control": "no-cache",
    });
    return res.end(readFileSync(file));
  }
  if (down) return req.destroy();
  const path = pathname.slice(4);
  let body = "";
  for await (const chunk of req) body += chunk;
  if (path === "/auth/logout") session = null;
  if (path === "/auth/login" || path === "/auth/register")
    session = JSON.parse(body).email === ANNA.user.email ? ANNA : BEN;
  // The answer is for whoever is signed in when the request arrives.
  const a = session;
  const wait = path.startsWith("/tours")
    ? tours
    : path.startsWith("/auth/me")
      ? me
      : 0;
  if (wait === "drop") return req.destroy();
  if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
  const send = (value, status = 200) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(value));
  };
  if (path === "/health") return send({ status: "ok" });
  if (path === "/auth/logout") return send(null);
  if (!a) return send({ message: "no session" }, 401);
  if (path.startsWith("/auth/")) return send(a.user);
  if (path === "/caches") return send({ caches: a.caches, clustersHint: [] });
  if (path === "/tours") return send([a.summary]);
  if (path === `/tours/${a.summary.id}`) return send(a.detail);
  return send({ message: "not in this check" }, 404);
});
await new Promise((resolve) => server.listen(PORT, resolve));

const browser = await chromium.launch();
let failed = 0;
function check(what, ok) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${what}`);
  if (!ok) failed += 1;
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** All the service worker stored for an account, as text. */
const stored = (page) =>
  page.evaluate(async () => {
    let out = "";
    for (const name of ["auth-me", "saved-tours"]) {
      if (!(await caches.has(name))) continue;
      const cache = await caches.open(name);
      for (const req of await cache.keys())
        out += await (await cache.match(req)).text();
    }
    return out;
  });
const text = (page) => page.evaluate(() => document.body.innerText);
/** Did the page show `mark` at any moment in the next `ms`? */
async function showedWithin(page, mark, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if ((await text(page).catch(() => "")).includes(mark)) return true;
    await wait(100);
  }
  return false;
}
async function shoot(page, name) {
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`) });
}
async function toMyTours(page) {
  await page.locator('a[href="/tours"]:visible').first().click();
  await page.waitForURL(/\/tours$/);
}
async function fill(page, a) {
  await page.getByLabel("Email").fill(a.user.email);
  await page.getByLabel("Password").fill("a long passphrase 42");
  await page.locator('form button[type="submit"]').click();
  await page.waitForURL(`${BASE}/`);
}
async function signUp(page, a) {
  await page.getByLabel("Display name").fill(a.name);
  await fill(page, a);
}

/** Anna signs in, sees her tour, and has it opened. */
async function start(size) {
  session = null;
  tours = me = 0;
  down = false;
  const context = await browser.newContext(
    size === "phone"
      ? {
          viewport: { width: 390, height: 844 },
          isMobile: true,
          hasTouch: true,
        }
      : { viewport: { width: 1280, height: 800 } },
  );
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  await page.goto(`${BASE}/login`);
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => 0));
  await page.reload();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await fill(page, ANNA);
  await toMyTours(page);
  await page.getByText("ANNAMARK tour").waitFor();
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await page.waitForURL(`${BASE}/`);
  await wait(1500);
  return { context, page };
}
async function signOut(page, size) {
  if (size === "phone") {
    await page.getByRole("button", { name: "Menu" }).click();
    await page.locator("#header-menu").getByText("Sign out").click();
  } else await page.getByRole("button", { name: "Sign out" }).click();
  await page.waitForURL(/\/welcome$/);
}

// The same person, without a connection.
{
  const { context, page } = await start("desktop");
  await page.reload();
  await wait(2000);
  check(
    "the session and tours are stored",
    (await stored(page)).includes("ANNAMARK"),
  );
  down = true;
  await page.reload();
  await page.getByRole("heading", { name: "Planned loop" }).waitFor();
  check("offline: still signed in, with the tour open", true);
  const live = await page.evaluate(() =>
    fetch("/api/auth/me/").then(
      () => "answered",
      () => "no answer",
    ),
  );
  const kept = await page.evaluate(() =>
    fetch("/api/auth/me").then(
      () => "answered",
      () => "no answer",
    ),
  );
  check("offline: /auth/me/ has no stored answer", live === "no answer");
  check("offline: /auth/me has one", kept === "answered");
  await context.close();
}

// Signing out, then another account in a new tab.
for (const [size, answers] of [
  ["desktop", 0],
  ["desktop", SLOW_MS],
  ["phone", "drop"],
]) {
  const how =
    answers === 0 ? "normal" : answers === "drop" ? "no answers" : "slow";
  const at = `${size}, ${how}`;
  const { context, page } = await start(size);
  if (size === "phone") await page.reload();
  await shoot(page, `${size}-${answers}-1-first-account`);
  await signOut(page, size);
  await wait(500);
  await shoot(page, `${size}-${answers}-2-signed-out`);
  check(
    `${at}: nothing stored after sign-out`,
    !(await stored(page)).includes("ANNAMARK"),
  );

  down = true;
  const offline = await context.newPage();
  await offline.goto(`${BASE}/`);
  await offline.waitForURL(/\/welcome$/).catch(() => {});
  check(
    `${at}: reopened offline, nobody is signed in`,
    new URL(offline.url()).pathname === "/welcome" &&
      !(await text(offline)).includes("ANNAMARK"),
  );
  await offline.close();
  down = false;

  await page.close();
  const next = await context.newPage();
  next.setDefaultTimeout(20_000);
  await next.goto(`${BASE}/register`);
  tours = answers;
  await signUp(next, BEN);
  await wait(1500);
  await shoot(next, `${size}-${answers}-3-next-account`);
  await toMyTours(next);
  check(
    `${at}: the next account's My tours never shows the first's`,
    !(await showedWithin(next, "ANNAMARK", 10_000)),
  );
  await shoot(next, `${size}-${answers}-4-next-account-tours`);
  down = true;
  await next.reload();
  check(
    `${at}: nor after reopening offline`,
    !(await showedWithin(next, "ANNAMARK", 7_000)) &&
      !(await stored(next)).includes("ANNAMARK"),
  );
  await context.close();
}

// Answers on their way while the account ends.
{
  const { context, page } = await start("desktop");
  tours = me = 3000;
  await page.evaluate(() => {
    void fetch("/api/tours").catch(() => {});
    void fetch("/api/auth/me").catch(() => {});
  });
  await wait(300);
  await signOut(page, "desktop");
  await wait(5000);
  check(
    "late answers aren't stored",
    !(await stored(page)).includes("ANNAMARK"),
  );
  await context.close();
}

await browser.close();
server.close();
console.log(failed === 0 ? "all passed" : `${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
