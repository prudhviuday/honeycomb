import { useEffect, useRef, useState } from "react";
import { Minus, Navigation, Plus } from "lucide-react";
import * as maplibregl from "maplibre-gl";
import { setWorkerUrl } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";

setWorkerUrl(workerUrl);

import {
  honeybadgerMapStyle,
  honeycombBuildingLayer,
} from "@/modules/maps/logic/mapStyle";
import {
  addPinkStreetLayers, applyPinkNightPalette, pinkActivityColors,
  setPinkStreetDetail, setPinkStreetIntensity, trackPinkStreets,
} from "@/modules/maps/logic/pinkNightMap";
import type { MapFeature } from "@/modules/maps/logic/mapData";
import { demoLocationsPerBatch, type DemoHeatmapCity } from "@/modules/maps/logic/demoHeatmap";
import type { Scan, HeatmapPoint } from "@/modules/maps/types";
import { createCampaignMarker, createUserMarker } from "@/lib/mapMarkers";

interface Props {
  features: MapFeature[];
  activityScans: Scan[];
  generalHeatmap: HeatmapPoint[];
  campaignHeatmap: HeatmapPoint[];
  userLocation: { lng: number; lat: number } | null;
  onMarkerClick: (feature: MapFeature) => void;
  onMapClick: () => void;
  fitActivity?: boolean;
  nightStreets?: boolean;
  campaignId?: string;
  campaignCenter?: { lng: number; lat: number };
  demoHeatmap?: boolean;
  demoCity?: DemoHeatmapCity;
  fitFeatures?: boolean;
  heatIntensityScale?: number;
  zoomFalloffSpeed?: number;
  heatRadiusScale?: number;
  heatZoomRadiusGrowth?: number;
}

const CHENNAI: [number, number] = [80.2707, 13.0827];
const DETAILED_MAX_ZOOM = 18;
const GENERAL_HEAT_SOURCE = "honeycomb-general-location-heat";
const CAMPAIGN_HEAT_SOURCE = "honeycomb-campaign-location-heat";
const GENERAL_HEAT_LAYER = "honeycomb-general-location-heat-layer";
const CAMPAIGN_HEAT_LAYER = "honeycomb-campaign-location-heat-layer";
const NIGHT_CITY_ZOOM = 12.6;
const LITE_PIXEL_RATIO = 1.5;
const MAP_QUALITY_KEY = "honeycomb-map-quality";

function storedLiteMode() {
  try {
    return localStorage.getItem(MAP_QUALITY_KEY) === "lite";
  } catch {
    return false;
  }
}

function nightCamera(width: number, liteMode: boolean) {
  if (liteMode) return { pitch: width < 600 ? 22 : 30, bearing: -6 };
  return { pitch: width < 600 ? 43 : 57, bearing: -14 };
}

function buildHeatmapGeoJSON(points: HeatmapPoint[]): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: points
      .filter(
        (point) =>
          Number.isFinite(Number(point.latitude)) &&
          Number.isFinite(Number(point.longitude)) &&
          Number.isFinite(Number(point.weight)),
      )
      .map((point, index) => ({
        type: "Feature" as const,
        id: `heat-${index}-${point.latitude}-${point.longitude}`,
        geometry: {
          type: "Point" as const,
          coordinates: [Number(point.longitude), Number(point.latitude)],
        },
        properties: { weight: Number(point.weight) },
      })),
  };
}

const GENERAL_INTENSITY_STOPS: Array<[number, number]> = [
  [0, 0.75], [2, 0.75], [5, 0.95], [8, 1.2], [11, 1.45], [14, 1.7], [18, 2.0],
];
const CAMPAIGN_INTENSITY_STOPS: Array<[number, number]> = [
  [7, 0.95], [9, 1.15], [11, 1.45], [14, 1.8], [18, 2.1],
];

