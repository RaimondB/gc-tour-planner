// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { setCurrentAccount } from "../../lib/account-storage.js";

const stageSharedFiles = vi.fn<(files: File[]) => Promise<boolean>>();
vi.mock("../../lib/shared-files.js", () => ({
  stageSharedFiles: (files: File[]) => stageSharedFiles(files),
}));

const { PqReturnCard } = await import("./PqReturnCard.js");
const { PQ_RETURN_WINDOW_MS, markPqLinkOpened, pqLinkOpenedAt } = await import(
  "./pq-return.js"
);

const CARD = /Back from geocaching\.com/;

function setVisibility(state: "hidden" | "visible") {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => state,
  });
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

beforeEach(() => {
  localStorage.clear();
  setCurrentAccount("anna");
  stageSharedFiles.mockReset().mockResolvedValue(true);
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => "visible",
  });
});
afterEach(cleanup);

describe("PqReturnCard", () => {
  it("stays hidden when the Pocket Queries link wasn't tapped", () => {
    render(<PqReturnCard />);
    setVisibility("hidden");
    setVisibility("visible");
    expect(screen.queryByText(CARD)).toBeNull();
  });

  it("appears when the user comes back after tapping the link", () => {
    render(<PqReturnCard />);
    markPqLinkOpened();
    expect(screen.queryByText(CARD)).toBeNull(); // not while still on the page
    setVisibility("hidden");
    setVisibility("visible");
    expect(screen.getByText(CARD)).toBeTruthy();
  });

  it("appears when the app restarts after a recent tap (killed while away)", () => {
    markPqLinkOpened(Date.now() - 60_000);
    render(<PqReturnCard />);
    expect(screen.getByText(CARD)).toBeTruthy();
  });

  it("forgets a tap older than the return window", () => {
    markPqLinkOpened(Date.now() - PQ_RETURN_WINDOW_MS - 1000);
    render(<PqReturnCard />);
    expect(screen.queryByText(CARD)).toBeNull();
    expect(pqLinkOpenedAt()).toBeNull();
  });

  it("stages the chosen files for the review dialog and goes away", async () => {
    markPqLinkOpened(Date.now() - 60_000);
    render(<PqReturnCard />);
    const zip = new File(["PK"], "123.zip", { type: "application/zip" });
    fireEvent.change(screen.getByTestId("pq-return-input"), {
      target: { files: [zip] },
    });
    await waitFor(() => expect(screen.queryByText(CARD)).toBeNull());
    expect(stageSharedFiles).toHaveBeenCalledWith([zip]);
    expect(pqLinkOpenedAt()).toBeNull();
  });

  it("keeps the card with a message when staging isn't possible", async () => {
    stageSharedFiles.mockResolvedValue(false);
    markPqLinkOpened(Date.now() - 60_000);
    render(<PqReturnCard />);
    fireEvent.change(screen.getByTestId("pq-return-input"), {
      target: { files: [new File(["x"], "a.gpx")] },
    });
    await screen.findByText(/use the upload box instead/);
    expect(screen.getByText(CARD)).toBeTruthy();
  });

  it("'Not now' dismisses it until the link is tapped again", () => {
    markPqLinkOpened(Date.now() - 60_000);
    render(<PqReturnCard />);
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(screen.queryByText(CARD)).toBeNull();
    setVisibility("hidden");
    setVisibility("visible");
    expect(screen.queryByText(CARD)).toBeNull();
  });
});
