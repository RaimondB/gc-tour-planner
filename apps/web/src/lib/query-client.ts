// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { QueryClient } from "@tanstack/react-query";

/** The query client of the app. */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      // The heavy read queries are bbox/param-keyed (caches, landuse,
      // osm-parking, walking-graph), so panning the map mints a new cache entry
      // per viewport. React Query's default gcTime is 5 min, which lets many
      // multi-thousand-feature payloads pile up in the heap as the user pans —
      // a prime suspect for the browser discarding the tab under memory
      // pressure. Evict abandoned entries after 60s and treat results fresh for
      // 30s (layers that want longer set their own staleTime, which wins
      // per-query).
      queries: {
        gcTime: 60_000,
        staleTime: 30_000,
      },
      // Without a connection a save or delete fails at once. By default it
      // would wait and be sent later by itself, also after the user gave up.
      mutations: { networkMode: "always" },
    },
  });
}
