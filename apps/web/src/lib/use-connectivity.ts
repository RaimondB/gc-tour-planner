// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useCallback, useEffect, useRef, useState } from "react";

// `/api/health` is @Public() + NetworkOnly in the service worker, so a resolved
// fetch means the server was genuinely reached and a reject/timeout means it
// wasn't. This is authoritative — unlike `navigator.onLine` (which reports
// "online" with a network interface but no connectivity) and unlike inferring
// from map tile loads (a cached tile looks identical to being online).
const PROBE_URL = "/api/health";
const PROBE_INTERVAL_MS = 20_000;
const PROBE_TIMEOUT_MS = 5_000;
/** After a failed check the next one starts this long after its start. */
const RETRY_MS = 5_000;
const FAILURES_FOR_OFFLINE = 3;

/**
 * What one check says, and the status of the app:
 * - `online`  — reached the origin (a real 2xx/non-auth HTTP response).
 * - `offline` — no answer: the fetch threw or `navigator.onLine` is false.
 * - `auth`    — an edge auth gate (Cloudflare Access) intercepted the probe with
 *   a cross-origin login redirect. We're NOT offline; the session just lapsed.
 */
export type Connectivity = "online" | "offline" | "auth";

/**
 * Classify a probe outcome. Pure + exported for testing. An expired Cloudflare
 * Access session answers a fetch with a 302 to a cross-origin login page; with
 * `redirect: "manual"` the browser surfaces that as an opaque redirect
 * (`type: "opaqueredirect"`, `status: 0`) instead of throwing a CORS error — so
 * "needs to re-auth at the edge" is distinguishable from "truly offline". Some
 * Access configs answer XHR/fetch with 401/403 instead; treat those as auth too.
 */
export function classifyProbe(
  res: Pick<Response, "type" | "status">,
): Connectivity {
  if (res.type === "opaqueredirect") return "auth";
  if (res.status === 401 || res.status === 403) return "auth";
  return res.status > 0 ? "online" : "offline";
}

async function probe(ctrl: AbortController): Promise<Connectivity> {
  if (!navigator.onLine) return "offline";
  const timer = setTimeout(() => ctrl.abort(), PROBE_TIMEOUT_MS);
  try {
    const res = await fetch(PROBE_URL, {
      method: "GET",
      cache: "no-store",
      redirect: "manual",
      signal: ctrl.signal,
    });
    return classifyProbe(res);
  } catch {
    return "offline";
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Authoritative connectivity, decoupled from map-tile rendering (FR-W4,
 * ADR-0028). Checks `/api/health` every 20 s. Only `FAILURES_FOR_OFFLINE`
 * failed checks in a row mean offline, so a short drop shows nothing; any
 * answer ends the count and shows at once.
 *
 * The browser's `offline` event and `recheck` (the map calls it when tiles
 * fail) only bring the next check forward. Opening the app, coming back to it
 * and the browser's `online` event start the count again; the status stays
 * until that check is done. While the app is hidden nothing is checked.
 *
 * `onBack` runs at the first good check after a failed one, also when the
 * status was never "offline". `noAnswer` tells that a request of the user got
 * no answer, which no check may have noticed: the next one follows as after a
 * failed check, and `onBack` runs when it is good.
 */
export function useConnectivity(onBack: () => void): {
  status: Connectivity;
  online: boolean;
  recheck: () => void;
  noAnswer: () => void;
} {
  const [status, setStatus] = useState<Connectivity>(() =>
    navigator.onLine ? "online" : "offline",
  );
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;
  const recheckRef = useRef<() => void>(() => {});
  const recheck = useCallback(() => recheckRef.current(), []);
  const noAnswerRef = useRef<() => void>(() => {});
  const noAnswer = useCallback(() => noAnswerRef.current(), []);

  useEffect(() => {
    let running: AbortController | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    /** Failed checks in a row. */
    let failures = 0;
    /** Something failed since the last good check; a new count keeps this. */
    let missed = !navigator.onLine;

    const check = async (): Promise<void> => {
      clearTimeout(timer);
      const mine = new AbortController();
      running = mine;
      const startedAt = performance.now();
      const next = await probe(mine);
      if (running !== mine) return; // stopped meanwhile
      running = null;
      if (next === "offline") {
        failures += 1;
        missed = true;
        if (failures >= FAILURES_FOR_OFFLINE) setStatus("offline");
        const took = performance.now() - startedAt;
        timer = setTimeout(check, Math.max(0, RETRY_MS - took));
        return;
      }
      failures = 0;
      setStatus(next);
      timer = setTimeout(check, PROBE_INTERVAL_MS);
      if (next === "online" && missed) {
        missed = false;
        onBackRef.current();
      }
    };
    const stop = (): void => {
      running?.abort();
      running = null;
      clearTimeout(timer);
    };
    const startAgain = (): void => {
      stop();
      failures = 0;
      if (document.visibilityState === "visible") void check();
    };
    /** Offline there is always a check running or a failure counted. */
    const hint = (): void => {
      if (running || failures > 0 || document.visibilityState !== "visible")
        return;
      void check();
    };
    recheckRef.current = hint;
    noAnswerRef.current = () => {
      missed = true;
      // Counting already, or hidden: the next check comes by itself.
      if (failures > 0 || document.visibilityState !== "visible") return;
      stop();
      timer = setTimeout(check, RETRY_MS);
    };

    startAgain();
    window.addEventListener("online", startAgain);
    window.addEventListener("offline", hint);
    document.addEventListener("visibilitychange", startAgain);
    return () => {
      stop();
      window.removeEventListener("online", startAgain);
      window.removeEventListener("offline", hint);
      document.removeEventListener("visibilitychange", startAgain);
    };
  }, []);

  return { status, online: status === "online", recheck, noAnswer };
}
