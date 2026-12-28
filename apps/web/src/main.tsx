// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppRouter } from "./AppRouter.js";
import { AuthProvider } from "./features/auth/AuthProvider.js";
import { ConnectivityProvider } from "./features/shell/ConnectivityProvider.js";
import { FindsProvider } from "./features/finds/FindsProvider.js";
import { TourSessionProvider } from "./features/tours/TourSessionProvider.js";
import { PlanningSessionProvider } from "./features/planning/PlanningSessionProvider.js";
import { LocationProvider } from "./features/location/LocationProvider.js";
import { WalkSessionProvider } from "./features/walk/WalkSessionProvider.js";
import { PwaUpdatePrompt } from "./features/shell/PwaUpdatePrompt.js";
import { PwaInstallProvider } from "./features/shell/PwaInstallProvider.js";
import { GpxDownloadToast } from "./features/shell/GpxDownloadToast.js";
import { SessionExpiredGate } from "./features/shell/SessionExpiredGate.js";
import { initCloudflareAnalytics } from "./lib/cloudflare-analytics.js";
import "./styles.css";

// Cookieless usage analytics — no-ops unless VITE_CF_WEB_ANALYTICS_TOKEN is set
// (production only). See lib/cloudflare-analytics.ts / ADR-0030.
initCloudflareAnalytics();

// The heavy read queries are bbox/param-keyed (caches, landuse, osm-parking,
// walking-graph), so panning the map mints a new cache entry per viewport.
// React Query's default gcTime is 5 min, which lets many multi-thousand-feature
// payloads pile up in the heap as the user pans — a prime suspect for the
// browser discarding the tab under memory pressure. Evict abandoned entries
// after 60s and treat results fresh for 30s (layers that want longer set their
// own staleTime, which wins per-query).
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      gcTime: 60_000,
      staleTime: 30_000,
    },
  },
});

const rootEl = document.getElementById("root");
if (!rootEl) throw new Error("root element missing from index.html");

createRoot(rootEl).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ConnectivityProvider>
        <AuthProvider>
          <FindsProvider>
            <TourSessionProvider>
              <PlanningSessionProvider>
                <LocationProvider>
                  <WalkSessionProvider>
                    <PwaInstallProvider>
                      <AppRouter />
                    </PwaInstallProvider>
                  </WalkSessionProvider>
                </LocationProvider>
              </PlanningSessionProvider>
            </TourSessionProvider>
          </FindsProvider>
        </AuthProvider>
        <PwaUpdatePrompt />
        <GpxDownloadToast />
        <SessionExpiredGate />
      </ConnectivityProvider>
    </QueryClientProvider>
  </StrictMode>,
);
