// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { classifyProbe, useConnectivity } from "./use-connectivity.js";

describe("classifyProbe", () => {
  it("treats a real HTTP response as online", () => {
    expect(classifyProbe({ type: "basic", status: 200 })).toBe("online");
    expect(classifyProbe({ type: "cors", status: 200 })).toBe("online");
  });

  it("treats an opaque redirect (edge auth gate) as auth, not offline", () => {
    // Cloudflare Access answers an expired session with a cross-origin 302; with
    // redirect:"manual" the browser surfaces it as an opaque redirect.
    expect(classifyProbe({ type: "opaqueredirect", status: 0 })).toBe("auth");
  });

  it("treats 401/403 as auth", () => {
    expect(classifyProbe({ type: "basic", status: 401 })).toBe("auth");
    expect(classifyProbe({ type: "basic", status: 403 })).toBe("auth");
  });

  it("treats a status-0 non-redirect as offline", () => {
    expect(classifyProbe({ type: "error", status: 0 })).toBe("offline");
  });
});

/** What a check of the connection gets back. */
type Network = "good" | "fails" | "hangs" | "server error" | "session expired";

describe("useConnectivity", () => {
  let network: Network;
  let checks: AbortSignal[];
  let onLine: boolean;
  let visibility: DocumentVisibilityState;
  const onBack = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    network = "good";
    checks = [];
    onLine = true;
    visibility = "visible";
    vi.spyOn(navigator, "onLine", "get").mockImplementation(() => onLine);
    vi.spyOn(document, "visibilityState", "get").mockImplementation(
      () => visibility,
    );
    vi.stubGlobal("fetch", (_url: string, { signal }: RequestInit) => {
      checks.push(signal!);
      if (network === "fails") return Promise.reject(new TypeError("no"));
      if (network === "hangs")
        return new Promise((_, reject) => {
          signal!.addEventListener("abort", () => reject(new Error("aborted")));
        });
      if (network === "session expired")
        return Promise.resolve({ type: "opaqueredirect", status: 0 });
      return Promise.resolve({
        type: "basic",
        status: network === "good" ? 200 : 503,
      });
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    onBack.mockReset();
  });

  const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  const fire = (target: EventTarget, type: string) =>
    act(async () => {
      target.dispatchEvent(new Event(type));
      await vi.advanceTimersByTimeAsync(0);
    });
  const setVisible = (visible: boolean) => {
    visibility = visible ? "visible" : "hidden";
    return fire(document, "visibilitychange");
  };
  /** The app is open; `seen` lists every status it was in, in order. */
  async function open() {
    const seen: string[] = [];
    const { result, unmount } = renderHook(() => {
      const connectivity = useConnectivity(onBack);
      if (seen.at(-1) !== connectivity.status) seen.push(connectivity.status);
      return connectivity;
    });
    await pass(0);
    return { result, unmount, seen };
  }

  it("one failed check and then a good one: never offline", async () => {
    const { seen } = await open();
    network = "fails";
    await pass(20_000);
    expect(checks).toHaveLength(2);
    network = "good";
    await pass(30_000);
    expect(seen).toEqual(["online"]);
  });

  it("the Wi-Fi drops for 4 seconds, and the browser says so: never offline", async () => {
    const { seen } = await open();
    onLine = false;
    network = "fails";
    await fire(window, "offline");
    await pass(4_000);
    onLine = true;
    network = "good";
    await fire(window, "online");
    await pass(30_000);
    expect(seen).toEqual(["online"]);
  });

  it("flight mode: offline after 10 seconds, online as soon as the network is back", async () => {
    const { result } = await open();
    onLine = false;
    network = "fails";
    await fire(window, "offline");
    await pass(9_900);
    expect(result.current.status).toBe("online");
    await pass(100);
    expect(result.current.status).toBe("offline");
    await pass(60_000);
    expect(result.current.status).toBe("offline");

    onLine = true;
    network = "good";
    await fire(window, "online");
    expect(result.current.status).toBe("online");
  });

  it("the signal dies unnoticed: offline 35 seconds after the last good check, and back within 5", async () => {
    const { result } = await open();
    network = "hangs";
    await pass(34_900);
    expect(result.current.status).toBe("online");
    await pass(200);
    expect(result.current.status).toBe("offline");
    // No event says that it is back.
    network = "good";
    await pass(5_000);
    expect(result.current.status).toBe("online");
  });

  it("started without a network: offline at once", async () => {
    onLine = false;
    network = "fails";
    const { seen, result } = await open();
    expect(seen).toEqual(["offline"]);
    onLine = true;
    network = "good";
    await fire(window, "online");
    expect(result.current.status).toBe("online");
  });

  it("started with a dead signal: offline after 15 seconds", async () => {
    network = "hangs";
    const { result } = await open();
    await pass(14_900);
    expect(result.current.status).toBe("online");
    await pass(200);
    expect(result.current.status).toBe("offline");
  });

  it("a server that answers with an error is there: it ends the count", async () => {
    const { result } = await open();
    network = "fails";
    await pass(25_000); // two failed checks
    network = "server error";
    await pass(5_000);
    network = "fails";
    await pass(25_000); // two more, after the answer
    expect(result.current.status).toBe("online");
    await pass(5_000);
    expect(result.current.status).toBe("offline");
  });

  it("an expired session shows at once", async () => {
    const { result } = await open();
    network = "session expired";
    await setVisible(true);
    expect(result.current.status).toBe("auth");
    expect(result.current.online).toBe(false);
  });

  it("back in the app, the first check fails and the next one doesn't: never offline", async () => {
    const { seen } = await open();
    await setVisible(false);
    await pass(600_000);
    network = "fails";
    await setVisible(true);
    network = "good";
    await pass(30_000);
    expect(seen).toEqual(["online"]);
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("coming back to the app starts the count again", async () => {
    const { seen } = await open();
    network = "hangs";
    await pass(33_000); // two timed out, the third is on its way
    await setVisible(false);
    expect(checks.at(-1)!.aborted).toBe(true);
    await setVisible(true);
    await pass(14_900);
    expect(seen).toEqual(["online"]);
    await pass(200);
    expect(seen).toEqual(["online", "offline"]);
  });

  it("coming back while offline: still offline until the check is done", async () => {
    const { result, seen } = await open();
    network = "hangs";
    await pass(35_100);
    await setVisible(false);
    await setVisible(true);
    await pass(4_000);
    expect(result.current.status).toBe("offline");
    // One failed check of the new count doesn't make it online either.
    await pass(2_000);
    expect(seen).toEqual(["online", "offline"]);
  });

  it("doesn't check while the app is hidden, whatever happens", async () => {
    const { result } = await open();
    await setVisible(false);
    const before = checks.length;
    await fire(window, "online");
    await fire(window, "offline");
    act(() => result.current.recheck());
    await pass(120_000);
    expect(checks).toHaveLength(before);
    await setVisible(true);
    expect(checks).toHaveLength(before + 1);
  });

  it("a map error checks at once, but not during a check, a count or offline", async () => {
    const { result } = await open();
    const mapError = async () => {
      act(() => result.current.recheck());
      await pass(0);
    };
    await mapError();
    expect(checks).toHaveLength(2);
    network = "hangs";
    await mapError();
    await mapError();
    expect(checks).toHaveLength(3);
    network = "fails";
    await pass(5_100); // the third check timed out, the fourth failed
    expect(checks).toHaveLength(4);
    await mapError();
    expect(checks).toHaveLength(4);
    await pass(5_000);
    expect(result.current.status).toBe("offline");
    await mapError();
    expect(checks).toHaveLength(5);
  });

  it("keeps the same recheck, so nothing is drawn again for it", async () => {
    const { result } = await open();
    const { recheck } = result.current;
    network = "fails";
    await pass(40_000);
    expect(result.current.status).toBe("offline");
    expect(result.current.recheck).toBe(recheck);
  });

  it("tells once that the connection is back, also when it never said offline", async () => {
    await open();
    await pass(60_000);
    expect(onBack).not.toHaveBeenCalled();
    network = "fails";
    await pass(20_000);
    // The new count doesn't forget that something failed.
    await setVisible(false);
    network = "good";
    await setVisible(true);
    expect(onBack).toHaveBeenCalledTimes(1);
    await pass(60_000);
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("a request without an answer counts as a drop, though no check saw it", async () => {
    const { result, seen } = await open();
    result.current.noAnswer();
    await pass(4_900);
    expect(onBack).not.toHaveBeenCalled();
    await pass(100);
    expect(checks).toHaveLength(2);
    expect(onBack).toHaveBeenCalledTimes(1);
    await pass(60_000);
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(seen).toEqual(["online"]);
  });

  it("requests without an answer don't put off the checks that count", async () => {
    const { result } = await open();
    network = "fails";
    await fire(window, "offline");
    for (let i = 0; i < 5; i++) {
      result.current.noAnswer();
      await pass(2_000);
    }
    expect(result.current.status).toBe("offline");
  });

  it("stops when the app closes", async () => {
    network = "hangs";
    const { unmount } = await open();
    unmount();
    expect(checks.at(-1)!.aborted).toBe(true);
    await pass(60_000);
    expect(checks).toHaveLength(1);
  });
});
