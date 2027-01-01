// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Checks with the real service worker that client state belongs to the
// signed-in account (FR-P6): what it stored carries the account's id and is
// cleared when the account changes, a late answer isn't stored after that, also
// with two tabs or a restarted worker, and the same person still has the
// session and tours offline. Also that a deleted account leaves nothing behind
// when the page is gone before the answer, that sharing a file needs sign-in
// (FR-I21), what the end of a session shows (FR-P7), that a stop marked as
// found offline survives closing the app and is sent once (FR-W8), and that a
// tour's saved map is there offline until the account signs out (FR-W9).
// Run after `pnpm --filter @gctp/web build`:
// `pnpm --filter @gctp/web check:pwa-account [folder for screenshots]`.
// Serves dist/ with a stub API to Chromium (skill frontend-pwa-offline: the
// service worker only runs in a production build).
import { createServer } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { chromium } from "@playwright/test";
import { partWater, serveMap } from "../e2e/map-server.mjs";

const dist = process.env.DIST ?? new URL("../dist", import.meta.url).pathname;
const shots = process.argv[2];
/** On a free port, so that two worktrees can run this at once. */
let BASE;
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

/** The one session; a browser is in it when its cookie says so. As on the real
 * server, an answer to the check of who is signed in never sets a cookie. */
let session = null;
const sidOf = (a) => `sid=${a.name}`;
/** Another account signs in, outside the pages that are open. */
async function signInElsewhere(context, a) {
  session = a;
  await context.addCookies([
    { name: "sid", value: a.name, url: BASE, httpOnly: true },
  ]);
}
/** Answers to the check of who is signed in that were made to wait, and sent. */
let slowChecksSent = 0;
/** The session ends when a request for this path arrives. */
let endsAt = null;
/** Per kind of request: how long the answer takes, "drop" for none,
 * "fail", or "once" to answer one and fail after that. */
let tours = 0;
let me = 0;
let down = false;
/** How the server ends a deletion. The session is over at once, except with a
 * 404: then the account was gone before, and its session was left. */
let deletion = 204;
/** Whether the server takes finds, the ones it was sent, and by whom. */
let takesFinds = false;
let findsSent = [];
/** A saved tour as the server counts it after those finds. */
const counted = (tour, a) => {
  const found = findsSent.includes(`POST ${a.caches[0].id} ${a.name}`);
  return {
    ...tour,
    foundCount: found ? 1 : 0,
    foundCacheIds: found ? [a.caches[0].id] : [],
    stillToFind: found ? 0 : 1,
  };
};

const types = {
  ".js": "text/javascript",
  ".css": "text/css",
  ".html": "text/html",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};
const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, "http://localhost");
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
  if (path === "/auth/logout") {
    session = null;
    res.setHeader("Set-Cookie", "sid=; Path=/; Max-Age=0");
    return res.writeHead(204).end();
  }
  const signsIn = path === "/auth/login" || path === "/auth/register";
  if (signsIn) {
    session = JSON.parse(body).email === ANNA.user.email ? ANNA : BEN;
    res.setHeader("Set-Cookie", `${sidOf(session)}; Path=/; HttpOnly`);
  }
  if (path === "/privacy/delete-account" && deletion === 404) {
    res.writeHead(404, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ message: "Account not found" }));
  }
  if (path === "/privacy/delete-account") {
    session = null;
    await new Promise((resolve) => setTimeout(resolve, 2500));
    return res.writeHead(deletion).end();
  }
  const findOf = /^\/caches\/(\d+)\/finds$/.exec(path)?.[1];
  if (findOf && !takesFinds) return res.writeHead(503).end();
  if (findOf) {
    findsSent.push(`${req.method} ${findOf} ${session?.name}`);
    return res.writeHead(204).end();
  }
  if (path === endsAt) session = endsAt = null;
  // The answer is for whoever is signed in when the request arrives.
  const a =
    session && (signsIn || req.headers.cookie === sidOf(session))
      ? session
      : null;
  // Only the answers the worker stores: with all of them slow, the browser has
  // no connection left for the sign-out.
  const wait = /^\/tours(\/[^/]+-[^/]+-[^/]+-[^/]+-[^/]+)?$/.test(path)
    ? tours
    : path.startsWith("/auth/me")
      ? me
      : 0;
  if (wait === "once") me = "fail";
  if (wait === "drop") return;
  if (wait === "fail") return res.destroy();
  if (wait > 0) {
    await new Promise((resolve) => setTimeout(resolve, wait));
    if (path.startsWith("/auth/me"))
      res.on("finish", () => (slowChecksSent += 1));
  }
  const send = (value, status = 200) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(value));
  };
  if (path === "/health") return send({ status: "ok" });
  if (!a) return send({ message: "no session" }, 401);
  if (path.startsWith("/auth/")) return send(a.user);
  if (path === "/caches") return send({ caches: a.caches, clustersHint: [] });
  if (path === "/tours") return send([counted(a.summary, a)]);
  if (path === `/tours/${a.summary.id}`) return send(counted(a.detail, a));
  return send({ message: "not in this check" }, 404);
});
await new Promise((resolve) => server.listen(0, resolve));
BASE = `http://localhost:${server.address().port}`;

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
/** Addresses under which tour answers are stored. */
const tourKeys = (page) =>
  page.evaluate(async () =>
    (await (await caches.open("saved-tours")).keys()).map((r) => r.url),
  );
