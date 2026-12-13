// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useRef, useState } from "react";
import { Hexagon } from "lucide-react";
import type { MapOverlay } from "./map-overlay-pref.js";

const OPTIONS: { value: MapOverlay; label: string; hint: string }[] = [
  { value: "none", label: "No overlay", hint: "Just the map" },
  {
    value: "data-age",
    label: "Data age",
    hint: "Where your cache data is old",
  },
  {
    value: "density",
    label: "Cache density",
    hint: "Where a short walk reaches many caches",
  },
];

/**
 * The map's hexagon-overlay chooser (ADR-0050): one button, a small menu of
 * mutually exclusive overlays — two hexagon fills at once would be unreadable.
 */
export function MapOverlayMenu({
  value,
  onChange,
}: {
  value: MapOverlay;
  onChange: (v: MapOverlay) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const current = OPTIONS.find((o) => o.value === value)!;
  return (
    <div className="map-overlay" ref={root}>
      <button
        type="button"
        className={`map-overlay-btn${value !== "none" ? " map-overlay-btn--on" : ""}`}
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Map overlay"
        title={
          value === "none" ? "Map overlay" : `Map overlay: ${current.label}`
        }
      >
        <Hexagon size={20} aria-hidden="true" />
      </button>
      {open && (
        <div className="map-overlay-menu" role="menu" aria-label="Map overlay">
          {OPTIONS.map((o) => (
            <button
              key={o.value}
              type="button"
              role="menuitemradio"
              aria-checked={o.value === value}
              className="map-overlay-menu__item"
              onClick={() => {
                onChange(o.value);
                setOpen(false);
              }}
            >
              <strong>{o.label}</strong>
              <small>{o.hint}</small>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