function buildIntensityExpression(
  stops: Array<[number, number]>,
  scale: number,
  falloffSpeed: number,
): maplibregl.ExpressionSpecification {
  const adjustedStops: (number | string)[] = [];
  // UI controls use a normalized 0–1 range. Map it to the previous tuning
  // range so the slider endpoints provide full control without changing the
  // look at the default setting.
  const effectiveFalloffSpeed = 0.4 + Math.max(0, Math.min(1, falloffSpeed)) * 2.4;
  const effectiveIntensityScale = Math.max(0, Math.min(1, scale)) * 1.05;
  for (const [zoom, baseIntensity] of stops) {
    const zoomProgress = Math.max(0, Math.min(1, zoom / DETAILED_MAX_ZOOM));
    const lowZoomReduction = 0.48 * Math.pow(1 - zoomProgress, effectiveFalloffSpeed);
    adjustedStops.push(zoom, Number((baseIntensity * effectiveIntensityScale * (1 - lowZoomReduction)).toFixed(3)));
  }
  return ["interpolate", ["linear"], ["zoom"], ...adjustedStops] as maplibregl.ExpressionSpecification;
}

function applyHeatmapIntensity(
  map: maplibregl.Map,
  scale: number,
  falloffSpeed: number,
  demoBatchCount: number,
) {
  // At country scale a city's sample points overlap on screen. Normalize their
  // combined contribution so adding batches doesn't turn the glow into a disk.
  const generalStops: Array<[number, number]> = demoBatchCount
    ? [[0, 0.15 / demoBatchCount], [5, 0.22 / demoBatchCount], [8, 0.36 / demoBatchCount],
      [9.5, 0.65 / demoBatchCount], [12, 1.55], [14, 1.7], [18, 2]]
    : GENERAL_INTENSITY_STOPS;
  if (map.getLayer(GENERAL_HEAT_LAYER)) {
    map.setPaintProperty(
      GENERAL_HEAT_LAYER,
      "heatmap-intensity",
      buildIntensityExpression(generalStops, scale, falloffSpeed),
    );
  }
  if (map.getLayer(CAMPAIGN_HEAT_LAYER)) {
    map.setPaintProperty(
      CAMPAIGN_HEAT_LAYER,
      "heatmap-intensity",
      buildIntensityExpression(CAMPAIGN_INTENSITY_STOPS, scale, falloffSpeed),
    );
  }
}

function buildRadiusExpression(
  radiusScale: number,
  zoomRadiusGrowth: number,
  baseRadius: number,
  compactOverview = false,
): maplibregl.ExpressionSpecification {
  const overallMultiplier = 0.2 + Math.max(0, Math.min(1, radiusScale)) * 2.8;
  const growth = Math.max(0, Math.min(1, zoomRadiusGrowth));
  // Keep points compact at street zoom; expand their influence at city/state/country zoom.
  const stops: Array<[number, number]> = [
    [2, baseRadius * (1 + growth * 4)],
    [5, baseRadius * (1 + growth * 3.2)],
    [8, baseRadius * (1 + growth * 2.2)],
    [11, baseRadius * (1 + growth * 1.2)],
    [14, baseRadius * (1 + growth * 0.4)],
    [18, baseRadius],
  ];
  const adjustedStops: (number | string)[] = [];
  for (const [zoom, radius] of stops) {
    const scaledRadius = radius * overallMultiplier;
    const overviewRadius = Math.min(zoom <= 5 ? 18 : 26, scaledRadius * 0.68);
    adjustedStops.push(zoom, Number((compactOverview && zoom <= 8 ? overviewRadius : scaledRadius).toFixed(2)));
  }
  return ["interpolate", ["linear"], ["zoom"], ...adjustedStops] as maplibregl.ExpressionSpecification;
}

function applyHeatmapControls(
  map: maplibregl.Map,
  intensityScale: number,
  falloffSpeed: number,
  radiusScale: number,
  zoomRadiusGrowth: number,
  demoHeatmap = false,
) {
  // Use a deliberately wide pixel range so moving the slider is visibly
  // different even when many nearby points blend into one heat area.
  if (map.getLayer(GENERAL_HEAT_LAYER)) {
    map.setPaintProperty(
      GENERAL_HEAT_LAYER,
      "heatmap-radius",
      buildRadiusExpression(radiusScale, zoomRadiusGrowth, demoHeatmap ? 14 : 20, demoHeatmap),
    );
  }
  if (map.getLayer(CAMPAIGN_HEAT_LAYER)) {
    map.setPaintProperty(
      CAMPAIGN_HEAT_LAYER,
      "heatmap-radius",
      buildRadiusExpression(radiusScale, zoomRadiusGrowth, 18),
    );
  }
}

