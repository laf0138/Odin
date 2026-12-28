import assert from 'node:assert/strict';
import { distanceM, bearingDeg, project, unproject, metersPerPixel, estimate, tilesAround, tileUrl } from '../app/lib/map-range.ts';

let checks = 0;
const ok = (c, m) => { assert.ok(c, m); checks++; };
const near = (a, b, tol, m) => ok(Math.abs(a - b) <= tol, `${m} — got ${a}, expected ${b} +/- ${tol}`);

const here = { lat: 40, lon: -105 };
const north = { lat: 40.009, lon: -105 };
near(distanceM(here, north), 1000.8, 0.5, '0.009 deg of latitude is about a kilometre');
ok(bearingDeg(here, north) === 0, 'due north');
ok(bearingDeg(here, { lat: 40, lon: -104.99 }) === 90, 'due east');
ok(bearingDeg(here, { lat: 39.99, lon: -105 }) === 180, 'due south');
const p = project(here, 15.5);
near(unproject(p.x, p.y, 15.5).lat, here.lat, 1e-9, 'latitude round trip');
near(unproject(p.x, p.y, 15.5).lon, here.lon, 1e-9, 'longitude round trip');
near(metersPerPixel(40, 16), 1.83, 0.01, 'ground size of a pixel');

const flat = estimate(here, north, 5, 5, null);
near(flat.rangeYd, 1095, 1, 'yards');
ok(flat.inclineDeg === null && flat.inclineErrDeg === null, 'no heights, no incline');
ok(flat.rangeErrYd >= 8 && flat.rangeErrYd <= 12, 'error combines both spots and the map');
const hill = estimate(here, north, 5, 5, { me: 1600, target: 1700 });
ok(hill.inclineDeg === 6, '100 m up over 1 km');
ok(hill.rangeYd > flat.rangeYd, 'line of sight is longer than ground distance');
ok(estimate(here, north, 5, 5, { me: 1700, target: 1600 }).inclineDeg === -6, 'downhill is negative');
ok(estimate(here, north, 50, 5, null).rangeErrYd > flat.rangeErrYd, 'poor GPS widens the error');

const tiles = tilesAround(here, 1770);
ok(tiles.length > 30 && tiles.length < 200, `saved area is a sensible size (${tiles.length})`);
ok(tileUrl('photo', 16, 3, 4).endsWith('USGSImageryOnly/MapServer/tile/16/4/3'), 'ArcGIS order is level/row/column');

console.log(`map range: ${checks} checks passed`);
