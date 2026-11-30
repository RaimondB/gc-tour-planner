// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { JSX, ReactNode } from "react";
import { markPqLinkOpened } from "./pq-return.js";

/**
 * The user's Pocket Queries page on geocaching.com (ADR-0042 §4). A plain link
 * the user taps; GCTP never fetches anything from geocaching.com itself.
 */
export const POCKET_QUERIES_URL = "https://www.geocaching.com/pocket/";

/**
 * Opens in a new tab (in the installed Android app: an in-app Chrome tab with
 * a ✕). Tapping it arms the "back from geocaching.com" card (PqReturnCard).
 */
export function PocketQueriesLink({
  className,
  children = "Get a Pocket Query on geocaching.com ↗",
}: {
  className?: string;
  children?: ReactNode;
}): JSX.Element {
  return (
    <a
      href={POCKET_QUERIES_URL}
      target="_blank"
      rel="noopener noreferrer"
      className={className}
      onClick={() => markPqLinkOpened()}
    >
      {children}
    </a>
  );
}
