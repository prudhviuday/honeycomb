import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildGlowingStreets, groupStreetActivity } from '../src/modules/maps/logic/pinkNightActivity.ts';
import { demoHeatmapCities, demoLocationsPerBatch, generateDemoHeatmap } from '../src/modules/maps/logic/demoHeatmap.ts';
import { trackPinkStreets } from '../src/modules/maps/logic/pinkNightMap.ts';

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

test('street highlights reuse settled coverage and refresh on tile or activity changes', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const listeners = new Map();
  const updates = [];
  let coverage = ['a', 'b'];
  let loaded = true;
  let zoom = 13;
  let queries = 0;
  const glowSource = { setData: (data) => updates.push(data) };
  const tileSource = { tileSize: 512, minzoom: 0, maxzoom: 14 };
  const map = {
    getSource: (id) => id === 'openmaptiles' ? tileSource : glowSource,
    getBounds: () => ({
      getCenter: () => ({ lng: area.longitude }),
      getWest: () => 78.35, getEast: () => 78.42,
      getSouth: () => 17.42, getNorth: () => 17.48,
    }),
    getZoom: () => zoom,
    isMoving: () => false,
    isSourceLoaded: () => loaded,
    coveringTiles: () => coverage.map((key) => ({ canonical: { key } })),
    querySourceFeatures: () => {
      queries++;
      return [line([[78.380, 17.446], [78.384, 17.446]])];
    },
    on: (event, callback) => listeners.set(event, callback),
    off: (event) => listeners.delete(event),
  };
  const flush = () => context.mock.timers.tick(100);
  const move = () => { listeners.get('moveend')(); flush(); };
  const tileLoaded = (key) => {
    listeners.get('sourcedata')({
      sourceId: 'openmaptiles', isSourceLoaded: true, coord: { canonical: { key } },
    });
    flush();
  };

  const stop = trackPinkStreets(map, [{ ...area, weight: 24 }]);
  flush();
  assert.ok(updates[0].features.length);
  coverage = ['b', 'a'];
  move();
  assert.equal(queries, 1);
  assert.equal(updates.length, 1);

  coverage = ['c'];
  loaded = false;
  move();
  assert.equal(queries, 1);
  loaded = true;
  tileLoaded('c');
  assert.equal(queries, 2);

  zoom = 9;
  move();
  assert.equal(updates.at(-1).features.length, 0);
  zoom = 13;
  coverage = ['a', 'b'];
  move();
  assert.equal(queries, 2);
  assert.equal(updates.at(-1), updates[0]);

  tileLoaded('a');
  assert.equal(queries, 3);
  stop();
  const stopAfterCampaignChange = trackPinkStreets(map, []);
  flush();
  assert.equal(queries, 3);
  assert.equal(updates.at(-1).features.length, 0);
  stopAfterCampaignChange();
  assert.equal(listeners.size, 0);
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