/** What the worker keeps about when it stored what. */
const times = (page) =>
  page.evaluate(
    () =>
      new Promise((resolve) => {
        const open = indexedDB.open("workbox-expiration");
        open.onupgradeneeded = () => open.transaction.abort();
        open.onerror = () => resolve("[]");
        open.onsuccess = () => {
          const all = open.result
            .transaction("cache-entries")
            .objectStore("cache-entries")
            .getAll();
          all.onsuccess = () => {
            open.result.close();
            resolve(JSON.stringify(all.result));
          };
        };
      }),
  );
/** Stop the service worker; the next request starts it again. */
async function restartWorker(context, page) {
  const cdp = await context.newCDPSession(page);
  await cdp.send("ServiceWorker.enable");
  await cdp.send("ServiceWorker.stopAllWorkers");
  await cdp.detach();
}
/** The answer to a request for the tours, as text. */
const askTours = (page) =>
  page.evaluate(() =>
    fetch("/api/tours").then(
      (res) => res.text(),
      () => "no answer",
    ),
  );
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
/** Put a setting, a shared file and an unsent find there, for both accounts. */
const storeForAccounts = (page) =>
  page.evaluate(
    async (ids) => {
      const shared = await caches.open("shared-files");
      const db = await new Promise((resolve) => {
        const open = indexedDB.open("gctp-walk", 1);
        open.onupgradeneeded = () => open.result.createObjectStore("session");
        open.onsuccess = () => resolve(open.result);
      });
      const store = db
        .transaction("session", "readwrite")
        .objectStore("session");
      for (const id of ids) store.put(true, ["find", id, 5]);
      db.close();
      for (const id of ids) {
        localStorage.setItem(`gctp:account:${id}:planner-settings`, "{}");
        const headers = {
          "X-Gctp-Account": id,
          "X-Gctp-Shared-At": String(Date.now()),
        };
        await shared.put(
          `/_shared/${id}/0/a.gpx`,
          new Response("", { headers }),
        );
      }
    },
    [ANNA.user.id, BEN.user.id],
  );
/** Which of those are still there for an account. */
const keptFor = (page, a) =>
  page.evaluate(async (id) => {
    const finds = await new Promise((resolve) => {
      const open = indexedDB.open("gctp-walk", 1);
      open.onsuccess = () => {
        const all = open.result
          .transaction("session")
          .objectStore("session")
          .getAllKeys();
        all.onsuccess = () => {
          open.result.close();
          resolve(all.result);
        };
      };
    });
    const kept = [];
    if (Object.keys(localStorage).some((k) => k.includes(id)))
      kept.push("settings");
    if (await caches.match(`/_shared/${id}/0/a.gpx`)) kept.push("shared");
    if (JSON.stringify(finds).includes(id)) kept.push("find");
    return kept.join(" ");
  }, a.user.id);
