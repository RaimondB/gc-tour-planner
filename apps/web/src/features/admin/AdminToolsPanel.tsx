// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useState, type JSX } from "react";
import {
  useMutation,
  useQuery,
  type UseMutationResult,
} from "@tanstack/react-query";
import type {
  TestRouteResponse,
  WalkingGraphResponse,
} from "@gctp/shared/tours";
import type { SearchParams } from "../../lib/search-params.js";
import {
  backfillAdventureLabIds,
  backfillAdventureLabWalking,
  fetchAdventureLabWalkingStatus,
} from "../../lib/api.js";
import {
  ClusterLabPanel,
  DebugOverlaysPanel,
  type PlanSettings,
} from "../planning/PlannerSidebar.js";
import { useAlJob } from "../data/use-al-job.js";
import { useLocation } from "../location/LocationProvider.js";
import { AdminPrecomputePanel } from "./AdminPrecomputePanel.js";
import { AdminRegionRequestsPanel } from "./AdminRegionRequestsPanel.js";

export interface AdminToolsPanelProps {
  open: boolean;
  onClose: () => void;
  search: SearchParams;
  settings: PlanSettings;
  showWalkingGraph: boolean;
  onShowWalkingGraphChange: (next: boolean) => void;
  walkingGraphStats: WalkingGraphResponse["stats"] | null;
  selectedCacheIds: ReadonlySet<number>;
  onSelectionChange: (next: ReadonlySet<number>) => void;
  testRoute: TestRouteResponse | null;
  onTestRouteChange: (next: TestRouteResponse | null) => void;
}

/**
 * Admin/debug surface — the precompute dashboard, the walking-graph overlay,
 * and the cluster lab (explain / test-OSRM / purge). All of these hit `/admin/*`
 * or are debug-only, so the whole surface (and the gear that opens it) is
 * gated on `user.isAdmin` by the caller. Non-admins never see any of it.
 */
export function AdminToolsPanel({
  open,
  onClose,
  search,
  settings,
  showWalkingGraph,
  onShowWalkingGraphChange,
  walkingGraphStats,
  selectedCacheIds,
  onSelectionChange,
  testRoute,
  onTestRouteChange,
}: AdminToolsPanelProps): JSX.Element | null {
  // Here, because it goes on when the panel is closed to look at the map.
  const backfill = useMutation({ mutationFn: backfillAdventureLabIds });
  useAlJob(backfill.data?.jobId ?? null);
  if (!open) return null;
  return (
    <div
      className="tools-drawer-backdrop"
      onClick={onClose}
      role="presentation"
    >
      <aside
        id="tools-drawer"
        className="tools-drawer"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Admin tools"
      >
        <header className="tools-drawer__header">
          <h2>Admin tools</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close admin tools"
          >
            ✕
          </button>
        </header>
        <div className="tools-drawer__body">
          <SimulateLocationToggle />
          <p className="muted">
            Queue dashboard (pause / retry / clean failed, all queues):{" "}
            <a href="/api/admin/queues" target="_blank" rel="noreferrer">
              Bull-Board →
            </a>
          </p>
          <AdminPrecomputePanel />
          <AdminRegionRequestsPanel />
          <AdventureLabBackfillPanel mutation={backfill} />
          <AdventureLabWalkingPanel />
          <DebugOverlaysPanel
            search={search}
            settings={settings}
            showWalkingGraph={showWalkingGraph}
            onShowWalkingGraphChange={onShowWalkingGraphChange}
            walkingGraphStats={walkingGraphStats}
          />
          <ClusterLabPanel
            search={search}
            settings={settings}
            selectedCacheIds={selectedCacheIds}
            onSelectionChange={onSelectionChange}
            testRoute={testRoute}
            onTestRouteChange={onTestRouteChange}
          />
        </div>
      </aside>
    </div>
  );
}

/**
 * FR-I17: one-click backfill of Adventure Lab `adventure_id`s for older uploads
 * whose GPX lacked the `goto/<guid>` deep-link (so the planner couldn't group
 * their stages). Enqueues a background job that re-fetches each affected
 * adventure from Lab2Gpx; watch progress in Bull-Board (/api/admin/queues).
 */
