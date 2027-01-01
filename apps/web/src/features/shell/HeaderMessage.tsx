// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { JSX } from "react";

/** The bar under the header: an error to dismiss, or what is going on. */
export function HeaderMessage({
  text,
  onDismiss,
}: {
  text: string;
  /** For an error only. */
  onDismiss?: () => void;
}): JSX.Element {
  return (
    <div
      className={`header-message${onDismiss ? " header-message--error" : ""}`}
      role={onDismiss ? "alert" : "status"}
    >
      <span>{text}</span>
      {onDismiss && (
        <button
          type="button"
          className="header-message__dismiss"
          onClick={onDismiss}
          aria-label="Dismiss"
        >
          ✕
        </button>
      )}
    </div>
  );
}
