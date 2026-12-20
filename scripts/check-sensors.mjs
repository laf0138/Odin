import assert from 'node:assert/strict';
import { parseSensorPayload, detectWindShear, bearingDelta, clockFromBearing, trimSamples, circularMeanDeg, inclineFromTilt, headingFromOrientation, digitalZoomNeeded } from '../app/lib/sensors.ts';

let checks = 0;
const ok = (c, m) => { assert.ok(c, m); checks++; };
const near = (a, b, tol, m) => ok(Math.abs(a - b) <= tol, `${m} — got ${a}, expected ${b} +/- ${tol}`);

/* ---- payload shapes a hobbyist board might actually emit ---- */
const nested = parseSensorPayload({ at: '2026-08-30T14:03:11Z', wind: { speedMph: 8.4, gustMph: 14.1, fromDeg: 275 }, air: { temperatureF: 46.2, pressureInHg: 24.08, humidityPct: 31 }, ammo: { temperatureF: 68.5 } });
near(nested.windMph, 8.4, 1e-9, 'nested wind speed');
near(nested.windFromDeg, 275, 1e-9, 'nested bearing');
near(nested.powderTempF, 68.5, 1e-9, 'nested ammo temperature');
near(nested.atSec, Date.parse('2026-08-30T14:03:11Z') / 1000, 1e-6, 'ISO timestamp is honoured');

const flat = parseSensorPayload({ mph: 12, direction: 90, temperatureF: 55 });
near(flat.windMph, 12, 1e-9, 'flat payload wind');
near(flat.windFromDeg, 90, 1e-9, 'flat payload bearing');

/* ---- unit conversion ---- */
near(parseSensorPayload({ wind: { speedMps: 10 } }).windMph, 22.36936, 1e-4, 'm/s to mph');
near(parseSensorPayload({ wind: { speedKnots: 10 } }).windMph, 11.50779, 1e-4, 'knots to mph');
near(parseSensorPayload({ wind: { speedKph: 100 } }).windMph, 62.1371, 1e-3, 'km/h to mph');
near(parseSensorPayload({ air: { temperatureC: 0 } }).temperatureF, 32, 1e-9, 'C to F');
near(parseSensorPayload({ air: { temperatureC: 30 } }).temperatureF, 86, 1e-9, 'C to F, warm day');
assert.equal(parseSensorPayload({ air: { temperatureC: 100 } }), null, 'boiling air is not a reading and is dropped'); checks++;
near(parseSensorPayload({ air: { pressureHpa: 1013.25 } }).pressureInHg, 29.921, 1e-3, 'hPa to inHg');
near(parseSensorPayload({ ammo: { powderTempC: 20 } }).powderTempF, 68, 1e-9, 'ammo C to F');

/* ---- bearings normalise, including negatives and wrap ---- */
near(parseSensorPayload({ wind: { speedMph: 5, fromDeg: 370 } }).windFromDeg, 10, 1e-9, 'bearing wraps past 360');
near(parseSensorPayload({ wind: { speedMph: 5, fromDeg: -90 } }).windFromDeg, 270, 1e-9, 'negative bearing normalises');

/* ---- junk is dropped, never clamped into a plausible lie ---- */
for (const [name, payload] of [
  ['null', null], ['string', 'wind: lots'], ['array', [1, 2, 3]], ['empty', {}],
  ['no usable fields', { status: 'ok', battery: 91 }],
]) { assert.equal(parseSensorPayload(payload), null, `${name} yields no reading`); checks++; }
assert.equal(parseSensorPayload({ wind: { speedMph: 900 } }), null, 'an impossible wind speed is dropped, not clamped'); checks++;
assert.equal(parseSensorPayload({ air: { temperatureF: 900 } }), null, 'an impossible temperature is dropped'); checks++;
assert.equal(parseSensorPayload({ air: { pressureInHg: 0 } }), null, 'an impossible pressure is dropped'); checks++;
ok(parseSensorPayload({ wind: { speedMph: 8, gustMph: 900 } }).gustMph === undefined, 'a bad gust does not poison a good speed');
ok(parseSensorPayload({ wind: { speedMph: 8 } }).temperatureF === undefined, 'absent fields stay absent rather than defaulting');

/* ---- bearing helpers ---- */
assert.equal(bearingDelta(10, 350), 20, 'delta takes the short way round'); checks++;
assert.equal(bearingDelta(0, 180), 180, 'opposite bearings are 180'); checks++;
assert.equal(bearingDelta(90, 90), 0, 'identical bearings are 0'); checks++;
ok(bearingDelta(275, 5) === 90, 'a 90 degree pivot across north is measured as 90');

/* Shooting north, wind from the east is a 3 o'clock wind. */
assert.equal(clockFromBearing(90, 0), 3, 'wind from east while firing north is 3 o’clock'); checks++;
assert.equal(clockFromBearing(270, 0), 9, 'wind from west while firing north is 9 o’clock'); checks++;
/* Shooting east, that same easterly is now a headwind. */
assert.equal(clockFromBearing(90, 90), 12, 'the same wind is a headwind when firing into it'); checks++;
assert.equal(clockFromBearing(0, 90), 9, 'firing east, a northerly comes from 9 o’clock'); checks++;

