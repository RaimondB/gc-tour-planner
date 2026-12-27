// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { ActivityDetail, ActivityPreview } from "@gctp/shared/activities";
import type { PlanResult } from "@gctp/shared/tours";

const previewWalk = vi.fn();
vi.mock("../../lib/api.js", () => ({
  ApiError: class extends Error {},
  deleteWalk: vi.fn(),
  fetchPrivacyStatus: () => Promise.resolve({ consents: [] }),
  previewWalk: (file: File) => previewWalk(file),
}));
vi.mock("../shell/ConnectivityProvider.js", () => ({ useOnline: () => true }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}));

const { ImportWalkDialog } = await import("./ImportWalkDialog.js");
const { TourWalks } = await import("./TourWalks.js");

afterEach(cleanup);

const withQueries = (ui: ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>,
  );

const CASES = [
  [30, "30 min"],
  [65, "1 h 5 min"],
  [90, "1 h 30 min"],
  [120, "2 h"],
] as const;

const VISIT = { passed: false, outcome: "found", outcomeBy: "auto" } as const;

describe("how long a walk took", () => {
  it.each(CASES)("in the walks of a tour: %i minutes", (minutes, text) => {
    const seconds = minutes * 60;
    const walk = {
      id: "w1",
      sport: "walking",
      source: "gpx",
      startedAt: "2030-06-01T09:00:00.000Z",
      points: [
        [0, 5, 52],
        [seconds, 5.01, 52],
      ],
      stats: {
        meters: 4000,
        seconds,
        movingKmh: null,
        // The leg between the two caches takes the whole walk.
        visits: [
          { ...VISIT, cacheId: 1, arriveS: 0, leaveS: 0 },
          { ...VISIT, cacheId: 2, arriveS: seconds, leaveS: seconds },
        ],
      },
    } as unknown as ActivityDetail;
    const plan = {
      totals: { meters: 5000 },
      legs: [{ fromCacheId: 1, toCacheId: 2, meters: 700 }],
    } as unknown as PlanResult;
    const { container } = withQueries(
      <TourWalks
        tourId="t1"
        plan={plan}
        caches={[]}
        walks={[walk]}
        online
        onImport={() => {}}
      />,
    );
    expect(
      container.querySelector(".tour-walks__item > small")!.textContent,
    ).toContain(`(planned 5.0 km) · ${text} · 2 caches`);

    fireEvent.click(container.querySelector("[aria-expanded]")!);
    expect(
      container.querySelector(".tour-walks__legs li")!.textContent,
    ).toMatch(new RegExp(`700 m planned · ${text}$`));
  });

  it.each(CASES)("in the import dialog: %i minutes", async (minutes, text) => {
    previewWalk.mockResolvedValue({
      name: "Test walk",
      startedAt: "2030-06-01T09:00:00.000Z",
      meters: 4000,
      seconds: minutes * 60,
      movingKmh: 4.5,
      matches: [],
      visits: [],
    } as unknown as ActivityPreview);
    const { container } = withQueries(<ImportWalkDialog onClose={() => {}} />);
    fireEvent.change(container.querySelector('input[type="file"]')!, {
      target: { files: [new File(["<gpx/>"], "walk.gpx")] },
    });
    await screen.findByText("Test walk");
    expect(
      container.querySelector(".walk-import__summary")!.textContent,
    ).toContain(`4.0 km · ${text} · 4.5 km/h walking`);
  });
});
