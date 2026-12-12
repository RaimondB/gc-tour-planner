// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type * as maplibregl from "maplibre-gl";
import { roundedRectPath } from "./marker-style.js";

/** addImage id of the search circle's radius grip. */
export const RADIUS_GRIP_ICON = "gctp-radius-grip";

/** Logical (CSS px) size of the grip; drawn at pixelRatio 2. */
const W = 16;
const H = 34;
const MARGIN = 4; // room for the shadow

/**
 * The radius handle as a splitter-style grip: a vertical rounded rectangle
 * with three vertical grip lines — it reads as "drag sideways". Returns false
 * when no 2D canvas is available so the caller can fall back to a circle.
 */
export function ensureRadiusGripImage(map: maplibregl.Map): boolean {
  if (map.hasImage(RADIUS_GRIP_ICON)) return true;
  const s = 2;
  const canvas = document.createElement("canvas");
  canvas.width = (W + 2 * MARGIN) * s;
  canvas.height = (H + 2 * MARGIN) * s;
  const ctx = canvas.getContext("2d");
  if (!ctx) return false;
  ctx.scale(s, s);

  ctx.save();
  ctx.shadowColor = "rgb(15 23 42 / 35%)";
  ctx.shadowBlur = 3;
  ctx.shadowOffsetY = 1;
  roundedRectPath(ctx, MARGIN, MARGIN, W, H, W / 2);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.restore();

  ctx.lineWidth = 2;
  ctx.strokeStyle = "#2563eb";
  roundedRectPath(ctx, MARGIN + 1, MARGIN + 1, W - 2, H - 2, W / 2 - 1);
  ctx.stroke();

  ctx.lineWidth = 1.5;
  ctx.lineCap = "round";
  ctx.strokeStyle = "#2563eb";
  const cx = MARGIN + W / 2;
  const top = MARGIN + H / 2 - 6;
  const bottom = MARGIN + H / 2 + 6;
  for (const dx of [-3.5, 0, 3.5]) {
    ctx.beginPath();
    ctx.moveTo(cx + dx, top);
    ctx.lineTo(cx + dx, bottom);
    ctx.stroke();
  }

  map.addImage(
    RADIUS_GRIP_ICON,
    ctx.getImageData(0, 0, canvas.width, canvas.height),
    { pixelRatio: s },
  );
  return true;
}
