// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useMemo, useState, type JSX } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type * as maplibregl from "maplibre-gl";
import type { Coverage } from "@gctp/shared/region-requests";
import { getCoverage } from "../../lib/api.js";
import { MapView } from "../map/MapView.js";
import { applyLayerOrder } from "../map/map-layers.js";
import { useMap } from "../map/MapContext.js";
import { useHexOverlay, type HexFeature } from "../map/use-hex-overlay.js";
import { RegionRequestForm } from "./RegionRequestForm.js";
import {
  circlePolygon,
  DEFAULT_DIAMETER_KM,
  demandBand,
} from "./request-circle.js";

const COVERED = "#2e7d32";
const REQUEST = "#1565c0";
const DEMAND_COLORS = { "1": "#ffb74d", "2-4": "#fb8c00", "5+": "#e65100" };
const DEMAND_OPACITY = { "1": 0.28, "2-4": 0.42, "5+": 0.55 };
/** Europe, before the coverage has loaded. */
const START: [number, number] = [8, 51];

/**
 * The public coverage map (FR-R1–R3): the regions GCTP covers, how many people
 * ask for others (hexagons, never their circles), and a circle of your own to
 * ask for a region. Loaded lazily by the landing page, so MapLibre stays out
 * of its first paint.
 */
export default function CoverageMap(): JSX.Element {
  const queryClient = useQueryClient();
  const coverage = useQuery({
    queryKey: ["coverage"],
    queryFn: () => getCoverage(),
    staleTime: 300_000,
  });
  const [center, setCenter] = useState<[number, number] | null>(null);
  const [diameterKm, setDiameterKm] = useState(DEFAULT_DIAMETER_KM);
  const regions = coverage.data?.regions ?? [];

  return (
    <div className="coverage-map">
      <div className="coverage-map__map" data-testid="coverage-map">
        <MapView initialCenter={START} initialZoom={4} onPickCenter={setCenter}>
          <CoverageLayer coverage={coverage.data ?? null} />
          <DemandLayer coverage={coverage.data ?? null} />
          <RequestCircleLayer center={center} radiusM={diameterKm * 500} />
          <FitToCoverage coverage={coverage.data ?? null} />
        </MapView>
      </div>
      <ul className="coverage-map__legend" aria-label="Map legend">
        <li>
          <span
            className="coverage-map__swatch"
            style={{ background: COVERED }}
          />
          Covered
          {regions.length > 0 && `: ${regions.map((r) => r.name).join(", ")}`}
        </li>
        <li>
          <span
            className="coverage-map__swatch"
            style={{ background: DEMAND_COLORS["2-4"] }}
          />
          Asked for (darker = more people)
        </li>
      </ul>
      {coverage.isError && (
        <p className="coverage-map__note" role="status">
          The coverage map couldn't load right now; you can still ask for a
          region.
        </p>
      )}
      <RegionRequestForm
        center={center}
        diameterKm={diameterKm}
        onDiameterChange={setDiameterKm}
        onDone={() =>
          void queryClient.fetchQuery({
            queryKey: ["coverage"],
            queryFn: () => getCoverage({ fresh: true }),
          })
        }
      />
      <p className="coverage-map__credit">
        Region outlines: Geofabrik, from OpenStreetMap data.
      </p>
    </div>
  );
}

/** Add or update a GeoJSON source. */
function upsert(
  map: maplibregl.Map,
  id: string,
  data: GeoJSON.FeatureCollection,
): void {
  const src = map.getSource(id);
  if (src && "setData" in src) (src as maplibregl.GeoJSONSource).setData(data);
  else map.addSource(id, { type: "geojson", data });
}

