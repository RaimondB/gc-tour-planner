// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it, vi } from "vitest";
import { reloadIntoUpdate } from "./reload-into-update.js";

function fakeContainer(waiting: boolean) {
  const target = new EventTarget();
  return {
    target,
    getRegistration: vi.fn(async () =>
      waiting
        ? ({ waiting: {} } as ServiceWorkerRegistration)
        : ({ waiting: null } as ServiceWorkerRegistration),
    ),
    addEventListener: target.addEventListener.bind(target),
  };
}

describe("reloadIntoUpdate", () => {
  it("reloads once the new worker takes control, whatever workbox thinks", async () => {
    const container = fakeContainer(true);
    const reload = vi.fn();
    const skipWaiting = vi.fn(async () => {
      container.target.dispatchEvent(new Event("controllerchange"));
    });
    await reloadIntoUpdate(container, skipWaiting, reload);
    expect(skipWaiting).toHaveBeenCalledOnce();
    expect(reload).toHaveBeenCalledOnce();
  });

  it("does not reload before the new worker controls the page", async () => {
    const container = fakeContainer(true);
    const reload = vi.fn();
    await reloadIntoUpdate(container, async () => {}, reload);
    expect(reload).not.toHaveBeenCalled();
  });

  it("just reloads when no update is waiting any more", async () => {
    const container = fakeContainer(false);
    const reload = vi.fn();
    const skipWaiting = vi.fn(async () => {});
    await reloadIntoUpdate(container, skipWaiting, reload);
    expect(skipWaiting).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledOnce();
  });
});
