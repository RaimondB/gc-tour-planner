// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { JSX } from "react";
import { Link, useRouterState } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchPrivacyStatus, markPrivacySeen } from "../../lib/api.js";
import { useAuth } from "../auth/AuthProvider.js";
import { PRIVACY_STATUS_KEY } from "./PrivacySection.js";

/**
 * One-time notice when the privacy policy changed since the user last saw it
 * (FR-P13). Shown to signed-in users only, never on the policy page itself.
 */
export function PrivacyNotice(): JSX.Element | null {
  const { isAuthenticated } = useAuth();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const qc = useQueryClient();
  const status = useQuery({
    queryKey: PRIVACY_STATUS_KEY,
    queryFn: fetchPrivacyStatus,
    enabled: isAuthenticated,
    staleTime: 10 * 60_000,
  });
  const seen = useMutation({
    mutationFn: markPrivacySeen,
    onSuccess: () => qc.invalidateQueries({ queryKey: PRIVACY_STATUS_KEY }),
  });

  const s = status.data;
  if (
    !isAuthenticated ||
    !s ||
    s.seenVersion === s.policyVersion ||
    path === "/privacy"
  )
    return null;
  return (
    <div className="privacy-notice" role="status">
      <span>
        The privacy policy has changed (version {s.policyVersion}).{" "}
        <Link to="/privacy">Read what's stored and why</Link>.
      </span>
      <button
        type="button"
        onClick={() => seen.mutate(s.policyVersion)}
        disabled={seen.isPending}
      >
        OK
      </button>
    </div>
  );
}
