// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { JSX, ReactNode } from "react";

/**
 * The user's Pocket Queries page on geocaching.com (ADR-0041 §4). A plain link
 * the user taps; GCTP never fetches anything from geocaching.com itself.
 */
export const POCKET_QUERIES_URL = "https://www.geocaching.com/pocket/";

export function PocketQueriesLink({
  className,
  children = "Open my Pocket Queries ↗",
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
    >
      {children}
    </a>
  );
}