/* ---- shear detection: both conditions, same window ---- */
const at = (t, mph, deg) => ({ atSec: t, windMph: mph, windFromDeg: deg });
const gustFront = detectWindShear([at(0, 22, 270), at(1, 21, 272), at(2, 20, 268), at(3.5, 3, 5)]);
ok(gustFront.shear, 'collapse plus pivot inside the window is a shear event');
near(gustFront.dropMph, 18, 1e-9, 'drop is measured from the baseline inside the window, not from older samples');
near(gustFront.pivotDeg, 93, 1e-9, 'pivot measured against that same baseline sample');

ok(!detectWindShear([at(0, 22, 270), at(1, 3, 271)]).shear, 'a pure lull is not shear');
ok(!detectWindShear([at(0, 22, 270), at(1, 21, 10)]).shear, 'a pure direction switch is not shear');
ok(!detectWindShear([at(0, 8, 270), at(1, 7, 5)]).shear, 'light wind swinging around is not shear');
ok(!detectWindShear([]).shear, 'no samples is quiet');
ok(!detectWindShear([at(0, 22, 270)]).shear, 'a single sample is quiet');
ok(!detectWindShear([at(0, 22, 270), at(60, 3, 5)]).shear, 'the same change spread over a minute is weather, not shear');
ok(!detectWindShear([{ atSec: 0 }, { atSec: 1 }]).shear, 'samples without wind data are ignored');
ok(detectWindShear([at(0, 22, 270), at(2, 3, 5)], { dropMph: 5, pivotDeg: 45 }).shear, 'thresholds are configurable');
ok(!detectWindShear([at(0, 22, 270), at(2, 3, 5)], { dropMph: 100 }).shear, 'a high threshold suppresses it');
/* Out-of-order arrival must not fool the detector. */
ok(detectWindShear([at(3.5, 3, 5), at(2, 20, 268), at(0, 22, 270), at(1, 21, 272)]).shear, 'samples arriving out of order are sorted before evaluation');
ok(!detectWindShear([at(0, 22, 270), at(1, 20.5, 272), at(3.5, 3.5, 5)]).shear, 'a 17 mph drop sits just under the 15 knot threshold');

/* ---- buffer trimming ---- */
const many = Array.from({ length: 900 }, (_, i) => at(i, 10, 180));
ok(trimSamples(many, 120, 400).length <= 400, 'buffer is bounded by count');
ok(trimSamples(many, 30).every((s) => s.atSec >= 869), 'buffer is bounded by age');
{ const shuffled = [{ ...many[0], atSec: 500 }, { ...many[0], atSec: 100 }, { ...many[0], atSec: 480 }];
  const kept = trimSamples(shuffled, 120);
  ok(kept.length === 2 && kept[0].atSec === 480, 'out-of-order payloads are windowed by timestamp and sorted'); }
assert.equal(trimSamples([]).length, 0, 'empty buffer trims to empty'); checks++;

/* ---- Horizontal Angle capture helpers ---- */
ok([0, 359].includes(circularMeanDeg([350, 10])), 'mean of 350 and 10 is north, not 180');
near(circularMeanDeg([88, 90, 92]), 90, 0, 'circular mean of a tight cluster');
near(circularMeanDeg([170, 190]), 180, 0, 'circular mean across south');
assert.equal(circularMeanDeg([]), null, 'no headings, no mean'); checks++;
assert.equal(circularMeanDeg([NaN]), null, 'non-finite headings are ignored'); checks++;

// Upright phone (beta 90, gamma 0): line of sight is level. Tilting the top back (beta up) raises it.
near(inclineFromTilt(90, 0), 0, 0, 'upright phone reads level');
ok(inclineFromTilt(110, 0) > 0 && inclineFromTilt(70, 0) < 0, 'top tilted back looks up, forward looks down');
near(inclineFromTilt(110, 0), 20, 0, '20 degrees back from upright is +20');
near(inclineFromTilt(90 - 45, 0), -45, 0, '45 degrees forward is -45');
assert.equal(inclineFromTilt(0, 0), null, 'phone flat on a table is not an aim'); checks++;
assert.equal(inclineFromTilt(180, 0), null, 'phone face-down is not an aim'); checks++;
assert.equal(inclineFromTilt(NaN, 0), null, 'bad tilt data returns null'); checks++;
near(inclineFromTilt(160, 0), 60, 0, 'incline is clamped to +60');

near(headingFromOrientation({ webkitCompassHeading: 271.4, alpha: 10, absolute: true }), 271.4, 1e-9, 'iOS heading wins');
near(headingFromOrientation({ alpha: 90, absolute: true }), 270, 1e-9, 'absolute alpha converts to a compass bearing');
assert.equal(headingFromOrientation({ alpha: 90, absolute: false }), null, 'relative alpha is not a compass heading'); checks++;
assert.equal(headingFromOrientation({}), null, 'no data, no heading'); checks++;

near(digitalZoomNeeded(8, null), 8, 1e-9, 'no hardware zoom: all 8x is digital');
near(digitalZoomNeeded(8, 1, 1), 8, 1e-9, 'hardware at 1x leaves 8x digital');
near(digitalZoomNeeded(8, 5, 1), 1.6, 1e-9, 'hardware 5x leaves 1.6x digital');
near(digitalZoomNeeded(8, 8, 1), 1, 1e-9, 'hardware at target needs no digital zoom');
near(digitalZoomNeeded(8, 12, 1), 1, 1e-9, 'digital zoom never drops below 1');
near(digitalZoomNeeded(8, 2, 0.5), 2, 1e-9, 'hardware range starting below 1 is normalised');

console.log(`Sensor link checks passed (${checks} assertions).`);
