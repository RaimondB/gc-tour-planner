// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { ReactNode } from "react";
import { X } from "lucide-react";

/** Key to a hexagon map overlay (data age, cache density), shown while it is on. */
export function HexLegend({
  title,
  bands,
  children,
  onClose,
}: {
  title: string;
  bands: { color: string; label: string }[];
  /** The note under the swatches. */
  children: ReactNode;
  onClose: () => void;
}) {
  return (
    <section className="hex-legend" aria-label={title}>
      <header className="hex-legend__head">
        <strong>{title}</strong>
        <button
          type="button"
          className="hex-legend__close"
          onClick={onClose}
          aria-label={`Hide ${title.toLowerCase()}`}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </header>
      <ul className="hex-legend__bands">
        {bands.map(({ color, label }) => (
          <li key={label}>
            <span
              className="hex-legend__swatch"
              style={{ background: color }}
              aria-hidden="true"
            />
            {label}
          </li>
        ))}
      </ul>
      <p className="hex-legend__note">{children}</p>
    </section>
  );
}
