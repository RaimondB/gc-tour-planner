// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Checks the real service worker (repro of 2026-12-14): (1) /api/tours is
// fresh online and cached offline; (2) "Update available → Reload" reloads,
// also long after load, after a second deploy, with an update waiting, or on
// the page the service worker was first installed from.
// Run after `pnpm --filter @gctp/web build`: `pnpm --filter @gctp/web check:pwa`
// [waitBeforeUpdateMs] [single|twice|waiting-on-load|hard-refresh|first-visit].
// Serves dist/
// with a stub API and drives the real service worker in Chromium (skill
// frontend-pwa-offline: SW behaviour is only testable in a production build).
import { createServer } from "node:http";
import {
  cpSync,
  readFileSync,
  existsSync,
  appendFileSync,
  mkdtempSync,
} from "node:fs";
import { join, extname } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "@playwright/test";

const [waitArg, mode = "single"] = process.argv.slice(2);
const dist = new URL("../dist", import.meta.url).pathname;
const wait = Number(waitArg ?? 0);
const www = mkdtempSync(join(tmpdir(), "pwa-www-"));
cpSync(dist, www, { recursive: true });
let toursVersion = 1;
const types = {
  ".js": "text/javascript",
  ".css": "text/css",
  ".html": "text/html",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
};
const server = createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/api/tours") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify([{ version: toursVersion }]));
  }
  if (url.pathname === "/api/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end('{"status":"ok"}');
  }
  if (url.pathname.startsWith("/api/")) {
    res.writeHead(401, { "Content-Type": "application/json" });
    return res.end("{}");
  }
  let file = join(www, url.pathname);
  if (!existsSync(file) || url.pathname === "/") file = join(www, "index.html");
  res.writeHead(200, {
    "Content-Type": types[extname(file)] ?? "application/octet-stream",
    "Cache-Control": "no-cache",
  });
  res.end(readFileSync(file));
});
await new Promise((ok) => server.listen(4310, ok));

const browser = await chromium.launch();
const page = await browser.newPage();
await page.goto("http://localhost:4310/welcome");
await page.evaluate(() => navigator.serviceWorker.ready);
// first-visit: the page that installed the service worker is only claimed by
// it (clientsClaim) — it loaded uncontrolled, like a first visit, a hard
// refresh, or the session-reconnect path that unregisters the worker.
if (mode !== "first-visit") await page.reload();
await page.waitForFunction(() => !!navigator.serviceWorker.controller);
if (mode === "hard-refresh") {
  // Ctrl+Shift+R: the page loads past the service worker, uncontrolled.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.setBypassServiceWorker", { bypass: true });
  await page.reload();
  await cdp.send("Network.setBypassServiceWorker", { bypass: false });
  console.log(
    `hard refresh: controlled = ${await page.evaluate(() => !!navigator.serviceWorker.controller)}`,
  );
}
const t0 = Date.now();

// (1) Stale saved-tours list.
const get = () =>
  page.evaluate(
    async () => (await (await fetch("/api/tours")).json())[0].version,
  );
const first = await get();
toursVersion = 2;
const second = await get();
await page.context().setOffline(true);
const offline = await get().catch(() => null);
await page.context().setOffline(false);
console.log(
  `tours list offline: ${offline === null ? "FAILED" : `v${offline} from cache`}`,
);
console.log(
  `tours list: before change v${first}, after change v${second} → ${second === 2 ? "FRESH" : "STALE"}`,
);

// (2) Update → Reload on a page open for a while.
await new Promise((ok) =>
  setTimeout(ok, Math.max(0, wait - (Date.now() - t0))),
);
appendFileSync(join(www, "sw.js"), "\n// new deploy\n");
await page.evaluate(async () =>
  (await navigator.serviceWorker.getRegistration()).update(),
);
const reload = page.getByRole("button", { name: "Reload" });
try {
  await reload.waitFor({ timeout: 15000 });
} catch {
  console.log(
    "registration:",
    await page.evaluate(async () => {
      const r = await navigator.serviceWorker.getRegistration();
      return {
        active: r?.active?.state,
        waiting: r?.waiting?.state,
        installing: r?.installing?.state,
        controlled: !!navigator.serviceWorker.controller,
      };
    }),
  );
  console.log("update toast: NOT SHOWN");
  process.exit(2);
}
if (mode === "twice") {
  // A second deploy while the toast is showing.
  appendFileSync(join(www, "sw.js"), "\n// another deploy\n");
  await page.evaluate(async () =>
    (await navigator.serviceWorker.getRegistration()).update(),
  );
  await new Promise((ok) => setTimeout(ok, 3000));
  console.log("second deploy installed while the toast showed");
}
if (mode === "waiting-on-load") {
  // The tab is reloaded/restored while the new SW is already waiting.
  await page.reload();
  await reload.waitFor({ timeout: 15000 });
  console.log("toast shown again after a plain reload (update was waiting)");
}
await page.evaluate(() => {
  window.__beforeReload = true;
});
let loads = 0;
let toastAfterReload = false;
page.on("load", () => {
  loads++;
  void reload
    .isVisible()
    .then((v) => (toastAfterReload ||= v))
    .catch(() => {});
});
await reload.click();
let reloaded = false;
for (let i = 0; i < 20 && !reloaded; i++) {
  await new Promise((ok) => setTimeout(ok, 500));
  reloaded = await page
    .evaluate(() => !window.__beforeReload)
    .catch(() => false);
}
// Let a second (unwanted) reload or a returning toast show itself.
await new Promise((ok) => setTimeout(ok, 4000));
toastAfterReload ||= await reload.isVisible().catch(() => false);
console.log(
  `open ${Math.round((Date.now() - t0) / 1000)} s, Reload clicked → ${reloaded ? "RELOADED" : "NOTHING HAPPENED"}, page loads: ${loads}, toast after reload: ${toastAfterReload ? "YES" : "no"}`,
);
await browser.close();
server.close();
process.exit(
  second === 2 && offline === 2 && reloaded && loads === 1 && !toastAfterReload
    ? 0
    : 1,
);
