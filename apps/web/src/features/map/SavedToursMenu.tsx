// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useRef, useState } from "react";
import { Route } from "lucide-react";
import type { SavedToursFilter } from "./saved-tours-filter.js";

/** What the map shows of the saved tours: nothing, or one of the filters. */
export type SavedToursChoice = "off" | SavedToursFilter;

const OPTIONS: { value: SavedToursChoice; label: string }[] = [
  { value: "all", label: "All saved tours" },
  { value: "todo", label: "To do" },
  { value: "done", label: "Done (walked or all found)" },
  { value: "off", label: "Hide saved tours" },
];

const TITLES: Record<SavedToursChoice, string> = {
  all: "Saved tours: all",
  todo: "Saved tours: to do",
  done: "Saved tours: done",
  off: "Saved tours: hidden",
};

/**
 * The map's saved-tours control (ADR-0047, FR-M16): one button with a small
 * menu — show all saved tours, only those still to do, only the done ones
 * (walked, or every cache found — ADR-0057), or none. The counts say how many
 * tours each choice draws.
 */
export function SavedToursMenu({
  value,
  onChange,
  counts,
}: {
  value: SavedToursChoice;
  onChange: (v: SavedToursChoice) => void;
  counts: { all: number; done: number };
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

  const count: Record<SavedToursChoice, number | null> = {
    all: counts.all,
    todo: counts.all - counts.done,
    done: counts.done,
    off: null,
  };
  return (
    <div className="map-saved-tours" ref={root}>
      <button
        type="button"
        className={`map-saved-tours-btn${value !== "off" ? " map-saved-tours-btn--on" : ""}`}
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Saved tours"
        title={TITLES[value]}
      >
        <Route size={20} aria-hidden="true" />
      </button>
      {open && (
        <div className="map-overlay-menu" role="menu" aria-label="Saved tours">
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
              {count[o.value] !== null && (
                <small>
                  {count[o.value] === 1 ? "1 tour" : `${count[o.value]} tours`}
                </small>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