function addHeatmapLayers(
  map: maplibregl.Map,
  generalHeatmap: HeatmapPoint[],
  campaignHeatmap: HeatmapPoint[],
  heatIntensityScale: number,
  zoomFalloffSpeed: number,
) {
  if (!map.getSource(GENERAL_HEAT_SOURCE)) {
    map.addSource(GENERAL_HEAT_SOURCE, {
      type: "geojson",
      data: buildHeatmapGeoJSON(generalHeatmap),
    });
  }

  if (!map.getSource(CAMPAIGN_HEAT_SOURCE)) {
    map.addSource(CAMPAIGN_HEAT_SOURCE, {
      type: "geojson",
      data: buildHeatmapGeoJSON(campaignHeatmap),
    });
  }

  const firstSymbolLayer = map
    .getStyle()
    .layers?.find((layer) => layer.type === "symbol")?.id;

  if (!map.getLayer(GENERAL_HEAT_LAYER)) {
    map.addLayer(
      {
        id: GENERAL_HEAT_LAYER,
        type: "heatmap",
        source: GENERAL_HEAT_SOURCE,
        maxzoom: DETAILED_MAX_ZOOM,
        paint: {
          "heatmap-weight": [
            "interpolate",
            ["linear"],
            ["get", "weight"],
            1,
            0.3,
            3,
            0.55,
            8,
            0.8,
            20,
            1,
          ],
          "heatmap-intensity": buildIntensityExpression(
            GENERAL_INTENSITY_STOPS,
            heatIntensityScale,
            zoomFalloffSpeed,
          ),
          "heatmap-radius": [
            "interpolate",
            ["linear"],
            ["zoom"],
            2,
            28,
            5,
            50,
            8,
            72,
            11,
            88,
            14,
            104,
            18,
            120,
          ],
          "heatmap-opacity": [
            "interpolate",
            ["linear"],
            ["zoom"],
            2,
            0.55,
            6,
            0.62,
            10,
            0.68,
            14,
            0.72,
            18,
            0.76,
          ],
          "heatmap-color": [
            "interpolate",
            ["linear"],
            ["heatmap-density"],
            0,
            "rgba(0,0,0,0)",
            0.10,
            "rgba(0,102,255,0.05)",
            0.22,
            "rgba(0,174,255,0.28)",
            0.38,
            "rgba(0,235,255,0.52)",
            0.55,
            "rgba(92,92,255,0.70)",
            0.72,
            "rgba(194,48,255,0.84)",
            0.88,
            "rgba(255,35,177,0.94)",
            1,
            "rgba(255,238,255,0.98)",
          ],
        },
      },
      firstSymbolLayer,
    );
  }

  if (!map.getLayer(CAMPAIGN_HEAT_LAYER)) {
    map.addLayer(
      {
        id: CAMPAIGN_HEAT_LAYER,
        type: "heatmap",
        source: CAMPAIGN_HEAT_SOURCE,
        minzoom: 7,
        maxzoom: DETAILED_MAX_ZOOM,
        paint: {
          "heatmap-weight": [
            "interpolate",
            ["linear"],
            ["get", "weight"],
            1,
            0.55,
            5,
            1,
            20,
            1,
          ],
          "heatmap-intensity": buildIntensityExpression(
            CAMPAIGN_INTENSITY_STOPS,
            heatIntensityScale,
            zoomFalloffSpeed,
          ),
          "heatmap-radius": [
            "interpolate",
            ["linear"],
            ["zoom"],
            7,
            38,
            9,
            50,
            11,
            62,
            14,
            80,
            18,
            98,
          ],
          "heatmap-opacity": 0.78,
          "heatmap-color": [
            "interpolate",
            ["linear"],
            ["heatmap-density"],
            0,
            "rgba(0,102,255,0)",
            0.12,
            "rgba(0,190,255,0.16)",
            0.28,
            "rgba(0,225,255,0.36)",
            0.45,
            "rgba(84,86,255,0.58)",
            0.62,
            "rgba(174,45,255,0.74)",
            0.80,
            "rgba(255,35,180,0.90)",
            0.92,
            "rgba(255,92,202,0.96)",
            1,
            "rgba(255,242,255,1)",
          ],
        },
      },
      firstSymbolLayer,
    );
  }

  (
    map.getSource(GENERAL_HEAT_SOURCE) as maplibregl.GeoJSONSource | undefined
  )?.setData(buildHeatmapGeoJSON(generalHeatmap));

  (
    map.getSource(CAMPAIGN_HEAT_SOURCE) as maplibregl.GeoJSONSource | undefined
  )?.setData(buildHeatmapGeoJSON(campaignHeatmap));
}

