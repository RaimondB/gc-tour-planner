// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { JSX } from "react";
import { GARMIN } from "./landing-texts.js";

/**
 * The Garmin app on the welcome page (FR-D1.7): with the link to the store, or
 * with a note while there is no link yet. With neither there is no section.
 */
export function GarminSection({
  storeUrl,
  note,
}: {
  storeUrl: string | null;
  note: string | null;
}): JSX.Element | null {
  if (!storeUrl && !note) return null;
  return (
    <section
      id="garmin"
      className="landing__section landing__garmin"
      aria-labelledby="garmin-heading"
    >
      <Watch />
      <div>
        <h2 id="garmin-heading" className="landing__section-title">
          {storeUrl ? GARMIN.title : GARMIN.titleSoon}
        </h2>
        <p>{GARMIN.text}</p>
        {storeUrl ? (
          <a
            className="landing__store-link"
            href={storeUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            {GARMIN.link}
          </a>
        ) : (
          <p className="landing__fine">{note}</p>
        )}
      </div>
    </section>
  );
}

/** Position, text and colour of what lies along the loop on the watch. */
const MARKERS = [
  [165, 160, "P", "#1565c0"],
  [157, 100, "1", "#2e7d32"],
  [215, 78, "2", "#2e7d32"],
  [251, 122, "3", "#ef6c00"],
  [208, 170, "4", "#2e7d32"],
] as const;

/** Our own drawing: no logo, and no watch that exists. */
function Watch(): JSX.Element {
  return (
    <svg
      className="landing__watch"
      viewBox="0 0 400 250"
      role="img"
      aria-label={GARMIN.pictureAlt}
    >
      <rect width="400" height="250" fill="#dcebd3" />
      <path d="M0 190Q110 120 210 175T400 130V250H0z" fill="#c3dcb4" />
      <path d="M160-10h80l8 60h-96zM152 200h96l-8 60h-80z" fill="#374151" />
      <circle cx="200" cy="125" r="96" fill="#1f2937" />
      <circle cx="200" cy="125" r="82" fill="#fff" />
      <rect x="293" y="112" width="12" height="26" rx="4" fill="#374151" />
      <path
        d="M165 160Q140 125 160 92T215 78Q258 84 250 125T205 170Q180 176 165 160"
        fill="none"
        stroke="#d84315"
        strokeWidth="6"
      />
      <g fontWeight="700" fontSize="15" fill="#fff" textAnchor="middle">
        {MARKERS.map(([x, y, text, color]) => (
          <g key={text}>
            <circle
              cx={x}
              cy={y}
              r="13"
              fill={color}
              stroke="#fff"
              strokeWidth="2"
            />
            <text x={x} y={y + 5}>
              {text}
            </text>
          </g>
        ))}
        <text x="203" y="130" fontSize="17" fill="#1f2937">
          5.8 km
        </text>
      </g>
    </svg>
  );
}
