// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect } from "react";
import * as maplibregl from "maplibre-gl";
import {
  readMapTiles,
  type MapTiles,
  type SavedMapInfo,
} from "../../lib/saved-map-store.js";
import { isMapStyleLive, useMap } from "../map/MapContext.js";
import { useOnline } from "../shell/ConnectivityProvider.js";
import { MAX_ZOOM, MIN_ZOOM } from "./map-area.js";
import { useSavedMap } from "./SavedMapProvider.js";
import layers from "./saved-map-layers.json";

const SOURCE = "saved-map";
const PROTOCOL = "gctp-saved-map";
/** The folder has a version: a changed file needs a new one, as it is cached. */
const SYMBOLS = { id: "ofm", path: "/map-symbols/ofm-1/ofm" };
const CREDIT =
  '<a href="https://openfreemap.org">OpenFreeMap</a> ' +
  '<a href="https://www.openmaptiles.org/">&copy; OpenMapTiles</a> Data from ' +
  '<a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';

/** The tiles on the map now: there is one map, with one opened tour. */
let shown: MapTiles | null = null;

/** For `addProtocol`: a tile from this device. Outside the area it is empty. */
export const loadSavedTile: maplibregl.AddProtocolAction = async ({ url }) => ({
  // A copy: MapLibre hands it over to a worker, and then it is gone here.
  data:
    shown?.get(url.slice(`${PROTOCOL}://`.length))?.slice(0) ??
    new ArrayBuffer(0),
});
maplibregl.addProtocol(PROTOCOL, loadSavedTile);

function hide(map: maplibregl.Map): void {
  for (const { id } of layers) if (map.getLayer(id)) map.removeLayer(id);
  if (map.getSource(SOURCE)) map.removeSource(SOURCE);
  if (map.getSprite().some(({ id }) => id === SYMBOLS.id))
    map.removeSprite(SYMBOLS.id);
}

function show(map: maplibregl.Map, { area }: SavedMapInfo): void {
  map.addSprite(SYMBOLS.id, new URL(SYMBOLS.path, window.location.href).href);
  map.addSource(SOURCE, {
    type: "vector",
    tiles: [`${PROTOCOL}://{z}/{x}/{y}`],
    minzoom: MIN_ZOOM,
    maxzoom: MAX_ZOOM,
    bounds: [area.minLng, area.minLat, area.maxLng, area.maxLat],
    attribution: CREDIT,
  });
  // Over the background that needs a connection, under everything of ours.
  const ours = map.getLayersOrder().find((id) => id.startsWith("gctp-"));
  for (const layer of layers)
    map.addLayer(layer as maplibregl.LayerSpecification, ours);
}

/**
 * The opened tour's saved map, as the background while offline (FR-W9). It is
 * laid over the usual one instead of replacing the style: that would take the
 * route, the stops and the position off the map for a moment. Online there is
 * nothing of it.
 */
export function SavedMapLayer({ tourId }: { tourId: string }): null {
  const { map, ready } = useMap();
  const online = useOnline();
  const { info } = useSavedMap(tourId);

  useEffect(() => {
    if (!ready || online || !info) return;
    let live = true;
    void readMapTiles(tourId).then((tiles) => {
      if (!live || !tiles || !isMapStyleLive(map)) return;
      shown = tiles;
      show(map, info);
    });
    return () => {
      live = false;
      shown = null;
      if (isMapStyleLive(map)) hide(map);
      // The WebGL context is lost: MapLibre brings the style back as it was,
      // and by then there may be nothing here that still looks at it.
      else void map.once("style.load", () => hide(map));
    };
  }, [map, ready, online, tourId, info]);

  return null;
}