function CoverageLayer({ coverage }: { coverage: Coverage | null }): null {
  const { map, ready } = useMap();
  useEffect(() => {
    if (!ready || !coverage) return;
    upsert(map, "gctp-coverage", {
      type: "FeatureCollection",
      features: coverage.regions.map((r) => ({
        type: "Feature",
        geometry: r.geometry,
        properties: { name: r.name },
      })),
    });
    if (!map.getLayer("gctp-coverage-fill")) {
      map.addLayer({
        id: "gctp-coverage-fill",
        type: "fill",
        source: "gctp-coverage",
        paint: { "fill-color": COVERED, "fill-opacity": 0.18 },
      });
      map.addLayer({
        id: "gctp-coverage-line",
        type: "line",
        source: "gctp-coverage",
        paint: { "line-color": COVERED, "line-width": 2 },
      });
      applyLayerOrder(map);
    }
  }, [map, ready, coverage]);
  return null;
}

function DemandLayer({ coverage }: { coverage: Coverage | null }): null {
  const cells = useMemo<HexFeature[] | null>(
    () =>
      coverage
        ? coverage.demand.map((d) => ({
            h3: d.h3,
            boundary: d.boundary,
            band: demandBand(d.count),
            label: d.count,
            hover: `${d.count} ${d.count === 1 ? "person asks" : "people ask"} for this area`,
          }))
        : null,
    [coverage],
  );
  useHexOverlay({
    id: "gctp-demand",
    cells,
    colors: DEMAND_COLORS,
    opacity: DEMAND_OPACITY,
  });
  return null;
}

function RequestCircleLayer({
  center,
  radiusM,
}: {
  center: [number, number] | null;
  radiusM: number;
}): null {
  const { map, ready } = useMap();
  useEffect(() => {
    if (!ready) return;
    upsert(map, "gctp-request-circle", {
      type: "FeatureCollection",
      features: center
        ? [
            {
              type: "Feature",
              geometry: circlePolygon(center, radiusM),
              properties: {},
            },
            {
              type: "Feature",
              geometry: { type: "Point", coordinates: center },
              properties: {},
            },
          ]
        : [],
    });
    if (!map.getLayer("gctp-request-circle-fill")) {
      map.addLayer({
        id: "gctp-request-circle-fill",
        type: "fill",
        source: "gctp-request-circle",
        filter: ["==", ["geometry-type"], "Polygon"],
        paint: { "fill-color": REQUEST, "fill-opacity": 0.15 },
      });
      map.addLayer({
        id: "gctp-request-circle-line",
        type: "line",
        source: "gctp-request-circle",
        filter: ["==", ["geometry-type"], "Polygon"],
        paint: {
          "line-color": REQUEST,
          "line-width": 2.5,
          "line-dasharray": [2, 1.5],
        },
      });
      map.addLayer({
        id: "gctp-request-circle-center",
        type: "circle",
        source: "gctp-request-circle",
        filter: ["==", ["geometry-type"], "Point"],
        paint: {
          "circle-radius": 5,
          "circle-color": REQUEST,
          "circle-stroke-color": "#ffffff",
          "circle-stroke-width": 2,
        },
      });
      applyLayerOrder(map);
    }
  }, [map, ready, center, radiusM]);
  return null;
}

/** Frame the covered regions once they've loaded. */
function FitToCoverage({ coverage }: { coverage: Coverage | null }): null {
  const { map, ready } = useMap();
  const bounds = useMemo(() => {
    if (!coverage || coverage.regions.length === 0) return null;
    let [w, s, e, n] = [180, 90, -180, -90];
    for (const r of coverage.regions)
      for (const poly of r.geometry.coordinates)
        for (const [x, y] of poly[0] ?? []) {
          w = Math.min(w, x);
          e = Math.max(e, x);
          s = Math.min(s, y);
          n = Math.max(n, y);
        }
    return [
      [w, s],
      [e, n],
    ] as [[number, number], [number, number]];
  }, [coverage]);
  useEffect(() => {
    if (!ready || !bounds) return;
    map.fitBounds(bounds, { padding: 40, duration: 0, maxZoom: 8 });
  }, [map, ready, bounds]);
  return null;
}
