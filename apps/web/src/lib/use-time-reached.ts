// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useState } from "react";

/** A timer stands still while the device sleeps, so look at the clock often. */
const LOOK_EVERY_MS = 30_000;

/** Whether `time` has come; renders again when it does. True without a time. */
export function useTimeReached(time: Date | null): boolean {
  const at = time?.getTime() ?? null;
  const [reached, setReached] = useState<number | null>(null);
  useEffect(() => {
    if (at === null) return;
    let timer: ReturnType<typeof setTimeout>;
    const look = () => {
      const left = at - Date.now();
      if (left <= 0) setReached(at);
      else timer = setTimeout(look, Math.min(left, LOOK_EVERY_MS));
    };
    look();
    return () => clearTimeout(timer);
  }, [at]);
  return at === null || reached === at;
}
