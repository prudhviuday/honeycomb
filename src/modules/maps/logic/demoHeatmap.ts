import type { HeatmapPoint } from '@/modules/maps/types';

export const demoHeatmapCities = [
  { name: 'Hyderabad', latitude: 17.447, longitude: 78.382 },
  { name: 'Ahmedabad', latitude: 23.031, longitude: 72.567 },
  { name: 'Bengaluru', latitude: 12.973, longitude: 77.602 },
  { name: 'Chennai', latitude: 13.077, longitude: 80.254 },
  { name: 'Delhi', latitude: 28.630, longitude: 77.216 },
  { name: 'Jaipur', latitude: 26.913, longitude: 75.802 },
  { name: 'Kolkata', latitude: 22.560, longitude: 88.354 },
  { name: 'Lucknow', latitude: 26.855, longitude: 80.946 },
  { name: 'Mumbai', latitude: 19.065, longitude: 72.865 },
  { name: 'Pune', latitude: 18.529, longitude: 73.856 },
] as const;

export type DemoHeatmapCity = (typeof demoHeatmapCities)[number];

const locationsPerCity = 16;
export const demoLocationsPerBatch = locationsPerCity * demoHeatmapCities.length;

// Continue each city's coordinate sequence so later batches fill in new locations.
export function generateDemoHeatmap(batchIndex: number): HeatmapPoint[] {
  return demoHeatmapCities.flatMap(({ latitude, longitude }, cityIndex) =>
    Array.from({ length: locationsPerCity }, (_, index) => {
      const position = batchIndex * locationsPerCity + index;
      const angle = position * 2.4 + cityIndex;
      const distance = Math.sqrt((position * Math.SQRT2) % 1);
      const radius = 0.031 * distance;
      return {
        latitude: latitude + Math.sin(angle) * radius,
        longitude: longitude + Math.cos(angle) * radius,
        weight: Math.round((22 - 15 * distance) * (1 - cityIndex * 0.055)),
      };
    }),
  );
}