function add3DBuildings(map: maplibregl.Map) {
  if (map.getLayer(honeycombBuildingLayer.id)) return;

  const style = map.getStyle();
  const hasBuildingSource = Boolean(style.sources?.openmaptiles);
  if (!hasBuildingSource) return;

  try {
    const firstSymbolLayer = style.layers?.find(
      (layer) => layer.type === "symbol",
    )?.id;
    map.addLayer(honeycombBuildingLayer, firstSymbolLayer);
  } catch {
    // 3D is an enhancement; never let it break the underlying map.
  }
}

export function MapLibreMap({
  features,
  activityScans,
  generalHeatmap,
  campaignHeatmap,
  userLocation,
  onMarkerClick,
  onMapClick,
  fitActivity = false,
  nightStreets = false,
  campaignId,
  campaignCenter,
  demoHeatmap = false,
  demoCity,
  fitFeatures = false,
  heatIntensityScale = 1,
  zoomFalloffSpeed = 1 / 3,
  heatRadiusScale = 2 / 7,
  heatZoomRadiusGrowth = 0.5,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const liveCameraRef = useRef<maplibregl.CameraOptions | null>(null);
  const preferAngledRef = useRef(nightStreets);
  const [angledView, setAngledView] = useState(nightStreets);
  const [liteMode, setLiteMode] = useState(() => nightStreets && storedLiteMode());
  const liteModeRef = useRef(liteMode);
  const userMarkerRef = useRef<maplibregl.Marker | null>(null);
  const onMarkerClickRef = useRef(onMarkerClick);
  const onMapClickRef = useRef(onMapClick);
  const activityScansRef = useRef(activityScans);
  const hasInitializedLocationRef = useRef(false);
  const campaignCameraRef = useRef({ interacted: false, focused: false });
  const campaignLng = campaignCenter?.lng;
  const campaignLat = campaignCenter?.lat;
  const demoBatchCount = demoHeatmap ? Math.max(1, generalHeatmap.length / demoLocationsPerBatch) : 0;

  activityScansRef.current = activityScans;
  onMarkerClickRef.current = onMarkerClick;
  onMapClickRef.current = onMapClick;

  useEffect(() => {
    if (!containerRef.current) return;

    const initialLocation = campaignCenter ?? userLocation;
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: honeybadgerMapStyle,
      center: initialLocation ? [initialLocation.lng, initialLocation.lat] : CHENNAI,
      zoom: nightStreets ? NIGHT_CITY_ZOOM : initialLocation ? 12 : 6,
      minZoom: 0,
      maxZoom: DETAILED_MAX_ZOOM,
      attributionControl: false,
      pixelRatio: liteMode ? Math.min(window.devicePixelRatio, LITE_PIXEL_RATIO) : undefined,
      ...(nightStreets ? nightCamera(containerRef.current.clientWidth, liteMode) : { pitch: 0, bearing: 0 }),
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
    });

    // A narrower field of view keeps tall buildings closer to upright
    // at the edges of the pitched Maps view.
    if (nightStreets) {
      map.setVerticalFieldOfView(24);
      map.on("pitchend", () => setAngledView(map.getPitch() > 0));
    }
    map.touchZoomRotate.disableRotation();
    map.addControl(
      new maplibregl.AttributionControl({ compact: true }),
      "bottom-right",
    );
    map.on("click", () => onMapClickRef.current());
    map.on("movestart", (event) => {
      if (event.originalEvent) campaignCameraRef.current.interacted = true;
    });
    mapRef.current = map;

    const addActivityLayers = () => {
      if (nightStreets) applyPinkNightPalette(map);
      add3DBuildings(map);
      addHeatmapLayers(
        map,
        generalHeatmap,
        campaignHeatmap,
        heatIntensityScale,
        zoomFalloffSpeed,
      );
      applyHeatmapControls(map, heatIntensityScale, zoomFalloffSpeed, heatRadiusScale, heatZoomRadiusGrowth);
      if (nightStreets) {
        map.setPaintProperty(GENERAL_HEAT_LAYER, "heatmap-color", pinkActivityColors);
        map.setPaintProperty(GENERAL_HEAT_LAYER, "heatmap-opacity", 0.12);
        map.setPaintProperty(CAMPAIGN_HEAT_LAYER, "heatmap-color", pinkActivityColors);
        map.setPaintProperty(CAMPAIGN_HEAT_LAYER, "heatmap-opacity", 0.23);
        addPinkStreetLayers(map);
        setPinkStreetIntensity(map, heatIntensityScale, zoomFalloffSpeed);
      }
    };

    map.once("load", addActivityLayers);

    return () => {
      map.remove();
      mapRef.current = null;
      userMarkerRef.current = null;
    };
  }, []);

  useEffect(() => {
    campaignCameraRef.current = { interacted: false, focused: false };
  }, [campaignId]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !nightStreets) return;

    let resolution: MediaQueryList | undefined;
    const syncPixelRatio = () => {
      const ratio = window.devicePixelRatio;
      map.setPixelRatio(liteMode ? Math.min(ratio, LITE_PIXEL_RATIO) : ratio);
      resolution?.removeEventListener("change", syncPixelRatio);
      resolution = window.matchMedia(`(resolution: ${ratio}dppx)`);
      resolution.addEventListener("change", syncPixelRatio);
    };

    syncPixelRatio();
    return () => resolution?.removeEventListener("change", syncPixelRatio);
  }, [liteMode, nightStreets]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !nightStreets) return;
    const update = () => {
      setPinkStreetDetail(map, liteMode);
      if (map.getLayer(honeycombBuildingLayer.id)) {
        map.setLayoutProperty(honeycombBuildingLayer.id, "visibility", liteMode ? "none" : "visible");
      }
    };
    if (map.getLayer(GENERAL_HEAT_LAYER)) update();
    else map.once("load", update);
    return () => { map.off("load", update); };
  }, [liteMode, nightStreets]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const applyWhenReady = () => {
      applyHeatmapIntensity(map, heatIntensityScale, zoomFalloffSpeed, demoBatchCount);
      if (nightStreets && !liteMode) setPinkStreetIntensity(map, heatIntensityScale, zoomFalloffSpeed);
    };
    if (map.getLayer(GENERAL_HEAT_LAYER)) applyWhenReady();
    else map.once("load", applyWhenReady);
    return () => {
      map.off("load", applyWhenReady);
    };
  }, [heatIntensityScale, zoomFalloffSpeed, nightStreets, demoBatchCount, liteMode]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !nightStreets || liteMode) return;
    return trackPinkStreets(map, campaignHeatmap);
  }, [campaignHeatmap, nightStreets, liteMode]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !nightStreets) return;
    const update = () => {
      // Keep the detailed campaign layer from doubling the demo overview glow.
      map.setPaintProperty(GENERAL_HEAT_LAYER, "heatmap-opacity", demoHeatmap
        ? ["interpolate", ["linear"], ["zoom"], 3, 0.42, 5, 0.65, 8, 0.68, 12, 0.44, 16, 0.3]
        : 0.12);
      map.setPaintProperty(CAMPAIGN_HEAT_LAYER, "heatmap-opacity", demoHeatmap
        ? ["interpolate", ["linear"], ["zoom"], 9, 0, 11, 0.23]
        : 0.23);
    };
    if (map.getLayer(GENERAL_HEAT_LAYER)) update();
    else map.once("load", update);
    return () => { map.off("load", update); };
  }, [demoHeatmap, nightStreets]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!demoHeatmap) {
      if (liveCameraRef.current) {
        preferAngledRef.current = (liveCameraRef.current.pitch ?? 0) > 0;
        map.jumpTo({
          ...liveCameraRef.current,
          ...(preferAngledRef.current && nightCamera(map.getContainer().clientWidth, liteModeRef.current)),
        });
      }
      liveCameraRef.current = null;
      return;
    }
    liveCameraRef.current ??= {
      center: map.getCenter(), zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing(),
    };
    if (demoCity) {
      map.easeTo({
        center: [demoCity.longitude, demoCity.latitude],
        zoom: NIGHT_CITY_ZOOM,
        ...(preferAngledRef.current ? nightCamera(map.getContainer().clientWidth, liteModeRef.current) : { pitch: 0, bearing: 0 }),
        duration: 550,
      });
    } else {
      map.fitBounds([[71.8, 12.4], [89.0, 29.2]], {
        padding: { top: 84, bottom: 90, left: 28, right: 28 },
        pitch: 0,
        bearing: 0,
        maxZoom: 5.9,
        duration: 550,
      });
    }
  }, [demoHeatmap, demoCity]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    // The style can report as loaded before our custom heat layers are added.
    // Checking only isStyleLoaded() can therefore drop slider changes during
    // startup; wait for the custom layers themselves to exist.
    const applyWhenReady = () => {
      const hasHeatLayer =
        Boolean(map.getLayer(GENERAL_HEAT_LAYER)) ||
        Boolean(map.getLayer(CAMPAIGN_HEAT_LAYER));

      if (!hasHeatLayer) {
        map.once("load", applyWhenReady);
        return;
      }

      applyHeatmapControls(
        map,
        heatIntensityScale,
        zoomFalloffSpeed,
        heatRadiusScale,
        heatZoomRadiusGrowth,
        demoHeatmap,
      );
      map.triggerRepaint();
    };

    applyWhenReady();
    return () => {
      map.off("load", applyWhenReady);
    };
  }, [heatIntensityScale, zoomFalloffSpeed, heatRadiusScale, heatZoomRadiusGrowth, demoHeatmap]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const update = () => {
      (
        map.getSource(GENERAL_HEAT_SOURCE) as
          maplibregl.GeoJSONSource | undefined
      )?.setData(buildHeatmapGeoJSON(generalHeatmap));

      (
        map.getSource(CAMPAIGN_HEAT_SOURCE) as
          maplibregl.GeoJSONSource | undefined
      )?.setData(buildHeatmapGeoJSON(campaignHeatmap));
    };
    if (map.getSource(GENERAL_HEAT_SOURCE)) update();
    else map.once("load", update);
    return () => {
      map.off("load", update);
    };
  }, [activityScans, generalHeatmap, campaignHeatmap]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    let markers: maplibregl.Marker[] = [];
    const addMarkers = () => {
      markers = features.map((feature) =>
        createCampaignMarker(
          map,
          feature.location.longitude,
          feature.location.latitude,
          feature.category,
          feature.isScanned,
          () => {
            campaignCameraRef.current.interacted = true;
            onMarkerClickRef.current(feature);
            map.easeTo({
              center: [feature.location.longitude, feature.location.latitude],
              zoom: Math.max(map.getZoom(), 14),
              pitch: nightStreets ? map.getPitch() : 55,
              duration: 600,
            });
          },
        ),
      );
    };
    if (map.getSource(GENERAL_HEAT_SOURCE)) addMarkers();
    else map.once("load", addMarkers);
    return () => {
      map.off("load", addMarkers);
      markers.forEach((marker) => marker.remove());
    };
  }, [features, nightStreets]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    userMarkerRef.current?.remove();
    if (!userLocation) {
      userMarkerRef.current = null;
      return;
    }
    userMarkerRef.current = createUserMarker(
      map,
      userLocation.lng,
      userLocation.lat,
    ).marker;
  }, [userLocation]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !userLocation || campaignCenter || demoHeatmap || hasInitializedLocationRef.current) return;

    const centerOnUser = () => {
      if (hasInitializedLocationRef.current || (nightStreets && campaignCameraRef.current.interacted)) return;
      hasInitializedLocationRef.current = true;
      map.flyTo({
        center: [userLocation.lng, userLocation.lat],
        zoom: 12,
        pitch: map.getPitch(),
        bearing: map.getBearing(),
        duration: 650,
      });
    };

    if (map.getSource(GENERAL_HEAT_SOURCE)) centerOnUser();
    else map.once("load", centerOnUser);

    return () => {
      map.off("load", centerOnUser);
    };
  }, [userLocation, campaignCenter, demoHeatmap, nightStreets]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !campaignId || campaignLng === undefined || campaignLat === undefined || demoHeatmap) return;

    const focusVenue = () => {
      const camera = campaignCameraRef.current;
      if (camera.interacted || camera.focused) return;
      camera.focused = true;
      map.easeTo({ center: [campaignLng, campaignLat], duration: 400 });
    };

    if (map.getSource(GENERAL_HEAT_SOURCE)) focusVenue();
    else map.once("load", focusVenue);
    return () => { map.off("load", focusVenue); };
  }, [campaignId, campaignLng, campaignLat, demoHeatmap]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !fitActivity || !campaignHeatmap.length) return;
    const fit = () => {
      const bounds = new maplibregl.LngLatBounds();
      campaignHeatmap.forEach((p) => bounds.extend([p.longitude, p.latitude]));
      map.fitBounds(bounds, { padding: 40, maxZoom: 14, duration: 400 });
    };
    if (map.getSource(GENERAL_HEAT_SOURCE)) fit();
    else map.once("load", fit);
    return () => {
      map.off("load", fit);
    };
  }, [campaignHeatmap, fitActivity]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !fitFeatures || !features.length) return;

    const fit = () => {
      const bounds = new maplibregl.LngLatBounds();

      features.forEach((feature) => {
        bounds.extend([
          feature.location.longitude,
          feature.location.latitude,
        ]);
      });

      if (!bounds.isEmpty()) {
        map.fitBounds(bounds, {
          padding: 44,
          maxZoom: 13.5,
          duration: 500,
        });
      }
    };

    if (map.getSource(GENERAL_HEAT_SOURCE)) fit();
    else map.once("load", fit);

    return () => {
      map.off("load", fit);
    };
  }, [features, fitFeatures]);

  const toggleAngle = () => {
    const map = mapRef.current;
    if (!map) return;
    campaignCameraRef.current.interacted = true;
    const useAngle = map.getPitch() < 1;
    preferAngledRef.current = useAngle;
    map.easeTo({ ...(useAngle ? nightCamera(map.getContainer().clientWidth, liteMode) : { pitch: 0, bearing: 0 }), duration: 500 });
  };

  const centerOnLocation = () => {
    const map = mapRef.current;
    if (!map || !userLocation) return;
    campaignCameraRef.current.interacted = true;
    map.flyTo({ center: userLocation, zoom: Math.max(map.getZoom(), 12), duration: 650 });
  };

  const zoomMap = (step: number) => {
    const map = mapRef.current;
    if (!map) return;
    campaignCameraRef.current.interacted = true;
    map.zoomTo(map.getZoom() + step);
  };

  const toggleLiteMode = () => {
    const next = !liteMode;
    liteModeRef.current = next;
    setLiteMode(next);
    const map = mapRef.current;
    if (map && map.getPitch() > 0) {
      map.easeTo({ ...nightCamera(map.getContainer().clientWidth, next), duration: 300 });
    }
    try {
      localStorage.setItem(MAP_QUALITY_KEY, next ? "lite" : "full");
    } catch {
      // The switch still works for the current map when storage is unavailable.
    }
  };

  return (
    <>
      <div ref={containerRef} className="absolute inset-0" />
      {nightStreets && (
        <nav className="map-view__tools" aria-label="Map view controls">
          <button type="button" aria-label="Zoom in" title="Zoom in" onClick={() => zoomMap(1)}>
            <Plus className="h-4 w-4" />
          </button>
          <button type="button" aria-label="Zoom out" title="Zoom out" onClick={() => zoomMap(-1)}>
            <Minus className="h-4 w-4" />
          </button>
          <button
            type="button"
            aria-label={angledView ? "Switch to flat map" : "Switch to angled map"}
            title={angledView ? "Switch to flat map" : "Switch to angled map"}
            onClick={toggleAngle}
          >
            {angledView ? "2D" : "3D"}
          </button>
          {userLocation && (
            <button type="button" aria-label="Center map on my location" title="Center map on my location" onClick={centerOnLocation}>
              <Navigation className="h-4 w-4" />
            </button>
          )}
          <button
            type="button"
            className="map-view__quality"
            aria-label="Lite map graphics"
            aria-pressed={liteMode}
            title="Switch between Full and Lite graphics"
            onClick={toggleLiteMode}
          >
            <span aria-hidden="true" data-current={!liteMode}>Full</span>
            <span aria-hidden="true" data-current={liteMode}>Lite</span>
          </button>
        </nav>
      )}
    </>
  );
}
