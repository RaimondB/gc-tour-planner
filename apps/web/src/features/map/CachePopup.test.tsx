// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { CachePopup } from "./CachePopup.js";

afterEach(cleanup);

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

describe("CachePopup — left out because of walking", () => {
  const base = {
    code: "GCTEST1",
    name: "Test cache 1",
    difficulty: null,
    terrain: null,
    foundByMe: false,
    onToggleFound: vi.fn(),
  };
  const LAB =
    "Skipped: not all stages of this Adventure Lab can be reached on foot.";

  it("says of a lab's stage that the lab can't be reached whole", () => {
    render(
      <CachePopup {...base} type="Adventure Lab" dropReason="unreachable" />,
    );
    expect(screen.getByText(LAB)).toBeTruthy();
  });

  it("says of a lab's stage what it says of a cache when the tour has other stages of that lab", () => {
    render(
      <CachePopup
        {...base}
        type="Adventure Lab"
        dropReason="unreachable"
        labInTour
      />,
    );
    expect(screen.queryByText(LAB)).toBeNull();
    expect(screen.getByText(/couldn't be linked to the rest/)).toBeTruthy();
  });

  it("says of another cache what it said before", () => {
    render(
      <CachePopup {...base} type="Traditional" dropReason="unreachable" />,
    );
    expect(screen.queryByText(LAB)).toBeNull();
    expect(screen.getByText(/couldn't be linked to the rest/)).toBeTruthy();
  });

  it("keeps the other reasons for a lab's stage", () => {
    render(
      <CachePopup {...base} type="Adventure Lab" dropReason="candidate-cap" />,
    );
    expect(
      screen.getByText("Skipped: a tour holds up to 50 caches."),
    ).toBeTruthy();
  });
});

// Marking without a connection (FR-W8).
describe("CachePopup — finds that wait", () => {
  const base = {
    code: "GCTEST1",
    name: "Test cache 1",
    type: "Traditional" as const,
    difficulty: 1.5,
    terrain: 2,
    foundByMe: false,
    onToggleFound: vi.fn(),
  };
  const button = (name: string) =>
    screen.getByRole<HTMLButtonElement>("button", { name });
  const note = () => screen.getByRole("status").textContent;

  it("offline: a cache can be marked, and that can be undone while it waits", () => {
    const { rerender } = render(<CachePopup {...base} online={false} />);
    expect(button("Mark as found").disabled).toBe(false);
    expect(note()).toBe("");
    rerender(<CachePopup {...base} online={false} foundByMe notSent />);
    expect(button("Unmark as found").disabled).toBe(false);
    expect(note()).toBe("Not sent yet.");
  });

  it("offline: an older find can't be unmarked, and the button says why", () => {
    const toggle = vi.fn();
    const props = { ...base, foundByMe: true, onToggleFound: toggle };
    const { rerender } = render(<CachePopup {...props} online={false} />);
    const unmark = button("Unmark as found");
    // Not `disabled`: a browser takes the focus away from such a button.
    expect(unmark.disabled).toBe(false);
    expect(unmark.getAttribute("aria-disabled")).toBe("true");
    const reason = unmark.getAttribute("aria-describedby")!;
    expect(document.getElementById(reason)?.textContent).toBe(
      "Unmarking needs a connection.",
    );
    fireEvent.click(unmark);
    expect(toggle).not.toHaveBeenCalled();

    rerender(<CachePopup {...props} />);
    expect(unmark.hasAttribute("aria-disabled")).toBe(false);
    fireEvent.click(unmark);
    expect(toggle).toHaveBeenCalledTimes(1);
  });

  it("the second tap of a quick double tap doesn't take the find back", () => {
    const toggle = vi.fn();
    render(<CachePopup {...base} onToggleFound={toggle} />);
    fireEvent.click(button("Mark as found"), { detail: 1 });
    fireEvent.click(button("Mark as found"), { detail: 2 });
    expect(toggle).toHaveBeenCalledTimes(1);
  });

  it("online: says it only when the sending failed", () => {
    const { rerender } = render(<CachePopup {...base} foundByMe />);
    expect(button("Unmark as found").disabled).toBe(false);
    expect(note()).toBe("");
    rerender(<CachePopup {...base} foundByMe notSent />);
    expect(note()).toBe("Not sent yet.");
  });

  it("says that the device couldn't store it", () => {
    render(<CachePopup {...base} online={false} notSaved />);
    expect(note()).toBe("Not saved. Try again when you’re online.");
    expect(button("Mark as found").disabled).toBe(false);
  });

  it("without its details: says they need a connection", () => {
    render(
      <CachePopup
        {...base}
        difficulty={null}
        terrain={null}
        online={false}
        loadingDetail
        detailNeedsConnection
      />,
    );
    expect(screen.getByText("Details need a connection.")).toBeTruthy();
    expect(screen.queryByText("Loading details…")).toBeNull();
    expect(screen.getByText(/D \? \/ T \?/)).toBeTruthy();
  });
});

// Where a find comes from, said explicitly (ADR-0057).
describe("CachePopup — find origin", () => {
  const base = {
    code: "GC81RBM",
    name: "Broeksteenpad",
    type: "Traditional",
    difficulty: 1.5,
    terrain: 2,
    onToggleFound: vi.fn(),
  };

  it("says a find is official, or marked in GCTP only", () => {
    const { rerender } = render(
      <CachePopup {...base} foundByMe findSource="gpx-finds-import" />,
    );
    expect(screen.getByText("Found on geocaching.com.")).toBeTruthy();
    rerender(
      <CachePopup
        {...base}
        type="Adventure Lab"
        foundByMe
        findSource="adventure-lab"
      />,
    );
    expect(screen.getByText("Completed in Adventure Lab.")).toBeTruthy();
    rerender(<CachePopup {...base} foundByMe findSource="manual" />);
    expect(screen.getByText(/marked in GCTP only/)).toBeTruthy();
  });

  it("counting official finds only: a GCTP mark doesn't count and marking is off", () => {
    render(
      <CachePopup
        {...base}
        foundByMe={false}
        findSource="manual"
        foundSource="official"
      />,
    );
    expect(screen.getByText(/it doesn't count/)).toBeTruthy();
    expect(
      (
        screen.getByRole("button", {
          name: "Mark as found",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });
});
