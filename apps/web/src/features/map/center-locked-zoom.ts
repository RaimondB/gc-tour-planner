// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type * as maplibregl from "maplibre-gl";

/** Two taps count as a double-tap within this time and distance. */
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_PX = 30;
/** A touch longer or further than this is a press or a drag, not a tap. */
const TAP_MS = 250;
const TAP_PX = 15;

/**
 * Make every zoom gesture zoom around the map's CENTRE instead of the pointer,
 * so the geographic centre doesn't move while zooming. The search reticle in
 * the "Find caches" step is pinned to that centre; MapLibre's default
 * scroll / pinch / double-click zoom zooms around the pointer, which slid the
 * search area across the map on every zoom.
 *
 * - scroll + pinch: MapLibre's own `around: 'center'` option;
 * - double-click / double-tap: MapLibre has no such option, so its handler is
 *   switched off and replaced by one that zooms by one level around the centre
 *   (Shift + double-click zooms out, like MapLibre's);
 * - +/− buttons, keyboard and double-tap-drag already zoom around the centre.
 *
 * Returns a function that restores the previous behaviour.
 */
export function lockZoomToCenter(map: maplibregl.Map): () => void {
  const scroll = map.scrollZoom.isEnabled();
  const pinch = map.touchZoomRotate.isEnabled();
  const dbl = map.doubleClickZoom.isEnabled();
  // scrollZoom.enable() ignores its options while already enabled: re-enable.
  const setScroll = (around?: { around: "center" }) => {
    map.scrollZoom.disable();
    map.scrollZoom.enable(around);
  };
  if (scroll) setScroll({ around: "center" });
  if (pinch) map.touchZoomRotate.enable({ around: "center" });
  if (!dbl) {
    return () => {
      if (scroll) setScroll();
      if (pinch) map.touchZoomRotate.enable();
    };
  }
  map.doubleClickZoom.disable();

  // Start the zoom on the next frame: MapLibre is still handling the
  // dblclick/touch event when our listener runs and would stop a camera
  // animation begun inside it straight away.
  const zoomBy = (delta: number, originalEvent?: Event) =>
    requestAnimationFrame(() =>
      map.easeTo({ zoom: map.getZoom() + delta }, { originalEvent }),
    );

  const onDblClick = (e: maplibregl.MapMouseEvent) => {
    e.preventDefault();
    zoomBy(e.originalEvent.shiftKey ? -1 : 1, e.originalEvent);
  };

  // Touch double-tap: two short single-finger taps close together.
  const el = map.getCanvasContainer();
  let start: { t: number; x: number; y: number } | null = null;
  let lastTap: { t: number; x: number; y: number } | null = null;
  const onTouchStart = (e: TouchEvent) => {
    if (e.touches.length !== 1) {
      start = null;
      lastTap = null;
      return;
    }
    const t = e.touches[0]!;
    start = { t: e.timeStamp, x: t.clientX, y: t.clientY };
  };
  const onTouchEnd = (e: TouchEvent) => {
    const t = e.changedTouches[0];
    if (!start || !t || e.touches.length !== 0) return;
    const isTap =
      e.timeStamp - start.t < TAP_MS &&
      Math.hypot(t.clientX - start.x, t.clientY - start.y) < TAP_PX;
    const tap = { t: e.timeStamp, x: t.clientX, y: t.clientY };
    start = null;
    if (!isTap) {
      lastTap = null;
      return;
    }
    if (
      lastTap &&
      tap.t - lastTap.t < DOUBLE_TAP_MS &&
      Math.hypot(tap.x - lastTap.x, tap.y - lastTap.y) < DOUBLE_TAP_PX
    ) {
      lastTap = null;
      e.preventDefault();
      zoomBy(1, e);
      return;
    }
    lastTap = tap;
  };

  map.on("dblclick", onDblClick);
  el.addEventListener("touchstart", onTouchStart, { passive: true });
  el.addEventListener("touchend", onTouchEnd);
  return () => {
    map.off("dblclick", onDblClick);
    el.removeEventListener("touchstart", onTouchStart);
    el.removeEventListener("touchend", onTouchEnd);
    if (scroll) setScroll();
    if (pinch) map.touchZoomRotate.enable();
    map.doubleClickZoom.enable();
  };
}
