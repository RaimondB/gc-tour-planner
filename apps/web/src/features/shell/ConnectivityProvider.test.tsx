// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { cleanup, render as renderBare, screen } from "@testing-library/react";
import type { JSX, ReactNode } from "react";

// Drive connectivity from a controllable stub instead of the real `/api/health`
// probe (timers + AbortController), so these tests stay deterministic.
let mockOnline = true;
const recheck = vi.fn();
let connectionBack: () => void = () => {};
vi.mock("../../lib/use-connectivity.js", () => ({
  useConnectivity: (onBack: () => void) => {
    connectionBack = onBack;
    return { online: mockOnline, recheck };
  },
}));

function render(ui: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return renderBare(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
}

const {
  ConnectivityProvider,
  useOnline,
  useRecheckConnectivity,
  useTimesBack,
} = await import("./ConnectivityProvider.js");
const { OfflineBadge, OfflineBanner } = await import("./OfflineBadge.js");

function Probe(): JSX.Element {
  return <div data-testid="online">{String(useOnline())}</div>;
}

afterEach(() => {
  cleanup();
  mockOnline = true;
  recheck.mockClear();
});

describe("ConnectivityProvider", () => {
  it("exposes the connectivity value to descendants", () => {
    mockOnline = false;
    render(
      <ConnectivityProvider>
        <Probe />
      </ConnectivityProvider>,
    );
    expect(screen.getByTestId("online").textContent).toBe("false");
  });

  it("exposes recheck", () => {
    const captured: Array<() => void> = [];
    function Grab(): JSX.Element {
      captured.push(useRecheckConnectivity());
      return <div />;
    }
    render(
      <ConnectivityProvider>
        <Grab />
      </ConnectivityProvider>,
    );
    captured[0]!();
    expect(recheck).toHaveBeenCalledTimes(1);
  });

  it("loads again what failed, once the connection is back", async () => {
    let works = false;
    function List(): JSX.Element {
      const { data, isError } = useQuery({
        queryKey: ["caches"],
        queryFn: () =>
          works ? Promise.resolve("3 caches") : Promise.reject(new Error("no")),
      });
      return <p>{data ?? (isError ? "failed" : "loading")}</p>;
    }
    render(
      <ConnectivityProvider>
        <List />
      </ConnectivityProvider>,
    );
    await screen.findByText("failed");
    works = true;
    connectionBack();
    expect(await screen.findByText("3 caches")).toBeTruthy();
  });

  it("counts how often the connection came back", async () => {
    function Times(): JSX.Element {
      return <p>back {useTimesBack()}</p>;
    }
    render(
      <ConnectivityProvider>
        <Times />
      </ConnectivityProvider>,
    );
    expect(screen.getByText("back 0")).toBeTruthy();
    connectionBack();
    expect(await screen.findByText("back 1")).toBeTruthy();
  });

  it("throws when useOnline is used outside the provider", () => {
    // Silence React's expected error log for the throwing render.
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<Probe />)).toThrow(/ConnectivityProvider/);
    spy.mockRestore();
  });
});

describe("OfflineBadge / OfflineBanner", () => {
  it("render nothing while online", () => {
    mockOnline = true;
    render(
      <ConnectivityProvider>
        <OfflineBadge />
        <OfflineBanner />
      </ConnectivityProvider>,
    );
    expect(screen.queryByText("Offline")).toBeNull();
    expect(screen.queryByText(/You’re offline/)).toBeNull();
  });

  it("surface the offline state when offline", () => {
    mockOnline = false;
    render(
      <ConnectivityProvider>
        <OfflineBadge />
        <OfflineBanner />
      </ConnectivityProvider>,
    );
    expect(screen.getByText("Offline")).toBeTruthy();
    expect(screen.getByText(/You’re offline/)).toBeTruthy();
  });
});
