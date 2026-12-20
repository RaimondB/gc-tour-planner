// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useQuery } from "@tanstack/react-query";
import type { FoundSource } from "@gctp/shared/auth";
import { fetchProfile } from "../../lib/api.js";
import { useOnline } from "../shell/ConnectivityProvider.js";

export const PROFILE_KEY = ["profile"] as const;

/**
 * Which finds count as found for the signed-in user (ADR-0057). `gctp` until
 * the profile has loaded (or offline) — the server applies the real choice to
 * every found flag anyway; the client only needs it to word the popup.
 */
export function useFoundSource(): FoundSource {
  const online = useOnline();
  const q = useQuery({
    queryKey: PROFILE_KEY,
    queryFn: fetchProfile,
    enabled: online,
    staleTime: 5 * 60_000,
  });
  return q.data?.foundSource ?? "gctp";
}
