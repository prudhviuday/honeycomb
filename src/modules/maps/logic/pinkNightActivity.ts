import type { Feature, FeatureCollection, LineString, MultiLineString, Position } from "geojson";
import type { HeatmapPoint } from "@/modules/maps/types";

export const HYDERABAD_CENTER: [number, number] = [78.402, 17.447];
export const PINK_MIN_ZOOM = 10.5;
const [WEST, SOUTH, EAST, NORTH] = [78.20, 17.22, 78.68, 17.65];
const CELL_SIZE = 0.004;
const MIN_CELL_EVENTS = 3;
const MAX_SEGMENTS = 5_000;

type Road = Feature<LineString | MultiLineString, { class?: string }>;
type Glow = FeatureCollection<LineString, { tier: number }>;

export function isInHyderabad(longitude: number, latitude: number) {
  return longitude >= WEST && longitude <= EAST && latitude >= SOUTH && latitude <= NORTH;
}

export function overlapsHyderabad(bounds: { west: number; south: number; east: number; north: number }) {
  return bounds.west <= EAST && bounds.east >= WEST && bounds.south <= NORTH && bounds.north >= SOUTH;
}

function cellIndex(longitude: number, latitude: number) {
  return [Math.floor((longitude - WEST) / CELL_SIZE), Math.floor((latitude - SOUTH) / CELL_SIZE)];
}

export function groupHyderabadActivity(points: HeatmapPoint[]) {
  const cells = new Map<string, number>();
  for (const { longitude, latitude, weight } of points) {
    if (!isInHyderabad(longitude, latitude) || !Number.isFinite(weight) || weight <= 0) continue;
    const key = cellIndex(longitude, latitude).join(":");
    cells.set(key, (cells.get(key) ?? 0) + weight);
  }
  for (const [key, weight] of cells) {
    if (weight < MIN_CELL_EVENTS) cells.delete(key);
  }
  return cells;
}

function roadTier(longitude: number, latitude: number, cells: ReadonlyMap<string, number>) {
  const [column, row] = cellIndex(longitude, latitude);
  let score = 0;
  for (let x = column - 1; x <= column + 1; x++) {
    for (let y = row - 1; y <= row + 1; y++) {
      const weight = cells.get(x + ":" + y);
      if (!weight) continue;
      const distance = Math.hypot((longitude - WEST) / CELL_SIZE - x - 0.5,
        (latitude - SOUTH) / CELL_SIZE - y - 0.5);
      score = Math.max(score, weight * Math.max(0, 1 - distance / 1.35));
    }
  }
  return score >= 13 ? 3 : score >= 6 ? 2 : score >= 1.8 ? 1 : 0;
}

function interpolate(a: Position, b: Position, part: number): Position {
  return [a[0] + (b[0] - a[0]) * part, a[1] + (b[1] - a[1]) * part];
}

/** Style real road geometry by nearby campaign activity, without tracing individual movements. */
export function buildGlowingStreets(roads: Road[], cells: ReadonlyMap<string, number>): Glow {
  const features: Glow["features"] = [];
  if (!cells.size) return { type: "FeatureCollection", features };

  const endpoints = (point: Position) => point.map((value) => value.toFixed(5)).join(",");
  const seen = new Set<string>();
  for (const road of roads) {
    const paths = road.geometry.type === "LineString" ? [road.geometry.coordinates] : road.geometry.coordinates;
    for (const path of paths) {
      for (let index = 1; index < path.length; index++) {
        const a = path[index - 1];
        const b = path[index];
        if (!overlapsHyderabad({ west: Math.min(a[0], b[0]), east: Math.max(a[0], b[0]),
          south: Math.min(a[1], b[1]), north: Math.max(a[1], b[1]) })) continue;

        const key = [endpoints(a), endpoints(b)].sort().join("/");
        if (seen.has(key)) continue;
        seen.add(key);
        const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (CELL_SIZE / 2)));
        for (let step = 0; step < steps; step++) {
          const start = step === 0 ? a : interpolate(a, b, step / steps);
          const end = step === steps - 1 ? b : interpolate(a, b, (step + 1) / steps);
          if (!isInHyderabad(start[0], start[1]) || !isInHyderabad(end[0], end[1])) continue;
          const [x, y] = interpolate(start, end, 0.5);
          const tier = roadTier(x, y, cells);
          if (!tier) continue;

          features.push({ type: "Feature", geometry: { type: "LineString", coordinates: [start, end] },
            properties: { tier } });
          if (features.length === MAX_SEGMENTS) return { type: "FeatureCollection", features };
        }
      }
    }
  }
  return { type: "FeatureCollection", features };
}