async function askDeletion(page) {
  await page.goto(`${BASE}/account`);
  await page.getByRole("button", { name: /Delete my account/ }).click();
  await page.getByLabel(/Type your account email/).fill(ANNA.user.email);
  await page.locator(".privacy-section__delete button[type='submit']").click();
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
  const keys = await tourKeys(page);
  check(
    "every stored tour answer carries the account's id",
    keys.length > 0 &&
      keys.every((k) => k.endsWith(`?account=${ANNA.user.id}`)),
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
  await restartWorker(context, page);
  check(
    "offline: a restarted worker still has the tours",
    (await askTours(page)).includes("ANNAMARK"),
  );
  await page.evaluate(async () => {
    await caches.delete("account-epoch");
    await (
      await caches.open("saved-tours")
    ).put("/api/tours", new Response("ANNAMARK, stored without an account"));
  });
  check(
    "offline: without an account nothing is served",
    (await askTours(page)) === "no answer",
  );
  await context.close();
}

// A stop marked as found without a connection (FR-W8): it survives closing the
// app, and is sent once, also with two tabs open. So is a find that an older
// version of the app left behind (cache 5); another account's stays.
/** Tap the tour's only stop, where the stored view of the map puts it. The map
 * may still be zooming to the tour, so a tap that finds nothing is repeated. */
async function tapStop(page, a) {
  const popup = page.locator(".maplibregl-popup");
  for (let i = 0; i < 10 && (await popup.count()) === 0; i++) {
    await wait(1000);
    const { center, zoom } = await page.evaluate(
      (id) => JSON.parse(localStorage.getItem(`gctp:account:${id}:viewport`)),
      a.user.id,
    );
    const box = await page.locator(".maplibregl-canvas").boundingBox();
    const world = 512 * 2 ** zoom;
    const north = (lat) =>
      Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / (2 * Math.PI);
    const [lng, lat] = a.caches[0].location.coordinates;
    await page.mouse.click(
      box.x + box.width / 2 + ((lng - center[0]) / 360) * world,
      box.y + box.height / 2 - (north(lat) - north(center[1])) * world,
    );
    await wait(300);
  }
  await popup.getByText(a.caches[0].code).first().waitFor();
  return popup;
}
for (const size of ["desktop", "phone"]) {
  const { context, page } = await start(size);
  await storeForAccounts(page);
  // A shared file would open its review over the map.
  await page.evaluate(() => caches.delete("shared-files"));
  const find = `POST ${ANNA.caches[0].id} ${ANNA.name}`;
  const note = page.getByText("1 change not sent yet.", { exact: true });
  const offline = async (isOffline) => {
    down = isOffline;
    await context.setOffline(isOffline);
  };
  findsSent = [];
  await offline(true);
  await page.getByText("You’re offline.").waitFor();
  const popup = await tapStop(page, ANNA);
  await popup.getByRole("button", { name: "Mark as found" }).click();
  await popup.getByText("Not sent yet.", { exact: true }).waitFor();
  check(
    `${size}, marked offline: the tour says so`,
    (await note.count()) === 1,
  );
  await shoot(page, `${size}-find-waits`);

  // Without the parts of the map that the browser still had: a plain one.
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.clearBrowserCache");
  await page.close();
  const again = await context.newPage();
  again.setDefaultTimeout(20_000);
  await again.goto(BASE);
  await again.getByText("1 change not sent yet.", { exact: true }).waitFor();
  // Sooner than the count of failed checks (FR-W4) would say it.
  check(
    `${size}, reopened offline: it says so straight away`,
    await again
      .getByText("You’re offline.")
      .waitFor({ timeout: 3_000 })
      .then(
        () => true,
        () => false,
      ),
  );
  await wait(2000);
  await shoot(again, `${size}-find-waits-map`);
  const kept = await tapStop(again, ANNA);
  check(
    `${size}, reopened offline: the map has the stop, and it is still found`,
    (await kept.getByRole("button", { name: "Unmark as found" }).count()) === 1,
  );
  await shoot(again, `${size}-find-waits-reopened`);

  const other = await context.newPage();
  other.setDefaultTimeout(20_000);
  await other.goto(`${BASE}/tours`);
  await other.getByText("ANNAMARK tour").waitFor();
  takesFinds = true;
  await offline(false);
  await again
    .getByText("1 change not sent yet.", { exact: true })
    .waitFor({ state: "hidden" });
  await wait(2000);
  check(
    `${size}, online again: both finds are sent once, the other account's isn't`,
    [...findsSent].sort().join() === ["POST 5 ANNAMARK", find].sort().join(),
  );
  check(
    `${size}, online again: nothing is left to send`,
    (await keptFor(again, ANNA)) === "settings" &&
      (await keptFor(again, BEN)) === "settings find",
  );
  await shoot(other, `${size}-find-sent-my-tours`);
  takesFinds = false;
  findsSent = [];
  await context.close();
}

// A tour's saved map (FR-W9): there after the app was closed and opened again
// without a connection, with its symbols, and gone after signing out.
for (const size of ["desktop", "phone"]) {
  const { context, page } = await start(size);
  await serveMap(context);
  const maps = (p) =>
    p.evaluate(async () => {
      const db = await new Promise((resolve) => {
        const open = indexedDB.open("gctp-maps", 1);
        open.onsuccess = () => resolve(open.result);
      });
      const count = db.transaction("maps").objectStore("maps").count();
      await new Promise((resolve) => (count.onsuccess = resolve));
      db.close();
      return count.result;
    });
  await page.getByRole("button", { name: "Save map offline" }).click();
  await page.getByText(/^Offline map ·/).waitFor();
  await shoot(page, `${size}-map-saved`);
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.clearBrowserCache");
  await page.close();

  down = true;
  await context.setOffline(true);
  const again = await context.newPage();
  again.setDefaultTimeout(20_000);
  const missing = [];
  again.on("requestfailed", (r) => {
    if (r.url().startsWith(`${BASE}/map-symbols/`)) missing.push(r.url());
  });
  let symbols = 0;
  again.on("requestfinished", (r) => {
    if (r.url().startsWith(`${BASE}/map-symbols/`)) symbols += 1;
  });
  await again.goto(BASE);
  await again.getByText("Offline map, less detail").waitFor();
  let water = 0;
  for (let i = 0; i < 100 && water < 0.7; i++) {
    await wait(100);
    water = await partWater(again);
  }
  check(`${size}, reopened offline: the saved map is drawn`, water >= 0.7);
  check(
    `${size}, reopened offline: with its symbols`,
    symbols === 2 && missing.length === 0,
  );
  await shoot(again, `${size}-map-offline`);

  down = false;
  await context.setOffline(false);
  await again.getByText(/^Offline map ·/).waitFor();
  check(`${size}, online again: the usual map`, (await partWater(again)) === 0);
  await signOut(again, size);
  await wait(500);
  check(`${size}, signed out: no map is left`, (await maps(again)) === 0);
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
    !(await stored(page)).includes("ANNAMARK") &&
      !(await times(page)).includes(ANNA.user.id),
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

// Two tabs: one waits for an answer while the account changes in the other.
for (const restart of [false, true]) {
  const how = restart ? ", worker restarted" : "";
  const { context, page } = await start("desktop");
  const other = await context.newPage();
  await other.goto(`${BASE}/privacy`);
  tours = SLOW_MS;
  await other.evaluate(() => {
    void fetch("/api/tours").catch(() => {});
  });
  await wait(300);
  await signOut(page, "desktop");
  if (restart) await restartWorker(context, page);
  await page.locator('a[href="/register"]:visible').first().click();
  await signUp(page, BEN);
  await wait(SLOW_MS + 2000);
  check(
    `two tabs${how}: the first account's slow answer isn't stored`,
    !(await stored(page)).includes("ANNAMARK"),
  );
  if (restart) await restartWorker(context, page);
  tours = 0;
  await askTours(page);
  await wait(500);
  down = true;
  const kept = await askTours(other);
  check(
    `two tabs${how}: offline, both have the second account's tours`,
    kept.includes("BENMARK") && !kept.includes("ANNAMARK"),
  );
  await context.close();
}

// Two tabs: one can't check who is signed in, and works as the last user.
{
  const { context, page } = await start("desktop");
  me = "fail";
  await page.evaluate(() => caches.delete("auth-me"));
  await page.reload();
  await toMyTours(page);
  await page.getByText("ANNAMARK tour").waitFor();
  // The second account arrives in the other tab, which does get an answer.
  await signInElsewhere(context, BEN);
  me = "once";
  const other = await context.newPage();
  await other.goto(BASE);
  await other.getByText(BEN.name, { exact: true }).waitFor();
  await page.getByText(ANNA.name, { exact: true }).waitFor({ state: "hidden" });
  await wait(1000);
  check(
    "two tabs, check fails: the first tab lets go of the first account",
    !(await showedWithin(page, "ANNAMARK", 3000)),
  );
  if (!page.url().endsWith("/tours")) await toMyTours(page);
  await wait(2000);
  const shown = await text(page);
  check(
    "two tabs, check fails: My tours there is the second account's",
    shown.includes("BENMARK tour") && !shown.includes("ANNAMARK"),
  );
  await context.close();
}

// Another session while the check is slow, or gets no answer for a while.
for (const answers of [6000, "drop"]) {
  const how = answers === "drop" ? "no answer" : "slow answer";
  const { context, page } = await start("desktop");
  await page.reload();
  await page.getByText(ANNA.name, { exact: true }).waitFor();
  await page.waitForFunction(async () => {
    const cache = await caches.open("auth-me");
    return (await cache.keys()).length > 0;
  });
  await signInElsewhere(context, BEN);
  me = answers;
  await page.reload();
  await page.getByText(ANNA.name, { exact: true }).waitFor();
  check(`${how}: opens as the last user`, true);
  me = answers === "drop" ? 0 : answers;
  const switched = await page
    .getByText(BEN.name, { exact: true })
    .waitFor({ timeout: 25_000 })
    .then(
      () => true,
      () => false,
    );
  check(
    `${how}: becomes the signed-in account by itself`,
    switched && !(await showedWithin(page, "ANNAMARK", 1000)),
  );
  await context.close();
}

// The page is gone before the server's answer to a deletion.
for (const [status, how] of [
  [204, "reload"],
  [204, "tab closed"],
  [500, "reload"],
]) {
  const { context, page } = await start("desktop");
  deletion = status;
  await storeForAccounts(page);
  await askDeletion(page);
  await wait(500);
  let next = page;
  if (how === "reload") await page.reload();
  else {
    next = await context.newPage();
    await page.close();
    await next.goto(BASE);
  }
  // To the server the session is over, so the shared file goes (FR-I21).
  await next.waitForURL(/\/(welcome|login\?share=again)$/);
  await wait(3500);
  // The answer has arrived; the next visit acts on it.
  await next.reload();
  await wait(1500);
  const anna = await keptFor(next, ANNA);
  const what = `deletion ${status === 204 ? "done" : "failed"}, ${how}`;
  if (status === 204) check(`${what}: nothing of it stays`, anna === "");
  else
    check(
      `${what}: its settings and find stay, its shared file doesn't`,
      anna === "settings find",
    );
  check(
    `${what}: the other account keeps its settings and find`,
    (await keptFor(next, BEN)) === "settings find",
  );
  await context.close();
}

// The account was gone before; only its session was left.
{
  const { context, page } = await start("desktop");
  deletion = 404;
  await storeForAccounts(page);
  await askDeletion(page);
  await wait(3000);
  check(
    "account gone before: the page says so, and keeps saying it",
    await page.getByText("This account no longer exists").isVisible(),
  );
  await page.reload();
  await page.waitForURL(/\/welcome$/);
  await wait(1500);
  check(
    "account gone before: nothing of it stays, and it is signed out",
    (await keptFor(page, ANNA)) === "" && session === null,
  );
  check(
    "account gone before: the other account keeps its settings and find",
    (await keptFor(page, BEN)) === "settings find",
  );
  await context.close();
}

// Sharing a file needs sign-in (FR-I21).
/** Share a file like the system does: a form POST that opens a page. */
async function share(page) {
  const opened = page.waitForNavigation({ waitUntil: "load" });
  await page.evaluate(() => {
    const form = document.createElement("form");
    form.method = "POST";
    form.action = "/share-target";
    form.enctype = "multipart/form-data";
    const input = document.createElement("input");
    input.type = "file";
    input.name = "files";
    const files = new DataTransfer();
    files.items.add(new File(["<gpx/>"], "shared.gpx"));
    input.files = files.files;
    form.append(input);
    document.body.append(form);
    form.submit();
  });
  await opened;
}
const sharedFiles = (page) =>
  page.evaluate(
    async () => (await (await caches.open("shared-files")).keys()).length,
  );
/** The sign-in page with the message, and no file kept. */
async function checkShareAgain(page, what) {
  await page
    .getByText("Sign in, then share the file again.", { exact: true })
    .waitFor()
    .catch(() => {});
  check(
    `${what}: the sign-in page asks to share again`,
    new URL(page.url()).pathname === "/login" &&
      (await text(page)).includes("Sign in, then share the file again."),
  );
  check(`${what}: the file isn't kept`, (await sharedFiles(page)) === 0);
}
/** The planner without a dialog or the message. */
async function checkPlainPlanner(page, what) {
  await wait(1500);
  check(
    `${what}: the map, without a dialog or the message`,
    page.url() === `${BASE}/` &&
      (await page.locator(".maplibregl-canvas").count()) === 1 &&
      // On a phone the planner's own panel is a dialog too, but not a modal one.
      (await page.locator('[aria-modal="true"]').count()) === 0 &&
      !(await text(page)).includes("share the file again"),
  );
}
for (const size of ["desktop", "phone"]) {
  const { context, page } = await start(size);
  const review = page.getByRole("dialog", { name: "Import shared files" });
  const reviewed = async (what) => {
    await review.waitFor().catch(() => {});
    check(`${size}, ${what}: the review opens`, await review.isVisible());
  };
  await share(page);
  await reviewed("signed in");
  await page.reload();
  await reviewed("signed in, reloaded");
  await review.getByRole("button", { name: "Cancel" }).click();
  await review.waitFor({ state: "hidden" });

  down = true;
  await share(page);
  await reviewed("offline as the last user");
  down = false;
  await review.getByRole("button", { name: "Cancel" }).click();
  await review.waitFor({ state: "hidden" });

  await signOut(page, size);
  await share(page);
  await checkShareAgain(page, `${size}, signed out`);
  await shoot(page, `${size}-share-again`);
  await share(page);
  await checkShareAgain(page, `${size}, signed out, twice`);
  await page.reload();
  await checkShareAgain(page, `${size}, signed out, reloaded`);
  await fill(page, ANNA);
  await checkPlainPlanner(page, `${size}, signed in after that`);
  await page.goBack();
  await checkPlainPlanner(page, `${size}, going back after that`);

  // The page still knows the account; only the server knows that it is over.
  session = null;
  await share(page);
  await checkShareAgain(page, `${size}, expired session`);
  await fill(page, BEN);
  await checkPlainPlanner(page, `${size}, another account after that`);

  // A file waits for its review, and the app opens on another page.
  await share(page);
  await reviewed("the next account's own file");
  session = null;
  await page.goto(`${BASE}/tours`);
  await checkShareAgain(page, `${size}, expired session, at My tours`);
  await fill(page, BEN);

  // A slow server: the stored answer opens the planner, until the server says
  // that the session is over.
  await page.reload();
  await checkPlainPlanner(page, `${size}, reloaded`);
  session = null;
  me = 6000;
  await share(page);
  await checkShareAgain(page, `${size}, expired session, slow server`);
  await context.close();
}

// A session that ended says so on the sign-in page (FR-P7).
const ENDED = "You've been signed out. Sign in to continue.";
for (const size of ["desktop", "phone"]) {
  const { context, page } = await start(size);
  const line = page.getByText(ENDED, { exact: true });
  // Only My Tours asks for this, so not before the click.
  endsAt = `/tours/${ANNA.summary.id}`;
  await page.locator('a[href="/tours"]:visible').first().click();
  await line.waitFor().catch(() => {});
  check(`${size}, session ended: the line`, await line.isVisible());
  await shoot(page, `${size}-session-ended`);
  await fill(page, ANNA);
  await checkPlainPlanner(page, `${size}, signed in after that`);

  down = true;
  await page.reload();
  await page.locator(".maplibregl-canvas").waitFor();
  await wait(2000);
  check(
    `${size}, offline: the map, nobody is signed out`,
    page.url() === `${BASE}/` && (await line.count()) === 0,
  );
  down = false;

  session = null;
  await page.goto(BASE);
  await line.waitFor().catch(() => {});
  check(`${size}, ended while closed: the line`, await line.isVisible());
  await fill(page, ANNA);
  await signOut(page, size);
  await wait(1500);
  check(
    `${size}, signed out: the welcome page without the line`,
    page.url() === `${BASE}/welcome` && (await line.count()) === 0,
  );
  await context.close();
}

// A slow answer to the check of who is signed in, which arrives after another
// account signed in, changes nothing for that account.
{
  const { context, page } = await start("desktop");
  const other = await context.newPage();
  other.setDefaultTimeout(20_000);
  await other.goto(BASE);
  await other.getByText(ANNA.name, { exact: true }).waitFor();
  await wait(1000);
  me = SLOW_MS;
  slowChecksSent = 0;
  await page.evaluate(() =>
    window.dispatchEvent(
      new PageTransitionEvent("pageshow", { persisted: true }),
    ),
  );
  await wait(500);
  me = 0;
  await signOut(other, "desktop");
  await other.locator('a[href="/login"]:visible').first().click();
  await fill(other, BEN);
  const early = slowChecksSent === 0;
  for (let i = 0; i < 200 && slowChecksSent === 0; i++) await wait(50);
  await wait(200);
  const sid = (await context.cookies()).find((c) => c.name === "sid");
  check(
    "slow check, another account signed in: its cookie stays",
    early && slowChecksSent === 1 && sid?.value === BEN.name,
  );
  await toMyTours(other);
  await other.getByText("BENMARK tour").waitFor();
  check("slow check, another account signed in: it stays signed in", true);
  await context.close();
}

await browser.close();
server.closeAllConnections();
server.close();
console.log(failed === 0 ? "all passed" : `${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
