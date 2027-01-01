import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildGlowingStreets, groupStreetActivity } from '../src/modules/maps/logic/pinkNightActivity.ts';
import { demoHeatmapCities, demoLocationsPerBatch, generateDemoHeatmap } from '../src/modules/maps/logic/demoHeatmap.ts';

const area = { latitude: 17.446, longitude: 78.382 };
const line = (coordinates) => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates } });

test('street activity suppresses isolated events and ignores invalid points', () => {
  const cells = groupStreetActivity([
    { ...area, weight: 1 },
    { latitude: 13.07, longitude: 800.27, weight: 100 },
    { ...area, weight: NaN },
  ]);
  assert.equal(cells.size, 0);
  const roads = [line([[78.380, 17.446], [78.384, 17.446]])];
  assert.equal(buildGlowingStreets(roads, cells).features.length, 0);
});

test('glow follows only nearby pieces of real roads and ignores duplicate tile segments', () => {
  const cells = groupStreetActivity([{ ...area, weight: 24 }]);
  const points = [[78.346, 17.446], [78.418, 17.446]];
  const result = buildGlowingStreets([line(points), line([...points].reverse())], cells);
  assert.ok(result.features.some(({ properties }) => properties.tier === 3));
  assert.deepEqual(result, buildGlowingStreets([line(points)], cells));
  assert.ok(result.features.every(({ geometry }) => geometry.coordinates.every(([x, y]) =>
    Math.abs(x - area.longitude) < 0.012 && y === area.latitude)));
});

test('campaign activity lights streets outside Hyderabad', () => {
  const cells = groupStreetActivity([{ latitude: 13.07, longitude: 80.27, weight: 24 }]);
  const roads = [line([[80.266, 13.07], [80.274, 13.07]]), line([[78.380, 17.446], [78.384, 17.446]])];
  const glow = buildGlowingStreets(roads, cells);
  assert.ok(glow.features.some(({ properties }) => properties.tier === 3));
  assert.ok(glow.features.every(({ geometry }) => geometry.coordinates.every(([, latitude]) => latitude === 13.07)));
});

test('repeated demo batches add new locations around each city', () => {
  const batches = Array.from({ length: 25 }, (_, index) => generateDemoHeatmap(index));
  const points = batches.flat();
  assert.ok(batches.every((batch) => batch.length === demoLocationsPerBatch));
  assert.equal(new Set(points.map(({ latitude, longitude }) => `${latitude},${longitude}`)).size, points.length);
  for (const city of demoHeatmapCities) {
    const nearby = points.filter(({ latitude, longitude }) =>
      Math.hypot(latitude - city.latitude, longitude - city.longitude) < 0.032);
    assert.equal(nearby.length, points.length / demoHeatmapCities.length);
  }
});
