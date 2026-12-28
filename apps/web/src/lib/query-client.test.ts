// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import { MutationObserver, onlineManager } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { createQueryClient } from "./query-client.js";

afterEach(() => onlineManager.setOnline(true));

it("a delete without a connection fails at once, and isn't sent later", async () => {
  const send = vi.fn(() => Promise.reject(new TypeError("no connection")));
  const qc = createQueryClient();
  qc.mount();
  onlineManager.setOnline(false);
  const remove = new MutationObserver(qc, { mutationFn: send });
  void remove.mutate().catch(() => {});

  await vi.waitFor(() =>
    expect(remove.getCurrentResult()).toMatchObject({
      status: "error",
      isPaused: false,
    }),
  );
  onlineManager.setOnline(true);
  await qc.resumePausedMutations();
  expect(send).toHaveBeenCalledTimes(1);
  qc.unmount();
});
