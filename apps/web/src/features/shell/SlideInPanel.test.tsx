// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { SlideInPanel } from "./SlideInPanel.js";

afterEach(cleanup);

const panel = (onRequestClose: () => void) => (
  <SlideInPanel title="Custom settings" onRequestClose={onRequestClose}>
    <input aria-label="Field" />
  </SlideInPanel>
);

describe("SlideInPanel", () => {
  it("takes focus when it opens", () => {
    render(panel(() => {}));
    expect(document.activeElement).toBe(screen.getByRole("dialog"));
  });

  // Regression: the owner passes a new close callback on most renders (the
  // app re-renders on map moves and query results). Each one pulled focus
  // back to the panel, so a key press meant for a field went nowhere.
  it("keeps focus in a field when it re-renders with a new close callback", () => {
    const { rerender } = render(panel(() => {}));
    const field = screen.getByRole("textbox", { name: "Field" });
    field.focus();

    rerender(panel(() => {}));

    expect(document.activeElement).toBe(field);
  });

  it("Escape calls the latest close callback", () => {
    const first = vi.fn();
    const latest = vi.fn();
    const { rerender } = render(panel(first));
    rerender(panel(latest));

    fireEvent.keyDown(document, { key: "Escape" });

    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledTimes(1);
  });
});
