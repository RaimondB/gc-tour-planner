// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { JSX } from "react";
import type {
  PrecomputeQueueStatus,
  PrecomputeRunningJob,
} from "@gctp/shared/admin";

const PHASE_LABEL: Record<string, string> = {
  scope: "Finding the caches and legs to route",
  routing: "Routing",
  landuse: "Linking caches to land use",
  done: "Finishing",
};

/**
 * Time left for a running job, extrapolated from its pace so far. Null until
 * the first chunk is done (no pace yet) or when the job has no start time.
 */
export function remainingMs(
  job: PrecomputeRunningJob,
  now: number,
): number | null {
  const p = job.progress;
  if (!p || !job.startedAt || p.originsDone === 0) return null;
  const elapsed = now - Date.parse(job.startedAt);
  if (!(elapsed > 0)) return null;
  return Math.round(
    (elapsed / p.originsDone) * Math.max(0, p.originsTotal - p.originsDone),
  );
}

function durationLabel(ms: number): string {
  const min = Math.ceil(ms / 60_000);
  if (min < 60) return `~${min} min left`;
  const h = Math.floor(min / 60);
  return `~${h} h ${min % 60} min left`;
}

/** The walking-precompute queue: each running job's progress, then what waits. */
export function PrecomputeQueue({
  queue,
  now,
}: {
  queue: PrecomputeQueueStatus;
  now: number;
}): JSX.Element {
  const queuedJobs = queue.waiting + queue.delayed;
  return (
    <div className="admin-precompute__queue">
      <h4>Queue</h4>
      {queue.running.length === 0 && queuedJobs === 0 ? (
        <p className="muted">No precompute jobs running.</p>
      ) : null}
      {queue.running.map((job) => (
        <RunningJob key={job.jobId} job={job} now={now} />
      ))}
      {queuedJobs > 0 ? (
        <p className="muted">
          {`${queuedJobs.toLocaleString()} ${queuedJobs === 1 ? "job" : "jobs"} waiting (${queue.queuedCaches.toLocaleString()} caches)`}
          {queue.delayed > 0
            ? `, ${queue.delayed.toLocaleString()} backing off before a retry`
            : ""}
        </p>
      ) : null}
      {queue.failed > 0 ? (
        <p className="error">
          {`${queue.failed.toLocaleString()} failed ${queue.failed === 1 ? "job" : "jobs"} (see the queue dashboard)`}
        </p>
      ) : null}
    </div>
  );
}

function RunningJob({
  job,
  now,
}: {
  job: PrecomputeRunningJob;
  now: number;
}): JSX.Element {
  const p = job.progress;
  const header = `Job ${job.jobId} (${job.reason}, ${job.cacheCount.toLocaleString()} caches)`;
  if (!p) {
    return (
      <div className="admin-precompute__job">
        <p>{header}</p>
        <p className="muted">Starting…</p>
      </div>
    );
  }
  const left = p.phase === "routing" ? remainingMs(job, now) : null;
  return (
    <div className="admin-precompute__job">
      <p>
        {header}
        {`: ${p.cachesInScope.toLocaleString()} caches in scope`}
      </p>
      {p.phase === "routing" ? (
        <>
          <progress
            value={p.originsDone}
            max={Math.max(1, p.originsTotal)}
            aria-label={`Job ${job.jobId} progress`}
          />
          <p className="muted">
            {`${p.originsDone.toLocaleString()} of ${p.originsTotal.toLocaleString()} caches routed (${p.pairsDone.toLocaleString()} of ${p.pairsTotal.toLocaleString()} legs)`}
            {left !== null ? ` · ${durationLabel(left)}` : ""}
          </p>
        </>
      ) : (
        <p className="muted">{`${PHASE_LABEL[p.phase] ?? p.phase}…`}</p>
      )}
    </div>
  );
}
