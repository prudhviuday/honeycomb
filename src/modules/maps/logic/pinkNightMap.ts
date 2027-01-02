import type { Feature, LineString, MultiLineString } from "geojson";
import type {
  ExpressionSpecification, GeoJSONSource, LineLayerSpecification, Map as MapLibreMap,
  MapSourceDataEvent, VectorTileSource,
} from "maplibre-gl";
import {
  buildGlowingStreets, groupStreetActivity, PINK_MIN_ZOOM,
} from "./pinkNightActivity.ts";
import type { HeatmapPoint } from "@/modules/maps/types";

const BASE_SOURCE = "openmaptiles";
const STREET_SOURCE = "campaign-activity-streets";
const NIGHT_HALO = "night-street-halo";
const HALO = "activity-street-halo";
const BODY = "activity-street-light";
const CORE = "activity-street-core";
const MAX_CACHED_COVERAGES = 4;
const EMPTY_STREETS: ReturnType<typeof buildGlowingStreets> = { type: "FeatureCollection", features: [] };
const majorRoads = ["motorway", "trunk", "primary"];
const connectingRoads = ["secondary", "tertiary"];
const localRoads = ["minor", "residential", "unclassified", "living_street", "service"];
const roadFilter: LineLayerSpecification["filter"] = [
  "in", ["get", "class"], ["literal", [...majorRoads, ...connectingRoads, ...localRoads]],
];
const roadColor = (major: string, connecting: string, local: string): ExpressionSpecification => [
  "match", ["get", "class"], majorRoads, major, connectingRoads, connecting, local,
];

export const pinkActivityColors: ExpressionSpecification = [
  "interpolate", ["linear"], ["heatmap-density"],
  0, "rgba(0,0,0,0)", 0.18, "rgba(111,21,70,0.18)", 0.4, "rgba(168,61,107,0.34)",
  0.65, "rgba(234,95,149,0.62)", 0.85, "rgba(255,148,186,0.85)", 1, "#ffc8dc",
];

export function applyPinkNightPalette(map: MapLibreMap) {
  for (const layer of map.getStyle().layers) {
    if (layer.type === "background") {
      map.setPaintProperty(layer.id, "background-color", "#101921");
      continue;
    }
    if (!("source-layer" in layer) || !("source" in layer) || layer.source !== BASE_SOURCE) continue;
    const sourceLayer = layer["source-layer"];

    if (layer.type === "fill") {
      const fills: Record<string, string> = {
        water: "#123641", landuse: "#162328", landcover: "#18292e",
        park: "#193331", building: "#28313b", transportation: "#26303a",
      };
      if (sourceLayer && fills[sourceLayer]) map.setPaintProperty(layer.id, "fill-color", fills[sourceLayer]);
    }

    if (layer.type === "line" && sourceLayer === "transportation") {
      map.setPaintProperty(layer.id, "line-color", "#27323d");
    }
    if (layer.type === "line" && sourceLayer === "waterway") {
      map.setPaintProperty(layer.id, "line-color", "#1c4552");
    }
    if (layer.type === "symbol" && layer.layout?.["text-field"]) {
      if (sourceLayer === "place" || sourceLayer === "transportation_name") {
        map.setPaintProperty(layer.id, "text-color", sourceLayer === "place" ? "#d0dce6" : "#aeb9c6");
        map.setPaintProperty(layer.id, "text-halo-color", "#101921");
      }
    }
  }
}

