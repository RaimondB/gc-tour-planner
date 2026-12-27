// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type * as maplibregl from "maplibre-gl";
import type * as ApiModule from "../../lib/api.js";
import { MapContext } from "./MapContext.js";
import { ParkingPreviewLayer } from "./ParkingPreviewLayer.js";

const fetchParkingOptions = vi.fn(async (_input: unknown) => ({ options: [] }));
vi.mock("../../lib/api.js", async (orig) => ({
  ...(await orig<typeof ApiModule>()),
  fetchParkingOptions: (input: unknown) => fetchParkingOptions(input),
}));

afterEach(cleanup);

it("asks for the parking of the caches that a plan with this setting takes", async () => {
  const client = new QueryClient();
  // Not ready, so nothing is drawn: this is about what the server is asked.
  const map = {} as maplibregl.Map;
  const layer = (completeAdventuresOnly: boolean) => (
    <QueryClientProvider client={client}>
      <MapContext.Provider value={{ map, ready: false }}>
        <ParkingPreviewLayer
          cacheIds={[1, 2]}
          completeAdventuresOnly={completeAdventuresOnly}
        />
      </MapContext.Provider>
    </QueryClientProvider>
  );
  const view = render(layer(true));
  for (const setting of [true, false]) {
    // A changed setting asks again.
    view.rerender(layer(setting));
    await waitFor(() =>
      expect(fetchParkingOptions).toHaveBeenLastCalledWith(
        expect.objectContaining({
          cacheIds: [1, 2],
          completeAdventuresOnly: setting,
        }),
      ),
    );
  }
  expect(fetchParkingOptions).toHaveBeenCalledTimes(2);
});
