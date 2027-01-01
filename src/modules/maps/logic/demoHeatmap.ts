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

// Use the same points each time so heat settings can be compared between runs.
export function generateDemoHeatmap(): HeatmapPoint[] {
  return demoHeatmapCities.flatMap(({ latitude, longitude }, cityIndex) =>
    Array.from({ length: 16 }, (_, index) => {
      const angle = index * 2.4 + cityIndex;
      const radius = 0.008 * Math.sqrt(index);
      return {
        latitude: latitude + Math.sin(angle) * radius,
        longitude: longitude + Math.cos(angle) * radius,
        weight: Math.round((22 - index) * (1 - cityIndex * 0.055)),
      };
    }),
  );
}
