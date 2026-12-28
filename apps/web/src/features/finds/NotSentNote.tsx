// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { JSX } from "react";
import { useFinds } from "./FindsProvider.js";

/** How many changes to these caches wait to be sent; nothing when none does. */
export function NotSentNote({
  cacheIds,
}: {
  cacheIds: readonly number[];
}): JSX.Element {
  const { notSent } = useFinds();
  const count = cacheIds.filter((id) => notSent.has(id)).length;
  return (
    // Always there: a screen reader only announces a change of its text.
    <p className="not-sent-note" role="status">
      {count > 0 && `${count} change${count === 1 ? "" : "s"} not sent yet.`}
    </p>
  );
}
