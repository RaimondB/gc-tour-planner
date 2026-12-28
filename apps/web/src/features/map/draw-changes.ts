// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type * as maplibregl from "maplibre-gl";

type Id = string | number;
/** A point with an id of its own in the source, and always the same properties. */
type DrawnPoint = GeoJSON.Feature<
  GeoJSON.Point,
  NonNullable<GeoJSON.GeoJsonProperties>
> & { id: Id };

/** What each source draws now. Goes away together with its source. */
const drawn = new WeakMap<object, ReadonlyMap<Id, DrawnPoint>>();

/**
 * Draw these points in a source, which is added when it isn't there yet. After
 * the first time only the points that differ go to the map: working through
 * thousands of caches again for one find takes too long on a phone.
 *
 * Nothing else may change the data of the source.
 */
export function drawChanges(
  map: maplibregl.Map,
  sourceId: string,
  points: readonly DrawnPoint[],
): void {
  const all: GeoJSON.FeatureCollection = {
    type: "FeatureCollection",
    features: [...points],
  };
  const next = new Map(points.map((p) => [p.id, p]));
  if (!map.getSource(sourceId))
    map.addSource(sourceId, { type: "geojson", data: all });
  const source = map.getSource(sourceId) as maplibregl.GeoJSONSource;
  const before = drawn.get(source);
  drawn.set(source, next);
  if (!before) return;
  const { remove, add, update } = changes(before, next);
  const count = remove.length + add.length + update.length;
  if (count === 0) return;
  // After another search, say, sending all is less work than all the changes.
  if (count > points.length / 2) void source.setData(all);
  else void source.updateData({ remove, add, update });
}

function changes(
  before: ReadonlyMap<Id, DrawnPoint>,
  next: ReadonlyMap<Id, DrawnPoint>,
) {
  const add: DrawnPoint[] = [];
  const update: maplibregl.GeoJSONFeatureDiff[] = [];
  for (const [id, point] of next) {
    const old = before.get(id);
    if (!old) {
      add.push(point);
      continue;
    }
    const properties = Object.entries(point.properties)
      .filter(([key, value]) => old.properties[key] !== value)
      .map(([key, value]) => ({ key, value }));
    const [lng, lat] = point.geometry.coordinates;
    const [oldLng, oldLat] = old.geometry.coordinates;
    const moved = lng !== oldLng || lat !== oldLat;
    if (moved || properties.length > 0)
      update.push({
        id,
        ...(moved && { newGeometry: point.geometry }),
        addOrUpdateProperties: properties,
      });
  }
  const remove = [...before.keys()].filter((id) => !next.has(id));
  return { remove, add, update };
}
