// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { AdventureLabs } from "@gctp/shared";
import { describe, expect, it } from "vitest";
import { AdventureLabsService } from "./adventure-labs.service.js";

/** The status of a finished job that returned `returnvalue`. */
function statusOf(returnvalue: object) {
  const queue = {
    getJob: async () => ({
      data: { ownerId: "u" },
      returnvalue,
      getState: async () => "completed",
    }),
  };
  const service = new AdventureLabsService(
    queue as never,
    { enabled: true } as never,
    {} as never,
  );
  return service.getSyncStatus("u", "1");
}

describe("AdventureLabsService.getSyncStatus", () => {
  const result = { importedCaches: 3, crossedOff: 0, requests: 2 };

  it("passes on why an update wasn't complete (FR-I25)", async () => {
    const status = await statusOf({
      ...result,
      complete: false,
      incompleteReason: "account_full",
    });
    expect(AdventureLabs.AdventureLabSyncStatus.parse(status)).toMatchObject({
      phase: "done",
      complete: false,
      incompleteReason: "account_full",
    });
  });

  it("knows no reason for a complete update, or for one from before the reason", async () => {
    for (const complete of [true, false])
      expect(await statusOf({ ...result, complete })).toMatchObject({
        complete,
        incompleteReason: null,
      });
  });
});
