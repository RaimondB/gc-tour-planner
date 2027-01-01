// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  createContext,
  useContext,
  useMemo,
  useState,
  type JSX,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { reloadFailed } from "../../lib/refresh.js";
import {
  useConnectivity,
  type Connectivity,
} from "../../lib/use-connectivity.js";

/**
 * App-wide connectivity. `useConnectivity()` runs ONE probe loop here (mounted
 * near the root) and every component reads the result via `useOnline()` /
 * `useRecheckConnectivity()` — so the header indicator, the offline banner, the
 * journey rail, and every online-only control react to the same source of truth
 * instead of each spinning up its own `/api/health` poll. When the connection is
 * back, what failed to load meanwhile is loaded again.
 */
interface ConnectivityContextValue {
  status: Connectivity;
  online: boolean;
  timesBack: number;
  recheck: () => void;
  noAnswer: () => void;
}

const ConnectivityContext = createContext<ConnectivityContextValue | null>(
  null,
);

export function ConnectivityProvider({
  children,
}: {
  children: ReactNode;
}): JSX.Element {
  const queryClient = useQueryClient();
  const [timesBack, setTimesBack] = useState(0);
  const { status, online, recheck, noAnswer } = useConnectivity(() => {
    setTimesBack((n) => n + 1);
    void reloadFailed(queryClient);
  });
  const value = useMemo<ConnectivityContextValue>(
    () => ({ status, online, timesBack, recheck, noAnswer }),
    [status, online, timesBack, recheck, noAnswer],
  );
  return (
    <ConnectivityContext.Provider value={value}>
      {children}
    </ConnectivityContext.Provider>
  );
}

function useConnectivityContext(): ConnectivityContextValue {
  const ctx = useContext(ConnectivityContext);
  if (!ctx) {
    throw new Error(
      "useOnline/useRecheckConnectivity must be used within a ConnectivityProvider",
    );
  }
  return ctx;
}

/**
 * `false` once the server has been out of reach for a while (`/api/health`).
 * Until then an action can still fail for lack of a connection.
 */
export function useOnline(): boolean {
  return useConnectivityContext().online;
}

/**
 * Goes up at the first good check after a failed one, also after a drop too
 * short to show as offline. For an effect that does again what failed meanwhile.
 */
export function useTimesBack(): number {
  return useConnectivityContext().timesBack;
}

/**
 * Full connectivity status. `"auth"` means an edge gate (Cloudflare Access)
 * needs a fresh session — distinct from being offline. See SessionExpiredGate.
 */
export function useConnectivityStatus(): Connectivity {
  return useConnectivityContext().status;
}

/**
 * Tell that a request of the user got no answer, so that `useTimesBack` goes up
 * after it too, also when no check noticed the drop.
 */
export function useReportNoAnswer(): () => void {
  return useConnectivityContext().noAnswer;
}

/** Force an immediate connectivity re-check (e.g. when basemap tiles fail). */
export function useRecheckConnectivity(): () => void {
  return useConnectivityContext().recheck;
}