export function addPinkStreetLayers(map: MapLibreMap) {
  const baseLayers = map.getStyle().layers;
  // Keep the glow above every base road pass and under the remaining labels.
  let lastRoadIndex = -1;
  baseLayers.forEach((layer, index) => {
    if (layer.type === "line" && layer.source === BASE_SOURCE && layer["source-layer"] === "transportation") {
      lastRoadIndex = index;
    }
  });
  const before = baseLayers.slice(lastRoadIndex + 1).find((layer) => layer.type === "symbol")?.id;
  // Render the street lighting directly from the vector tiles. Campaign activity
  // adds a separate white-pink highlight over nearby segments.
  const nightRoads: LineLayerSpecification[] = [
    {
      id: NIGHT_HALO,
      type: "line", source: BASE_SOURCE, "source-layer": "transportation", minzoom: 7,
      filter: roadFilter,
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": roadColor("#e22b81", "#c02570", "#7e2557"),
        "line-width": ["interpolate", ["linear"], ["zoom"], 7, 1, 12, 5, 15, 7, 18, 11],
        "line-blur": 3,
        "line-opacity": ["interpolate", ["linear"], ["zoom"],
          7, 0.12, 12, ["match", ["get", "class"], majorRoads, 0.54, connectingRoads, 0.36, 0.09],
          16, ["match", ["get", "class"], majorRoads, 0.57, connectingRoads, 0.45, 0.18]],
      },
    },
    {
      id: "night-street-core",
      type: "line", source: BASE_SOURCE, "source-layer": "transportation", minzoom: 7,
      filter: roadFilter,
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": roadColor("#ff83b5", "#ed5398", "#a83370"),
        "line-width": ["interpolate", ["linear"], ["zoom"], 7, 0.3, 12, 1.15, 15, 1.7, 18, 2.65],
        "line-opacity": ["interpolate", ["linear"], ["zoom"],
          7, 0.33, 12, ["match", ["get", "class"], majorRoads, 0.93, connectingRoads, 0.73, 0.24],
          16, ["match", ["get", "class"], majorRoads, 0.95, connectingRoads, 0.85, 0.39]],
      },
    },
  ];
  if (map.getSource(BASE_SOURCE)) {
    for (const layer of nightRoads) map.addLayer(layer, before);
  }
  map.addSource(STREET_SOURCE, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  const layers: { id: string; width: number; blur: number; colors: [string, string, string] }[] = [
    { id: HALO, width: 8, blur: 3, colors: ["#bb326d", "#f34d91", "#ff76ac"] },
    { id: BODY, width: 2.7, blur: 0.6, colors: ["#c94d84", "#f678a8", "#ff9ec6"] },
    { id: CORE, width: 1.0, blur: 0, colors: ["#e478a2", "#ffa4c5", "#fff0f6"] },
  ];
  for (const { id, width, blur, colors } of layers) {
    const layer: LineLayerSpecification = {
      id, type: "line", source: STREET_SOURCE, minzoom: PINK_MIN_ZOOM,
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-width": ["interpolate", ["linear"], ["zoom"], 11, width * .65, 14, width, 18, width * 1.2],
        "line-blur": blur,
        "line-color": ["match", ["get", "tier"], 3, colors[2], 2, colors[1], colors[0]],
      },
    };
    map.addLayer(layer, before);
  }
}

export function setPinkStreetDetail(map: MapLibreMap, liteMode: boolean) {
  for (const id of [NIGHT_HALO, HALO, BODY, CORE]) {
    if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", liteMode ? "none" : "visible");
  }
  if (liteMode) {
    const source = map.getSource<GeoJSONSource>(STREET_SOURCE);
    source?.setData({ type: "FeatureCollection", features: [] });
  }
}

export function setPinkStreetIntensity(map: MapLibreMap, scale: number, falloff: number) {
  if (!map.getLayer(HALO)) return;
  const base = Math.max(0, Math.min(1, scale));
  const lowZoom = 0.48 + 0.38 * (1 - falloff);
  for (const [id, peak] of [[HALO, 0.46], [BODY, 0.83], [CORE, 0.9]] as const) {
    map.setPaintProperty(id, "line-opacity", [
      "interpolate", ["linear"], ["zoom"], PINK_MIN_ZOOM, 0,
      11.5, base * peak * lowZoom, 13.5, base * peak, 16.5, base * peak * 0.72,
      18, base * peak * 0.46,
    ]);
  }
}