function AdventureLabBackfillPanel({
  mutation,
}: {
  mutation: UseMutationResult<{ jobId: string }, Error, void>;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="admin-precompute"
      open={open}
      onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}
    >
      <summary>Adventure Lab id backfill (admin)</summary>
      <div className="admin-precompute__body">
        <p className="muted">
          Re-fetches Adventure Lab stages that are missing their
          <code> adventure_id</code> (older uploads) from Lab2Gpx and fills it
          in, so &ldquo;complete adventures only&rdquo; works for them. Runs as
          a background job.
        </p>
        <button
          type="button"
          onClick={() => mutation.mutate()}
          disabled={mutation.isPending}
        >
          {mutation.isPending ? "Enqueuing…" : "Backfill adventure ids"}
        </button>
        {mutation.isSuccess ? (
          <p className="muted">
            Job <code>{mutation.data.jobId}</code> enqueued — watch it in
            Bull-Board (link at the top).
          </p>
        ) : null}
        {mutation.isError ? (
          <p className="error">{(mutation.error as Error).message}</p>
        ) : null}
      </div>
    </details>
  );
}

/**
 * FR-I20: check + backfill walking paths (route_legs) for Adventure Lab stages.
 * A stage with no walking precompute is isolated in the walking graph and can't
 * cluster/plan; this counts them and enqueues precompute for the ones that need
 * it (missing / stale / failed). Opening the panel loads the current counts.
 */
function AdventureLabWalkingPanel(): JSX.Element {
  const [open, setOpen] = useState(false);
  const status = useQuery({
    queryKey: ["al-walking-status"],
    queryFn: fetchAdventureLabWalkingStatus,
    enabled: open,
  });
  const mutation = useMutation({
    mutationFn: backfillAdventureLabWalking,
    onSuccess: () => status.refetch(),
  });
  const c = status.data?.counts;
  const needs = c
    ? c.missing + c.stale + c.failed + c.pending + c.in_progress
    : 0;
  return (
    <details
      className="admin-precompute"
      open={open}
      onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}
    >
      <summary>Adventure Lab walking paths (admin)</summary>
      <div className="admin-precompute__body">
        <p className="muted">
          Adventure Lab stages need precomputed walking legs (
          <code>route_legs</code>) or they&rsquo;re isolated in the walking
          graph and can&rsquo;t be clustered/planned. Check the counts and
          backfill the ones missing them (runs as background jobs).
        </p>
        {status.isLoading ? <p className="muted">Loading…</p> : null}
        {status.isError ? (
          <p className="error">{(status.error as Error).message}</p>
        ) : null}
        {c ? (
          <p className="muted">
            {status.data!.total} AL stage(s): <strong>{c.fresh}</strong> ready,{" "}
            <strong>{c.missing}</strong> missing, {c.stale} stale, {c.failed}{" "}
            failed
            {c.in_progress + c.pending > 0
              ? `, ${c.in_progress + c.pending} in progress`
              : ""}
            .
          </p>
        ) : null}
        <button
          type="button"
          onClick={() => mutation.mutate()}
          disabled={mutation.isPending || (status.isSuccess && needs === 0)}
        >
          {mutation.isPending
            ? "Enqueuing…"
            : needs > 0
              ? `Backfill ${needs} stage(s)`
              : "Backfill walking paths"}
        </button>
        {mutation.isSuccess ? (
          <p className="muted">
            Enqueued <code>{mutation.data.enqueued}</code> stage(s) in{" "}
            {mutation.data.jobIds.length} job(s) — watch Bull-Board (link
            above).
          </p>
        ) : null}
        {mutation.isError ? (
          <p className="error">{(mutation.error as Error).message}</p>
        ) : null}
      </div>
    </details>
  );
}

/**
 * Testing mode: pretend to be wherever you tap on the map, to try the ad-hoc
 * walk and follow mode without going outside. Device-only.
 */
function SimulateLocationToggle(): JSX.Element {
  const location = useLocation();
  return (
    <label className="checkbox admin-sim">
      <input
        type="checkbox"
        checked={location.simulated}
        onChange={(e) => location.setSimulated(e.target.checked)}
      />
      Simulate my location (testing) — tap the map to move
    </label>
  );
}
