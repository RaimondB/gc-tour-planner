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
 * Draw these points in a source, which is added when it isn't there yet. When
 * only a few of them look different or are gone, only those go to the map:
 * working through thousands of caches again for one find takes too long on a
 * phone. Otherwise all of them do.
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
  const source = map.getSource<maplibregl.GeoJSONSource>(sourceId);
  if (!source) {
    map.addSource(sourceId, { type: "geojson", data: all });
    drawn.set(map.getSource(sourceId)!, next);
    return;
  }
  // Unknown in a source that MapLibre made again after a lost graphics context:
  // that has the points from before the loss.
  const before = drawn.get(source);
  drawn.set(source, next);
  if (!before || !sameOrder(before, next)) {
    void source.setData(all);
    return;
  }
  const { remove, update } = changes(before, next);
  const count = remove.length + update.length;
  if (count === 0) return;
  if (count > points.length / 2) void source.setData(all);
  else void source.updateData({ remove, update });
}

/**
 * Nothing is new, and what stays is in the same order. The last point is drawn
 * on top, and `updateData` can add one only at the end.
 */
function sameOrder(
  before: ReadonlyMap<Id, DrawnPoint>,
  next: ReadonlyMap<Id, DrawnPoint>,
): boolean {
  const stay = [...before.keys()].filter((id) => next.has(id));
  return (
    stay.length === next.size &&
    [...next.keys()].every((id, i) => id === stay[i])
  );
}

function changes(
  before: ReadonlyMap<Id, DrawnPoint>,
  next: ReadonlyMap<Id, DrawnPoint>,
) {
  const remove: Id[] = [];
  const update: maplibregl.GeoJSONFeatureDiff[] = [];
  for (const [id, old] of before) {
    const point = next.get(id);
    if (!point) {
      remove.push(id);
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
  return { remove, update };
}
