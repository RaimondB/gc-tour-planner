// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment node

import { MAX_CACHES_BY_IDS } from "@gctp/shared/caches";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WalkSession } from "./walk-session.js";

const fetchLiveUserId = vi.fn<() => Promise<string | null>>();
const listCachesByIds = vi.fn<(ids: number[]) => Promise<object>>();
vi.mock("../../lib/api.js", () => ({
  ApiError: class extends Error {},
  fetchLiveUserId: () => fetchLiveUserId(),
  listCachesByIds: (ids: number[]) => listCachesByIds(ids),
}));
const { isWalkOf } = await import("./walk-account.js");

afterEach(() => void vi.resetAllMocks());

const walkPast = (cacheIds: number[]) =>
  ({
    knownStops: Object.fromEntries(cacheIds.map((id) => [id, {}])),
  }) as unknown as WalkSession;

describe("the owner of a walk stored without an account", () => {
  it("is found also when the walk knows more caches than one question may name", async () => {
    fetchLiveUserId.mockResolvedValue("anna");
    // As the server does: too many ids are refused.
    listCachesByIds.mockImplementation(async (ids) => {
      if (ids.length > MAX_CACHES_BY_IDS) throw new Error("400");
      return { caches: ids.map((id) => ({ id })) };
    });
    const ids = Array.from({ length: MAX_CACHES_BY_IDS + 1 }, (_, i) => i + 1);
    expect(await isWalkOf("anna", walkPast(ids))).toBe(true);
  });

  it("isn't someone who signs in while the server answers for the one before", async () => {
    let signedIn = "anna";
    fetchLiveUserId.mockImplementation(async () => signedIn);
    listCachesByIds.mockImplementation(async () => {
      signedIn = "ben";
      return { caches: [{ id: 7 }] }; // Anna's
    });
    expect(await isWalkOf("ben", walkPast([7]))).toBe(false);
  });
});
