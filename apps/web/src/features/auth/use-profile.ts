// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect } from "react";
import { useQuery, type QueryClient } from "@tanstack/react-query";
import type { FoundSource } from "@gctp/shared/auth";
import { fetchProfile } from "../../lib/api.js";
import { useAccountState } from "../../lib/persistent-state.js";
import { useOnline } from "../shell/ConnectivityProvider.js";
import { useAuth } from "./AuthProvider.js";

export const PROFILE_KEY = ["profile"] as const;

/**
 * The choice as the server has it now: it can be made on another device. Who
 * shows it gets the answer too.
 */
export async function askFoundSource(qc: QueryClient): Promise<FoundSource> {
  const { foundSource } = await qc.fetchQuery({
    queryKey: PROFILE_KEY,
    queryFn: fetchProfile,
    staleTime: 0,
  });
  return foundSource;
}

/**
 * Which finds count as found for the signed-in user (ADR-0057). The server
 * applies the choice to every found flag; the client words the popup with it,
 * and offers no marking when only official finds count. The last known choice
 * is kept on the device, so that also holds after a restart offline.
 */
export function useFoundSource(): FoundSource {
  const online = useOnline();
  const { user } = useAuth();
  const [known, setKnown] = useAccountState<FoundSource>(
    "found-source",
    "gctp",
  );
  const q = useQuery({
    queryKey: PROFILE_KEY,
    queryFn: fetchProfile,
    enabled: online && user !== null,
    staleTime: 5 * 60_000,
  });
  const fresh = q.data?.foundSource;
  useEffect(() => {
    if (fresh) setKnown(fresh);
  }, [fresh, setKnown]);
  return fresh ?? known;
}
