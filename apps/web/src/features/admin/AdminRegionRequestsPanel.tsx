// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useState, type JSX } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  fetchAdminRegionRequests,
  markRegionRequestsNotified,
  regionRequestsReadyCsvUrl,
} from "../../lib/api.js";

/**
 * Region requests for the operator (FR-R4): where people ask most, and the
 * requests a newly added region now covers. The one email is sent by hand
 * from the CSV; paste the ids of the emailed requests to delete them.
 */
export function AdminRegionRequestsPanel(): JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="admin-precompute"
      open={open}
      onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}
    >
      <summary>Region requests (admin)</summary>
      {open ? <Body /> : null}
    </details>
  );
}

function Body(): JSX.Element {
  const queryClient = useQueryClient();
  const summary = useQuery({
    queryKey: ["admin", "region-requests"],
    queryFn: fetchAdminRegionRequests,
  });
  const [ids, setIds] = useState("");
  const notified = useMutation({
    mutationFn: () =>
      markRegionRequestsNotified({
        ids: ids
          .split(/[\s,]+/)
          .map((s) => s.trim())
          .filter(Boolean),
      }),
    onSuccess: () => {
      setIds("");
      void queryClient.invalidateQueries({
        queryKey: ["admin", "region-requests"],
      });
    },
  });

  if (summary.isPending) return <p>Loading…</p>;
  if (summary.isError) return <p className="auth-error">Couldn't load.</p>;
  const s = summary.data;
  return (
    <div className="admin-precompute__body">
      <p>
        {s.total} request{s.total === 1 ? "" : "s"} from {s.emails} email
        {s.emails === 1 ? "" : "s"}.
      </p>
      {s.top.length > 0 && (
        <ol>
          {s.top.map((c) => (
            <li key={c.h3}>
              {c.count} × around{" "}
              <a
                href={`https://www.openstreetmap.org/#map=8/${c.lat.toFixed(3)}/${c.lon.toFixed(3)}`}
                target="_blank"
                rel="noreferrer"
              >
                {c.lat.toFixed(2)}, {c.lon.toFixed(2)}
              </a>
            </li>
          ))}
        </ol>
      )}
      <p>
        Ready for their one email (a region added since covers them):{" "}
        <strong>{s.ready}</strong>
        {s.ready > 0 && (
          <>
            {" "}
            — <a href={regionRequestsReadyCsvUrl()}>download CSV</a>
          </>
        )}
      </p>
      <label className="auth-field">
        <span>Emailed: paste their ids to delete them</span>
        <textarea
          rows={3}
          value={ids}
          onChange={(e) => setIds(e.target.value)}
        />
      </label>
      <button
        type="button"
        disabled={ids.trim() === "" || notified.isPending}
        onClick={() => notified.mutate()}
      >
        Delete emailed requests
      </button>
      {notified.data && <p>Deleted {notified.data.deleted}.</p>}
      {notified.isError && <p className="auth-error">Delete failed.</p>}
    </div>
  );
}
