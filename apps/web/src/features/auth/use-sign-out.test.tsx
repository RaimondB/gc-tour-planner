// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../lib/api.js";
import { ConnectivityProvider } from "../shell/ConnectivityProvider.js";
import { useSignOut } from "./use-sign-out.js";

/**
 * What someone sees when signing out doesn't work at once (FR-P6), with the
 * app's real connection check.
 */

const logout = vi.fn<() => Promise<void>>();
vi.mock("./AuthProvider.js", () => ({ useAuth: () => ({ logout }) }));

const NO_CONNECTION = "Sign-out failed. It needs a connection.";
const SERVER_FAILED = "Sign-out failed. Retry.";
const noConnection = () => new TypeError("Failed to fetch");

/** What the app's own check of the connection finds. */
let healthy = true;

async function open() {
  const client = new QueryClient();
  const { result } = renderHook(() => useSignOut(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <ConnectivityProvider>{children}</ConnectivityProvider>
      </QueryClientProvider>
    ),
  });
  // The first check, when the app opens.
  await wait(0);
  return result;
}

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  healthy = true;
  logout.mockReset();
  vi.stubGlobal("fetch", async () => {
    if (!healthy) throw noConnection();
    return new Response(null, { status: 200 });
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("useSignOut", () => {
  it.each([
    ["the request fails", noConnection(), NO_CONNECTION],
    [
      "no answer comes in time",
      new DOMException("aborted", "AbortError"),
      NO_CONNECTION,
    ],
    [
      "the server fails",
      new ApiError(500, "/auth/logout", "failed"),
      SERVER_FAILED,
    ],
  ])("says why when %s", async (_, err, text) => {
    logout.mockRejectedValue(err);
    const result = await open();
    expect(await act(() => result.current.signOut())).toBe(false);
    expect(result.current.error).toBe(text);
    expect(result.current.busy).toBe(false);

    act(() => result.current.dismissError());
    expect(result.current.error).toBeNull();
  });

  it("is busy at once, and a second tap does nothing", async () => {
    let answer!: () => void;
    logout.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const result = await open();
    let first!: Promise<boolean>;
    act(() => void (first = result.current.signOut()));
    expect(result.current.busy).toBe(true);
    expect(await act(() => result.current.signOut())).toBe(false);
    expect(logout).toHaveBeenCalledTimes(1);

    answer();
    expect(await act(() => first)).toBe(true);
    expect(result.current.busy).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it("known offline, says so without asking the server", async () => {
    healthy = false;
    const result = await open();
    await wait(15_000);
    expect(await act(() => result.current.signOut())).toBe(false);
    expect(result.current.error).toBe(NO_CONNECTION);
    expect(logout).not.toHaveBeenCalled();

    healthy = true;
    await wait(5_000);
    expect(result.current.error).toBeNull();
  });

  it("drops the message when the connection is back, also after a drop that no check saw", async () => {
    logout.mockRejectedValue(noConnection());
    const result = await open();
    await act(() => result.current.signOut());
    // Long enough to read.
    await wait(4_000);
    expect(result.current.error).toBe(NO_CONNECTION);
    await wait(2_000);
    expect(result.current.error).toBeNull();
  });

  it("keeps the message while the connection stays away", async () => {
    logout.mockRejectedValue(noConnection());
    const result = await open();
    healthy = false;
    await act(() => result.current.signOut());
    await wait(60_000);
    expect(result.current.error).toBe(NO_CONNECTION);
  });

  it("drops the message at the next tap", async () => {
    logout.mockRejectedValueOnce(noConnection());
    const result = await open();
    await act(() => result.current.signOut());
    expect(result.current.error).toBe(NO_CONNECTION);
    logout.mockResolvedValueOnce();
    expect(await act(() => result.current.signOut())).toBe(true);
    expect(result.current.error).toBeNull();
  });
});
