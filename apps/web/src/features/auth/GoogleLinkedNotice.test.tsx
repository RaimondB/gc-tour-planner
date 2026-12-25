// @vitest-environment jsdom
// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { ReactNode } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ isAuthenticated: true }));
vi.mock("./AuthProvider.js", () => ({ useAuth: () => auth }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => (
    <a href={to}>{children}</a>
  ),
}));

/** Load the app at an address: the marker is read when the module loads. */
async function openAt(address: string) {
  window.history.replaceState(null, "", address);
  vi.resetModules();
  const { GoogleLinkedNotice } = await import("./GoogleLinkedNotice.js");
  const view = () => (
    <GoogleLinkedNotice>
      <p>Other notice</p>
    </GoogleLinkedNotice>
  );
  const { rerender } = render(view());
  return { rerender: () => rerender(view()) };
}

const message = () => screen.queryByText(/Your account is now linked/);
/** The message comes a moment after the page, so that it is announced. */
const shown = () => screen.findByText(/Your account is now linked/);
const address = () =>
  window.location.pathname + window.location.search + window.location.hash;

describe("GoogleLinkedNotice", () => {
  beforeEach(() => {
    auth.isAuthenticated = true;
  });
  afterEach(cleanup);

  it("shows the message and cleans only the marker from the address", async () => {
    await openAt("/tours?walked=no&google_linked=1#top");
    expect((await shown()).textContent).toBe(
      "Your account is now linked to Google. For safety we removed the earlier password, signed out other devices and disconnected paired devices. You can set a new password under Account. If you didn’t set that password yourself, check your tours and their share links, and delete what you don’t know.",
    );
    expect(
      screen.getByRole("link", { name: "Account" }).getAttribute("href"),
    ).toBe("/account");
    expect(address()).toBe("/tours?walked=no#top");
  });

  it("holds other notices back until it is closed", async () => {
    await openAt("/?google_linked=1");
    await shown();
    expect(screen.queryByText("Other notice")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(message()).toBeNull();
    expect(screen.getByText("Other notice")).toBeTruthy();
  });

  it("is added to a live region that was there first", async () => {
    await openAt("/?google_linked=1");
    const region = screen.getByRole("status");
    expect(region.textContent).toBe("");
    expect(region.contains(await shown())).toBe(true);
  });

  it("closes on Escape, but not while a dialog is open", async () => {
    await openAt("/?google_linked=1");
    await shown();
    const dialog = document.body.appendChild(document.createElement("div"));
    dialog.setAttribute("aria-modal", "true");
    // Closes itself, like the app's own dialogs.
    document.addEventListener("keydown", () => dialog.remove(), { once: true });
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(dialog.isConnected).toBe(false);
    expect(message()).not.toBeNull();
    // Still the same press while the key is held down.
    fireEvent.keyDown(document.body, { key: "Escape", repeat: true });
    expect(message()).not.toBeNull();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(message()).toBeNull();
  });

  it("closes on Escape from the moment it is there", async () => {
    let pressed = false;
    const observer = new MutationObserver(() => {
      if (pressed || !message()) return;
      pressed = true;
      fireEvent.keyDown(document.body, { key: "Escape" });
    });
    observer.observe(document.body, { childList: true, subtree: true });
    try {
      await openAt("/?google_linked=1");
      await waitFor(() => expect(pressed).toBe(true));
      await waitFor(() => expect(message()).toBeNull());
    } finally {
      observer.disconnect();
    }
  });

  it("moves the focus to the page, unless the user is busy there", async () => {
    const main = document.body.appendChild(document.createElement("main"));
    const field = main.appendChild(document.createElement("input"));
    try {
      await openAt("/?google_linked=1");
      await shown();
      field.focus();
      fireEvent.keyDown(field, { key: "Escape" });
      expect(document.activeElement).toBe(field);

      cleanup();
      await openAt("/?google_linked=1");
      await shown();
      const close = screen.getByRole("button", { name: "Close" });
      close.focus();
      fireEvent.click(close);
      expect(document.activeElement).toBe(main);
    } finally {
      main.remove();
    }
  });

  it("stays away without the marker, so also after a reload", async () => {
    await openAt("/?from=google");
    expect(message()).toBeNull();
    expect(screen.getByText("Other notice")).toBeTruthy();
    expect(address()).toBe("/?from=google");
  });

  it("shows nothing when signed out, also not to whoever signs in next", async () => {
    auth.isAuthenticated = false;
    const { rerender } = await openAt("/welcome?google_linked=1");
    expect(message()).toBeNull();
    expect(address()).toBe("/welcome");
    auth.isAuthenticated = true;
    rerender();
    // The empty live region would be there at once, the message later.
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByText("Other notice")).toBeTruthy();
  });

  it("is gone after signing out, also for whoever signs in next", async () => {
    const { rerender } = await openAt("/?google_linked=1");
    await shown();
    auth.isAuthenticated = false;
    rerender();
    expect(message()).toBeNull();
    auth.isAuthenticated = true;
    rerender();
    expect(screen.queryByRole("status")).toBeNull();
    expect(message()).toBeNull();
  });
});
