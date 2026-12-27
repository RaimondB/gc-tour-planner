// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { AdventureLabSyncStatus } from "@gctp/shared/adventure-labs";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: string }) => <a href="/">{children}</a>,
}));

const { AdventureLabsSection } = await import("./AdventureLabsSection.js");

afterEach(cleanup);

/** What the section says after an update with this result. */
function saysAfter(result: object): string {
  render(
    <AdventureLabsSection
      area={{ center: [5, 52], radiusM: 1000 }}
      areaLabel="this search area"
      coverage={undefined}
      online
      sync={{
        start: () => {},
        running: false,
        startError: null,
        status: AdventureLabSyncStatus.parse({
          phase: "done",
          importedCaches: 12,
          crossedOff: 0,
          ...result,
        }),
      }}
    />,
  );
  return screen.getByRole("status").textContent ?? "";
}

describe("AdventureLabsSection — an update that isn't complete", () => {
  it("a full account: says that, and doesn't blame the area (FR-I25)", () => {
    expect(
      saysAfter({ complete: false, incompleteReason: "account_full" }),
    ).toBe(
      "Updated — 12 stage(s). Some new stages weren't added: an account can hold up to 100,000 caches.",
    );
  });

  it.each([{ incompleteReason: "area_not_reached" }, {}])(
    "an area that was too big: how to get the rest (%o)",
    (reason) => {
      const text = saysAfter({ complete: false, ...reason });
      expect(text).toMatch(/The area was too big to update in one go/);
      expect(text).not.toMatch(/100,000/);
    },
  );

  it("a complete update: neither", () => {
    expect(saysAfter({ complete: true })).toBe("Updated — 12 stage(s).");
  });
});