export function trackPinkStreets(map: MapLibreMap, points: HeatmapPoint[]) {
  const cells = groupStreetActivity(points);
  if (!cells.size) {
    map.getSource<GeoJSONSource>(STREET_SOURCE)?.setData(EMPTY_STREETS);
    return;
  }
  // Keep coverage snapshots local to this set of activity points. Changing
  // campaign data or leaving Full mode discards them with the tracker.
  const cache = new Map<string, { tiles: Set<string>; network: ReturnType<typeof buildGlowingStreets> }>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let published: ReturnType<typeof buildGlowingStreets> | undefined;
  const publish = (source: GeoJSONSource, network: ReturnType<typeof buildGlowingStreets>) => {
    const next = network.features.length ? network : EMPTY_STREETS;
    if (next === published) return;
    source.setData(next);
    published = next;
  };

  const update = () => {
    const source = map.getSource<GeoJSONSource>(STREET_SOURCE);
    if (!source || map.isMoving()) return;
    const bounds = map.getBounds();
    const margin = 0.012;
    const centerLongitude = bounds.getCenter().lng;
    const basemap = map.getSource<VectorTileSource>(BASE_SOURCE);
    const roadsAvailable = map.getZoom() >= PINK_MIN_ZOOM && basemap &&
      points.some(({ longitude, latitude }) => {
        const wrappedLongitude = longitude + 360 * Math.round((centerLongitude - longitude) / 360);
        return wrappedLongitude >= bounds.getWest() - margin && wrappedLongitude <= bounds.getEast() + margin &&
          latitude >= bounds.getSouth() - margin && latitude <= bounds.getNorth() + margin;
      });

    if (!roadsAvailable || !basemap) {
      publish(source, EMPTY_STREETS);
      return;
    }
    // A query made while tiles are loading can include temporary parent tiles.
    // Keep the last glow until the basemap settles and only cache complete views.
    if (!map.isSourceLoaded(BASE_SOURCE)) return;
    const tiles = new Set(map.coveringTiles({
      tileSize: basemap.tileSize, minzoom: basemap.minzoom, maxzoom: basemap.maxzoom,
    }).map(({ canonical }) => canonical.key));
    const key = [...tiles].sort().join("/");
    const cached = cache.get(key);
    if (cached) {
      cache.delete(key);
      cache.set(key, cached);
      publish(source, cached.network);
      return;
    }

    const roads = map.querySourceFeatures(BASE_SOURCE, {
      sourceLayer: "transportation",
      filter: roadFilter,
    }).filter((feature): feature is typeof feature & Feature<LineString | MultiLineString> =>
      feature.geometry.type === "LineString" || feature.geometry.type === "MultiLineString");

    const network = buildGlowingStreets(roads, cells);
    cache.set(key, { tiles, network });
    if (cache.size > MAX_CACHED_COVERAGES) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    publish(source, network);
  };
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(update, 100);
  };
  const tilesLoaded = (event: MapSourceDataEvent) => {
    if (event.sourceId !== BASE_SOURCE) return;
    if (event.sourceDataChanged || event.sourceDataType === "metadata" ||
      (event.sourceDataType === "content" && !event.coord)) {
      cache.clear();
    } else if (event.coord) {
      for (const [key, snapshot] of cache) {
        if (snapshot.tiles.has(event.coord.canonical.key)) cache.delete(key);
      }
    }
    if (event.isSourceLoaded) schedule();
  };
  if (map.getSource(STREET_SOURCE)) schedule();
  else map.once("load", schedule);
  map.on("moveend", schedule);
  map.on("sourcedata", tilesLoaded);

  return () => {
    clearTimeout(timer);
    map.off("load", schedule);
    map.off("moveend", schedule);
    map.off("sourcedata", tilesLoaded);
  };
}
