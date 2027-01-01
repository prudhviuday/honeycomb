import type { Feature, LineString, MultiLineString } from "geojson";
import type { ExpressionSpecification, GeoJSONSource, LineLayerSpecification, Map } from "maplibre-gl";
import {
  buildGlowingStreets, groupHyderabadActivity, overlapsHyderabad, PINK_MIN_ZOOM,
} from "./pinkNightActivity";
import type { HeatmapPoint } from "@/modules/maps/types";

const BASE_SOURCE = "openmaptiles";
const STREET_SOURCE = "hyderabad-campaign-streets";
const HALO = "hyderabad-street-halo";
const BODY = "hyderabad-street-light";
const CORE = "hyderabad-street-core";
const roadClasses = ["motorway", "trunk", "primary", "secondary", "tertiary",
  "minor", "residential", "unclassified", "living_street", "service"];

export const pinkActivityColors: ExpressionSpecification = [
  "interpolate", ["linear"], ["heatmap-density"],
  0, "rgba(0,0,0,0)", 0.18, "rgba(111,21,70,0.18)", 0.4, "rgba(168,61,107,0.34)",
  0.65, "rgba(234,95,149,0.62)", 0.85, "rgba(255,148,186,0.85)", 1, "#ffc8dc",
];

export function applyPinkNightPalette(map: Map) {
  for (const layer of map.getStyle().layers) {
    if (layer.type === "background") {
      map.setPaintProperty(layer.id, "background-color", "#101c23");
      continue;
    }
    if (!("source-layer" in layer) || !("source" in layer) || layer.source !== BASE_SOURCE) continue;
    const sourceLayer = layer["source-layer"];

    if (layer.type === "fill") {
      const fills: Record<string, string> = {
        water: "#153946", landuse: "#17292c", landcover: "#152528",
        park: "#192f31", building: "#26343b", transportation: "#26343b",
      };
      if (sourceLayer && fills[sourceLayer]) map.setPaintProperty(layer.id, "fill-color", fills[sourceLayer]);
    }

    if (layer.type === "line" && sourceLayer === "transportation") {
      const color: ExpressionSpecification = ["match", ["get", "class"],
        ["motorway", "trunk", "primary"], "#27383e", "#1f3037"];
      map.setPaintProperty(layer.id, "line-color", color);
    }
    if (layer.type === "line" && sourceLayer === "waterway") {
      map.setPaintProperty(layer.id, "line-color", "#1c4552");
    }
  }
}

export function addPinkStreetLayers(map: Map) {
  const baseLayers = map.getStyle().layers;
  // Keep the glow above every base road pass and under the remaining labels.
  let lastRoadIndex = -1;
  baseLayers.forEach((layer, index) => {
    if (layer.type === "line" && layer.source === BASE_SOURCE && layer["source-layer"] === "transportation") {
      lastRoadIndex = index;
    }
  });
  const before = baseLayers.slice(lastRoadIndex + 1).find((layer) => layer.type === "symbol")?.id;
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

export function setPinkStreetIntensity(map: Map, scale: number, falloff: number) {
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

export function trackPinkStreets(map: Map, points: HeatmapPoint[]) {
  const cells = groupHyderabadActivity(points);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cleared = false;
  const update = () => {
    const source = map.getSource(STREET_SOURCE) as GeoJSONSource | undefined;
    if (!source) return;
    const bounds = map.getBounds();
    const roadsAvailable = cells.size && map.getZoom() >= PINK_MIN_ZOOM && map.getSource(BASE_SOURCE) &&
      overlapsHyderabad({ west: bounds.getWest(), east: bounds.getEast(), south: bounds.getSouth(), north: bounds.getNorth() });

    if (!roadsAvailable) {
      // Always clear the source on the first update, including after the campaign changes.
      if (!cleared) source.setData({ type: "FeatureCollection", features: [] });
      cleared = true;
      return;
    }
    const roads = map.querySourceFeatures(BASE_SOURCE, {
      sourceLayer: "transportation",
      filter: ["in", ["get", "class"], ["literal", roadClasses]],
    }).filter((feature): feature is typeof feature & Feature<LineString | MultiLineString> =>
      feature.geometry.type === "LineString" || feature.geometry.type === "MultiLineString");

    const network = buildGlowingStreets(roads, cells);
    if (!cleared || network.features.length) source.setData(network);
    cleared = network.features.length === 0;
  };
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(update, 100);
  };
  const tilesLoaded = (event: { sourceId?: string; isSourceLoaded?: boolean }) => {
    if (event.sourceId === BASE_SOURCE && event.isSourceLoaded) schedule();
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
