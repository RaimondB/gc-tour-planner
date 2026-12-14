// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * "Update available → Reload": activate the waiting service worker, then
 * reload once it controls the page.
 *
 * workbox-window only reloads when the page was already controlled at
 * registration (`isUpdate`). A page that loaded without a service worker (a
 * first visit, a hard refresh, the session-reconnect path that unregisters the
 * worker) is later claimed by it (clientsClaim), still counts as "not an
 * update", and the click activated the new worker without reloading — the
 * toast just stayed. So we reload on `controllerchange` ourselves.
 */
export async function reloadIntoUpdate(
  container: Pick<
    ServiceWorkerContainer,
    "getRegistration" | "addEventListener"
  >,
  skipWaiting: () => Promise<void>,
  reload: () => void,
): Promise<void> {
  const registration = await container.getRegistration();
  if (!registration?.waiting) {
    // Already activated (e.g. by another tab): the reload picks it up.
    reload();
    return;
  }
  container.addEventListener("controllerchange", () => reload(), {
    once: true,
  });
  await skipWaiting();
}
