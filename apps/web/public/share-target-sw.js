// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// FR-I21 / ADR-0042 — Web Share Target handler, pulled into the generated
// workbox SW via `workbox.importScripts` (vite.config.ts). Android delivers a
// share as a POST navigation to /share-target; we stage the files in Cache
// Storage and redirect to the app, which shows the review screen
// (lib/shared-files.ts reads the same cache + key layout). While nobody is
// signed in nothing is staged. Workbox's router
// never matches a POST, so this listener is the only one that answers it.
//
// Stable filename: nginx serves it `no-cache` (never `immutable`).

const SHARED_CACHE = "shared-files";

/** Who is signed in, from the page's mark (lib/account-epoch.ts); "" = nobody. */
async function signedInAccount() {
  const mark = await caches.match("/_account/epoch", {
    cacheName: "account-epoch",
  });
  return mark ? (await mark.text()).split(" ")[0] : "";
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "POST") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname !== "/share-target")
    return;
  event.respondWith(stageShare(req));
});

function backToApp(share) {
  const url = new URL("/", self.location.origin);
  url.searchParams.set("share", share);
  return Response.redirect(url.href, 303);
}

async function stageShare(req) {
  try {
    // Only for an account: signed out, nothing is stored, and the app asks to
    // sign in and share again.
    const account = await signedInAccount();
    if (!account) return backToApp("failed");
    const form = await req.formData();
    const files = form.getAll("files").filter((f) => typeof f !== "string");
    if (files.length === 0) return backToApp("empty");
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const cache = await caches.open(SHARED_CACHE);
    const sharedAt = String(Date.now());
    const keys = files.map(
      (f, i) =>
        `/_shared/${id}/${i}/${encodeURIComponent(f.name || `file-${i}`)}`,
    );
    await Promise.all(
      files.map((f, i) =>
        cache.put(
          keys[i],
          new Response(f, {
            headers: {
              "Content-Type": f.type || "application/octet-stream",
              "X-Gctp-Shared-At": sharedAt,
              "X-Gctp-Account": account,
            },
          }),
        ),
      ),
    );
    // The account may have ended meanwhile, after the page removed its files.
    if ((await signedInAccount()) !== account) {
      await Promise.all(keys.map((key) => cache.delete(key)));
      return backToApp("failed");
    }
    return backToApp(id);
  } catch {
    return backToApp("failed");
  }
}
