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
const address = () =>
  window.location.pathname + window.location.search + window.location.hash;

describe("GoogleLinkedNotice", () => {
  beforeEach(() => {
    auth.isAuthenticated = true;
  });
  afterEach(cleanup);

  it("shows the message and cleans only the marker from the address", async () => {
    await openAt("/tours?walked=no&google_linked=1#top");
    expect(message()?.textContent).toBe(
      "Your account is now linked to Google. For safety we removed the earlier password, signed out other devices and disconnected paired devices. You can set a new password under Account. If you didn’t set that password yourself, check your tours and delete what you don’t know.",
    );
    expect(
      screen.getByRole("link", { name: "Account" }).getAttribute("href"),
    ).toBe("/account");
    expect(address()).toBe("/tours?walked=no#top");
  });

  it("holds other notices back until it is closed", async () => {
    await openAt("/?google_linked=1");
    expect(screen.queryByText("Other notice")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(message()).toBeNull();
    expect(screen.getByText("Other notice")).toBeTruthy();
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
    await waitFor(() => expect(message()).toBeNull());
  });
});
