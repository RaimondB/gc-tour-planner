// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { CachePopup } from "./CachePopup.js";

// Reported on UAT: a saved tour's stage whose cache row was gone showed
// "D … / T …" and "Loading details…" for ever, with a "Mark as found" button
// that could only fail. A cache that's gone or archived says so (ADR-0056).
describe("CachePopup — a saved tour's unavailable cache", () => {
  const base = {
    code: "LC13WG-3",
    name: "S3 Oorlogsmonument",
    type: "Other",
    difficulty: null,
    terrain: null,
    foundByMe: false,
    onToggleFound: vi.fn(),
  };

  it("says a gone cache is no longer in the user's data, without loading or Mark as found", () => {
    render(<CachePopup {...base} loadingDetail unavailable="missing" />);
    expect(screen.getByText(/No longer in your cache data/)).toBeTruthy();
    expect(screen.queryByText("Loading details…")).toBeNull();
    expect(screen.queryByText(/D … \/ T …/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Mark as found" })).toBeNull();
  });

  it("says an archived cache is archived, and keeps its details", () => {
    render(
      <CachePopup
        {...base}
        type="Traditional"
        code="GC81RBM"
        difficulty={1.5}
        terrain={2}
        unavailable="archived"
      />,
    );
    expect(screen.getByText(/Archived by its owner/)).toBeTruthy();
    expect(screen.getByText(/D 1.5 \/ T 2/)).toBeTruthy();
  });

  it("notes a temporarily disabled cache", () => {
    render(<CachePopup {...base} unavailable="disabled" />);
    expect(screen.getByText(/Temporarily disabled/)).toBeTruthy();
  });
});
