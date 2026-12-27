// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useCallback, useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { loadUnsentFinds, removeUnsentFind } from "../../lib/walk-store.js";
import { refreshAfterFind } from "../map/refresh-after-find.js";
import { sendFind } from "./walk-account.js";

/**
 * Found marks that outlive their walk (FR-W6): a walk that ends with unsent
 * finds leaves them on the device (`clearWalk`), per account. They are sent
 * whenever that account is signed in and online: on reconnecting, on opening
 * the app, on signing in again (`sendFind` makes sure it is). Call the result
 * after storing new ones.
 */
export function useUnsentFinds(
  userId: string | null,
  online: boolean,
): () => void {
  const queryClient = useQueryClient();
  const [stored, setStored] = useState(0);

  useEffect(() => {
    if (!userId || !online) return;
    let live = true;
    void (async () => {
      for (const cacheId of await loadUnsentFinds(userId)) {
        // One by one, so that none goes out after the account has changed.
        if (!live) return;
        if (!(await sendFind(userId, cacheId))) continue;
        refreshAfterFind(queryClient, cacheId);
        await removeUnsentFind(userId, cacheId);
      }
    })();
    return () => {
      live = false;
    };
  }, [userId, online, stored, queryClient]);

  return useCallback(() => setStored((n) => n + 1), []);
}
