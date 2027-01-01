import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildGlowingStreets, groupHyderabadActivity, isInHyderabad } from '../src/modules/maps/logic/pinkNightActivity.ts';

const area = { latitude: 17.446, longitude: 78.382 };
const line = (coordinates) => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates } });

test('street activity suppresses isolated events and excludes other cities', () => {
  const cells = groupHyderabadActivity([
    { ...area, weight: 1 },
    { latitude: 13.07, longitude: 80.27, weight: 100 },
    { ...area, weight: NaN },
  ]);
  assert.equal(cells.size, 0);
  const roads = [line([[78.380, 17.446], [78.384, 17.446]])];
  assert.equal(buildGlowingStreets(roads, cells).features.length, 0);
});

test('glow follows only nearby pieces of real roads and ignores duplicate tile segments', () => {
  const cells = groupHyderabadActivity([{ ...area, weight: 24 }]);
  const points = [[78.346, 17.446], [78.418, 17.446]];
  const result = buildGlowingStreets([line(points), line([...points].reverse())], cells);
  assert.ok(result.features.some(({ properties }) => properties.tier === 3));
  assert.deepEqual(result, buildGlowingStreets([line(points)], cells));
  assert.ok(result.features.every(({ geometry }) => geometry.coordinates.every(([x, y]) =>
    isInHyderabad(x, y) && Math.abs(x - area.longitude) < 0.012 && y === area.latitude)));
});
