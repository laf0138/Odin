import assert from 'node:assert/strict';
import { MAX_RANGE_YD, calculateBallistics, defaultInputs, sanitizeInputs, speedOfSoundFps, trueMuzzleVelocity } from '../app/lib/ballistics.ts';

import { elevationFromDial, rangeCardCsv } from '../app/lib/range-card.ts';

let checks = 0;
const ok = (condition, message) => { assert.ok(condition, message); checks++; };
const near = (actual, expected, tolerance, message) =>
  ok(Math.abs(actual - expected) <= tolerance, `${message} — got ${actual.toFixed(3)}, expected ${expected} +/- ${tolerance}`);

/* ------------------------------------------------------------------ *
 * 1. Invariants
 * ------------------------------------------------------------------ */
const baseline = calculateBallistics(defaultInputs);
const calm = calculateBallistics({ ...defaultInputs, windSpeedMph: 0, twistRateIn: 0, latitudeDeg: 0, azimuthDeg: 0 });
const longRange = calculateBallistics({ ...defaultInputs, rangeYd: MAX_RANGE_YD });
const overLimit = calculateBallistics({ ...defaultInputs, rangeYd: MAX_RANGE_YD + 500 });
const zero = baseline.trajectory.find((point) => point.rangeYd === defaultInputs.zeroRangeYd);

ok(zero, 'zero-range trajectory point should exist');
ok(Math.abs(zero.pathIn) < 0.1, 'path should cross line of sight at zero range');
ok(Math.abs(calm.target.windageMil) < 1e-9, 'calm conditions with no twist or latitude should produce zero windage');
ok(baseline.trajectory.every((p, i, all) => i === 0 || p.velocityFps <= all[i - 1].velocityFps), 'velocity should decrease monotonically');
ok(baseline.trajectory.every((p) => Object.values(p).every(Number.isFinite)), 'all trajectory outputs should be finite');
ok(baseline.target.timeSec > 0 && baseline.target.energyFtLb > 0, 'target state should remain physical');
assert.equal(longRange.target.rangeYd, MAX_RANGE_YD, '1.1-mile target should be supported'); checks++;
assert.equal(longRange.table.at(-1)?.rangeYd, MAX_RANGE_YD, 'range card should include the exact selected limit'); checks++;
ok(longRange.table.length >= 20, 'extended range card should contain 100-yard increments');
assert.equal(overLimit.target.rangeYd, MAX_RANGE_YD, 'requests beyond the revision envelope should be clamped'); checks++;
{ // One sample per yard: time at 1000 yd must sit between the muzzle-speed and end-speed bounds on 3000 ft of flight.
  const sol = calculateBallistics({ ...defaultInputs, rangeYd: 1000 });
  const p = sol.pointAt(1000);
  ok(p.timeSec > 3000 / sol.muzzleVelocityFps && p.timeSec < 3000 / p.velocityFps, 'sampleAt index equals range in yards'); }
{ const far = calculateBallistics({ ...defaultInputs, rangeYd: 800 }).pointAt(MAX_RANGE_YD * 3);
  ok(far.rangeYd <= MAX_RANGE_YD, 'pointAt reports the clamped range, not the requested one'); }
{ const base = calculateBallistics({ ...defaultInputs, rangeYd: 600, inclineDeg: 0 });
  const inc = calculateBallistics({ ...defaultInputs, rangeYd: 600, inclineDeg: 30 });
  ok(Math.abs(base.pointAt(defaultInputs.zeroRangeYd).elevationMil - inc.pointAt(defaultInputs.zeroRangeYd).elevationMil) < 0.5, 'incline does not re-zero the rifle'); }

/* ------------------------------------------------------------------ *
 * 2. Accuracy against published factory ballistics
 *
 * Hornady 6.5 Creedmoor 140 gr ELD Match, G7 BC 0.326, 2,710 fps, ICAO sea level,
 * 100 yd zero, 1.5 in sight height. Tolerances are 2% on velocity and 5% on drop:
 * tight enough to catch a wrong drag model, loose enough to absorb the difference
 * between a G7-referenced solution and the manufacturer's own bullet-specific one.
 * ------------------------------------------------------------------ */
const seaLevel = {
  ...defaultInputs,
  muzzleVelocityFps: 2710, ballisticCoefficient: 0.326, bulletWeightGr: 140,
  bulletDiameterIn: 0.264, bulletLengthIn: 1.35, twistRateIn: 8,
  zeroRangeYd: 100, sightHeightIn: 1.5, inclineDeg: 0,
  temperatureF: 59, stationPressureInHg: 29.92, pressureIsStation: true, humidityPct: 0, altitudeFt: 0,
  windSpeedMph: 0, latitudeDeg: 0, azimuthDeg: 0,
};
const at = (rangeYd, patch = {}) => calculateBallistics({ ...seaLevel, ...patch, rangeYd }).target;

near(at(500).velocityFps, 2028, 2028 * 0.02, '6.5 CM velocity at 500 yd');
near(at(1000).velocityFps, 1497, 1497 * 0.02, '6.5 CM velocity at 1000 yd');
near(at(1000).pathIn, -308.5, 308.5 * 0.05, '6.5 CM drop at 1000 yd');
near(at(1000).timeSec, 1.42, 0.12, '6.5 CM time of flight at 1000 yd');

// Air density is the dominant environmental term: thin air must flatten the trajectory.
const thin = calculateBallistics({ ...seaLevel, rangeYd: 1000, altitudeFt: 6240, stationPressureInHg: 24.12 });
ok(thin.target.elevationMil < at(1000).elevationMil - 0.5, 'high altitude should require materially less elevation');
near(thin.densityRatio, 0.80, 0.03, 'density ratio at 6,240 ft / 61 F');

// Speed of sound is a function of temperature only.
near(speedOfSoundFps(59), 1116.4, 1.0, 'Mach 1 at 59 F');
near(speedOfSoundFps(0), 1051.0, 2.0, 'Mach 1 at 0 F');

/* ------------------------------------------------------------------ *
 * 3. Sign conventions. Every figure is a scope correction:
 *    +elevation = come up, +windage = come right.
 * ------------------------------------------------------------------ */
const windOnly = (clock) => calculateBallistics({ ...seaLevel, rangeYd: 1000, windSpeedMph: 10, windClock: clock, twistRateIn: 0 }).target.windageMil;
ok(windOnly(3) > 0, 'a wind FROM 3 o’clock pushes the bullet left, so the correction is right');
ok(windOnly(9) < 0, 'a wind FROM 9 o’clock requires a left correction');
near(windOnly(12), 0, 1e-9, 'a pure headwind produces no windage correction');
near(windOnly(3) + windOnly(9), 0, 1e-9, 'opposing winds should cancel exactly');

const spin = (twist) => calculateBallistics({ ...seaLevel, rangeYd: 1000, twistRateIn: twist }).target.spinDriftMil;
ok(spin(8) < 0, 'right-hand twist drifts the bullet right, so the correction is left');
ok(spin(-8) > 0, 'left-hand twist reverses spin drift');
near(spin(8) + spin(-8), 0, 1e-9, 'spin drift should be symmetric in twist direction');

const coriolisH = (lat) => calculateBallistics({ ...seaLevel, rangeYd: 1000, latitudeDeg: lat }).target.coriolisHorizontalMil;
ok(coriolisH(45) < 0, 'northern latitudes deflect the bullet right');
ok(coriolisH(-45) > 0, 'southern latitudes deflect the bullet left');
near(coriolisH(0), 0, 1e-12, 'no horizontal Coriolis on the equator');

const coriolisV = (az) => calculateBallistics({ ...seaLevel, rangeYd: 1000, latitudeDeg: 45, azimuthDeg: az }).target.coriolisVerticalMil;
ok(coriolisV(90) < 0, 'firing east lifts the bullet, so the correction is down');
ok(coriolisV(270) > 0, 'firing west drops the bullet');
near(coriolisV(0), 0, 1e-12, 'firing north produces no vertical Coriolis');

// Components must sum to the reported totals.
const composed = calculateBallistics({ ...seaLevel, rangeYd: 1200, windSpeedMph: 12, windClock: 4.5, latitudeDeg: 42, azimuthDeg: 75 }).target;
near(composed.windMil + composed.spinDriftMil + composed.coriolisHorizontalMil, composed.windageMil, 1e-9, 'windage components should sum to the total');

/* ------------------------------------------------------------------ *
 * 4. Incline (improved rifleman's rule) and magnitudes
 * ------------------------------------------------------------------ */
const level = calculateBallistics({ ...seaLevel, rangeYd: 800, inclineDeg: 0 }).target.elevationMil;
const up30 = calculateBallistics({ ...seaLevel, rangeYd: 800, inclineDeg: 30 }).target.elevationMil;
const down30 = calculateBallistics({ ...seaLevel, rangeYd: 800, inclineDeg: -30 }).target.elevationMil;
ok(up30 < level, 'an uphill shot needs less elevation');
near(up30, down30, 1e-9, 'the rule is symmetric in the sign of the incline');
ok(up30 > level * 0.8, 'incline compensation should scale with cosine, not collapse');

const drift1000 = Math.abs(calculateBallistics({ ...seaLevel, rangeYd: 1000, twistRateIn: 8 }).target.spinDriftMil) * 36;
ok(drift1000 > 4 && drift1000 < 14, `spin drift at 1000 yd should be a few inches, got ${drift1000.toFixed(1)}`);

/* ------------------------------------------------------------------ *
 * 5. Altitude drives the model when the pressure reading is sea-level corrected
 * ------------------------------------------------------------------ */
const asStation = calculateBallistics({ ...seaLevel, rangeYd: 1000, altitudeFt: 6240, stationPressureInHg: 29.92, pressureIsStation: true });
const asCorrected = calculateBallistics({ ...seaLevel, rangeYd: 1000, altitudeFt: 6240, stationPressureInHg: 29.92, pressureIsStation: false });
ok(asCorrected.stationPressureInHg < asStation.stationPressureInHg - 4, 'sea-level pressure should be reduced to station pressure');
ok(asCorrected.target.elevationMil < asStation.target.elevationMil - 0.3, 'altitude must change the solution when pressure is corrected');
near(asCorrected.stationPressureInHg, 23.76, 0.3, 'station pressure derived at 6,240 ft');

/* ------------------------------------------------------------------ *
 * 6. Truing round-trip
 * ------------------------------------------------------------------ */
const observed = calculateBallistics({ ...seaLevel, muzzleVelocityFps: 2645, rangeYd: 800 }).target.elevationMil;
const solved = trueMuzzleVelocity({ ...seaLevel, muzzleVelocityFps: 2900 }, 800, observed);
ok(solved !== null, 'truing should find a velocity');
near(solved, 2645, 5, 'truing should recover the velocity that produced the observation');
assert.equal(trueMuzzleVelocity(seaLevel, 800, -5), null, 'an observation no velocity can produce should return null'); checks++;

/* ------------------------------------------------------------------ *
 * 7. pointAt must agree with a dedicated solve at the same range.
 * The turret reference reads off the main integration instead of solving twice,
 * so the two paths have to stay identical.
 * ------------------------------------------------------------------ */
for (const dial of [0, 100, 337, 800, 1500]) {
  const host = calculateBallistics({ ...seaLevel, rangeYd: 900, currentDialRangeYd: dial });
  const direct = calculateBallistics({ ...seaLevel, rangeYd: dial, currentDialRangeYd: dial }).target;
  const viaHost = host.pointAt(dial);
  near(viaHost.elevationMil, direct.elevationMil, 1e-6, `pointAt elevation at ${dial} yd`);
  near(viaHost.windageMil, direct.windageMil, 1e-6, `pointAt windage at ${dial} yd`);
  near(viaHost.velocityFps, direct.velocityFps, 1e-6, `pointAt velocity at ${dial} yd`);
}
// A turret reference beyond the charted span must still be integrated.
ok(Number.isFinite(calculateBallistics({ ...seaLevel, rangeYd: 300, currentDialRangeYd: 1800 }).pointAt(1800).elevationMil), 'pointAt reaches past the charted range');
ok(calculateBallistics({ ...seaLevel, rangeYd: 300, currentDialRangeYd: 1800 }).pointAt(1800).elevationMil > 20, 'a far turret reference returns a real elevation, not a clamped one');

// The profile name rides with the inputs so sessions and storage keep it.
assert.equal(calculateBallistics({ ...seaLevel, profileName: 'Ridge / .308' }).target.rangeYd, seaLevel.rangeYd ?? 700, 'profile name does not disturb the solve'); checks++;

// Exercise the same hold and CSV functions used by Workspace. A path-only zero
// assertion misses this bug because elevation also includes jump and Coriolis.
for (const patch of [
  {},
  { azimuthDeg: 90 },
  { zeroAtmosphereTracksCurrent: false, zeroTemperatureF: 20, zeroPressureInHg: 29.92 },
]) {
  for (const dial of [100, 337, 700, 1500]) {
    const inputs = { ...defaultInputs, ...patch, currentDialRangeYd: dial };
    const solution = calculateBallistics(inputs);
    const { dialedElevationMil, remainingElevationMil } = elevationFromDial(solution, inputs.zeroRangeYd, dial);
    ok(Math.abs(solution.pointAt(inputs.zeroRangeYd).elevationMil) > 0.1, 'fixture has a material zero-range correction');
    const expectedDial = dial === inputs.zeroRangeYd ? 0 : solution.pointAt(dial).elevationMil;
    near(dialedElevationMil, expectedDial, 1e-9, `dial reference at ${dial} yd`);
    near(remainingElevationMil, solution.target.elevationMil - expectedDial, 1e-9, `remaining hold at ${dial} yd`);
    if (dial === inputs.zeroRangeYd) {
      near(remainingElevationMil, solution.target.elevationMil, 1e-9, 'undialed hold retains current-condition corrections');
    }
    if (dial === inputs.rangeYd) near(remainingElevationMil, 0, 1e-9, 'dialing the target leaves no hold');
    if (dial > inputs.rangeYd) ok(remainingElevationMil < 0, 'dialing beyond the target leaves a downward hold');
    const [header, ...rows] = rangeCardCsv(solution, dialedElevationMil).split('\n').map((line) => line.split(','));
    assert.equal(header[2], 'additional_from_current_dial_mil'); checks++;
    assert.equal(rows.length, solution.table.length); checks++;
    rows.forEach((row, i) => {
      const point = solution.table[i];
      assert.equal(row[1], point.elevationMil.toFixed(2)); checks++;
      assert.equal(row[2], (point.elevationMil - expectedDial).toFixed(2)); checks++;
      if (dial === inputs.zeroRangeYd) { assert.equal(row[2], row[1]); checks++; }
      if (point.rangeYd === inputs.rangeYd) { assert.equal(row[2], remainingElevationMil.toFixed(2)); checks++; }
    });
  }
}

/* ------------------------------------------------------------------ *
 * 8. Hostile inputs must never yield NaN
 * ------------------------------------------------------------------ */
const hostile = [
  ['zero muzzle velocity', { muzzleVelocityFps: 0 }],
  ['NaN muzzle velocity', { muzzleVelocityFps: NaN }],
  ['zero range zero', { zeroRangeYd: 0 }],
  ['zero BC', { ballisticCoefficient: 0 }],
  ['absolute zero', { temperatureF: -500 }],
  ['zero twist', { twistRateIn: 0 }],
  ['zero diameter', { bulletDiameterIn: 0 }],
  ['negative range', { rangeYd: -100 }],
  ['every field NaN', Object.fromEntries(Object.keys(defaultInputs).filter((k) => k !== 'pressureIsStation').map((k) => [k, NaN]))],
];
for (const [name, patch] of hostile) {
  const s = calculateBallistics({ ...defaultInputs, ...patch });
  ok(s.trajectory.every((p) => Object.values(p).every(Number.isFinite)), `${name}: trajectory stays finite`);
  ok([s.densityRatio, s.maxOrdinateFt, s.confidence, s.stabilityFactor, s.stationPressureInHg].every(Number.isFinite), `${name}: solution scalars stay finite`);
}

/* ------------------------------------------------------------------ *
 * 8b. Scope travel is measured, never assumed. Zero means "not recorded" and must
 * stay zero rather than being clamped up into a figure that would drive a warning.
 * ------------------------------------------------------------------ */
assert.equal(calculateBallistics({ ...seaLevel, opticTravelMil: 0 }).target.rangeYd, seaLevel.rangeYd ?? 700, 'unset travel does not disturb the solve'); checks++;
for (const [given, expected] of [[0, 0], [-5, 0], [NaN, 0], [25, 25], [999, 40]]) {
  assert.equal(sanitizeInputs({ ...seaLevel, opticTravelMil: given }).opticTravelMil, expected, `travel ${given} sanitizes to ${expected}`); checks++;
}

/* ------------------------------------------------------------------ *
 * 8c. Propellant temperature. Powder tracks the ammo box, not the weather station,
 * so the correction must key off the measured propellant temperature.
 * ------------------------------------------------------------------ */
const load = { ...seaLevel, rangeYd: 1000, muzzleVelocityFps: 2710, muzzleVelocityRefTempF: 70, powderSensitivityFpsPerF: 1.5 };
assert.equal(calculateBallistics({ ...load, powderSensitivityFpsPerF: 0, temperatureF: 20, powderTempTracksAir: true }).muzzleVelocityFps, 2710, 'zero sensitivity disables the correction'); checks++;
near(calculateBallistics({ ...load, powderTempTracksAir: true, temperatureF: 70 }).muzzleVelocityFps, 2710, 1e-9, 'at the reference temperature velocity is unchanged');
near(calculateBallistics({ ...load, powderTempTracksAir: true, temperatureF: 20 }).muzzleVelocityFps, 2710 - 75, 1e-9, 'cold air, tracking: 50 F below reference costs 75 fps');
near(calculateBallistics({ ...load, powderTempTracksAir: true, temperatureF: 110 }).muzzleVelocityFps, 2710 + 60, 1e-9, 'hot air, tracking: 40 F above reference adds 60 fps');
// The whole point of a box probe: cold air, ammo kept warm.
const coldAirWarmAmmo = calculateBallistics({ ...load, temperatureF: 20, powderTempTracksAir: false, powderTempF: 70 });
near(coldAirWarmAmmo.muzzleVelocityFps, 2710, 1e-9, 'a measured 70 F propellant temperature overrides 20 F air');
ok(coldAirWarmAmmo.target.elevationMil < calculateBallistics({ ...load, temperatureF: 20, powderTempTracksAir: true }).target.elevationMil,
  'warm ammo in cold air needs less elevation than cold ammo in cold air');
const shift = calculateBallistics({ ...load, temperatureF: 20, powderTempTracksAir: true }).target.elevationMil - calculateBallistics({ ...load, temperatureF: 70, powderTempTracksAir: true }).target.elevationMil;
ok(shift > 0.2, `a 50 F powder swing is worth more than 0.2 mil at 1000 yd, got ${shift.toFixed(2)}`);
ok(calculateBallistics({ ...load, powderTempTracksAir: true, temperatureF: -400 }).muzzleVelocityFps >= 300, 'velocity cannot be driven below the envelope');

// The shift must be reported whether or not a velocity spread has been entered.
for (const sd of [0, 10]) {
  ok(calculateBallistics({ ...load, temperatureF: 20, muzzleVelocitySdFps: sd }).warnings.some((w) => w.startsWith('Powder at')), `powder shift is warned with SD ${sd}`);
}

/* ------------------------------------------------------------------ *
 * 8d. Zero atmosphere. The bore angle is fixed at zeroing, so a rifle zeroed
 * indoors and shot in thin air must not be re-zeroed into today's conditions.
 * ------------------------------------------------------------------ */
const indoorZero = { ...seaLevel, rangeYd: 1000, zeroRangeYd: 100, zeroAtmosphereTracksCurrent: false, zeroTemperatureF: 68, zeroPressureInHg: 29.92, zeroHumidityPct: 40 };
const tracking = calculateBallistics({ ...indoorZero, zeroAtmosphereTracksCurrent: true });
const fixed = calculateBallistics(indoorZero);
ok(Number.isFinite(fixed.target.elevationMil), 'a recorded zero atmosphere still solves');
near(fixed.target.elevationMil, tracking.target.elevationMil, 0.15, 'at sea level the two agree closely');
// Thin air at the firing point, zero still recorded at the indoor range.
const thinFixed = calculateBallistics({ ...indoorZero, temperatureF: 20, stationPressureInHg: 24.12 });
const thinTracking = calculateBallistics({ ...indoorZero, temperatureF: 20, stationPressureInHg: 24.12, zeroAtmosphereTracksCurrent: true });
ok(Math.abs(thinFixed.target.elevationMil - thinTracking.target.elevationMil) > 0.001, 'zero atmosphere changes the solution when it differs from the firing point');
ok(thinFixed.trajectory.every((p) => Object.values(p).every(Number.isFinite)), 'fixed-zero trajectory stays finite');
// A 100 yd zero barely moves; the effect must not be wildly large either.
ok(Math.abs(thinFixed.target.elevationMil - thinTracking.target.elevationMil) < 0.5, 'and the effect stays small for a 100 yd zero');

/* ------------------------------------------------------------------ *
 * 8e. Aerodynamic jump. A crosswind produces a VERTICAL error, imparted at the
 * muzzle, so it is an angle that does not grow with range.
 * ------------------------------------------------------------------ */
const jumpCase = { ...seaLevel, twistRateIn: 8, bulletLengthIn: 1.35, bulletDiameterIn: 0.264 };
const jumpAt = (yd, patch = {}) => calculateBallistics({ ...jumpCase, rangeYd: yd, windSpeedMph: 10, windClock: 3, ...patch }).target.aeroJumpMil;

// The signature: identical in mils at every range. Drop and drift both grow; jump does not.
const jumpSpan = [300, 600, 1000, 1500, 1936].map((yd) => jumpAt(yd));
ok(Math.max(...jumpSpan) - Math.min(...jumpSpan) < 1e-9, 'jump is range independent in mils');
ok(Math.abs(jumpSpan[0]) > 0.05, 'and is large enough to matter');

// Litz: Y = 0.01*Sg - 0.0024*L + 0.032 MOA per mph, L in calibres.
const sg = calculateBallistics({ ...jumpCase, rangeYd: 1000 }).stabilityFactor;
const expectedMoaPerMph = 0.01 * sg - 0.0024 * (1.35 / 0.264) + 0.032;
near(Math.abs(jumpAt(1000)) * 3.43775 / 10, expectedMoaPerMph, 1e-9, 'jump matches the published estimate');

// Direction: right-hand twist with wind from the RIGHT puts the bullet high, so come down.
ok(jumpAt(1000) < 0, 'RH twist, wind from 3 o’clock: bullet strikes high, correction is down');
ok(jumpAt(1000, { windClock: 9 }) > 0, 'wind from 9 o’clock reverses it');
ok(jumpAt(1000, { twistRateIn: -8 }) > 0, 'a left-hand barrel reverses it');
near(jumpAt(1000) + jumpAt(1000, { windClock: 9 }), 0, 1e-9, 'opposing winds cancel');
near(jumpAt(1000, { windClock: 12 }), 0, 1e-9, 'a pure headwind produces no jump');
near(jumpAt(1000, { windSpeedMph: 0 }), 0, 1e-9, 'no wind, no jump');
near(jumpAt(1000, { twistRateIn: 0 }), 0, 1e-9, 'an uncharacterised barrel manufactures no jump');
// Linear in crosswind.
near(jumpAt(1000, { windSpeedMph: 20 }), jumpAt(1000) * 2, 1e-9, 'jump scales linearly with crosswind');
// It must actually reach the elevation the shooter dials.
const withWind = calculateBallistics({ ...jumpCase, rangeYd: 1000, windSpeedMph: 10, windClock: 3 }).target;
near(withWind.elevationMil - calculateBallistics({ ...jumpCase, rangeYd: 1000 }).target.elevationMil, withWind.aeroJumpMil, 1e-9, 'jump is included in the elevation solution');

/* ------------------------------------------------------------------ *
 * 8f. Velocity spread becomes vertical spread at range.
 * ------------------------------------------------------------------ */
assert.equal(calculateBallistics({ ...seaLevel, rangeYd: 1000 }).velocityCone, null, 'an uncharacterised SD reports no cone'); checks++;
assert.equal(calculateBallistics({ ...seaLevel, rangeYd: 0, muzzleVelocitySdFps: 15 }).velocityCone, null, 'no cone at the muzzle'); checks++;
const cone = (yd, sd) => calculateBallistics({ ...seaLevel, rangeYd: yd, muzzleVelocitySdFps: sd }).velocityCone;
ok(cone(1000, 15).oneSigmaIn > cone(1000, 10).oneSigmaIn, 'a worse SD opens the cone');
ok(cone(1500, 10).oneSigmaIn > cone(1000, 10).oneSigmaIn, 'the cone opens with range');
// Growth is faster than linear in range, because time of flight stretches.
const ratio = cone(1500, 10).oneSigmaIn / cone(1000, 10).oneSigmaIn;
ok(ratio > 1.5, `cone growth outpaces range, got ${ratio.toFixed(2)}x from 1000 to 1500 yd`);
near(cone(1000, 20).oneSigmaIn / cone(1000, 10).oneSigmaIn, 2, 0.05, 'the cone scales with SD');
near(cone(1000, 10).ninetyFiveMil / cone(1000, 10).oneSigmaMil, 3.92, 1e-9, 'the 95% band is 3.92 sigma tall');
near(cone(1000, 10).ninetyFiveIn, cone(1000, 10).ninetyFiveMil * 1000 * 36 / 1000 / 1000 * 1000, 0.01, 'inches and mils agree at 1000 yd');
ok(cone(1000, 10).oneSigmaIn > 1 && cone(1000, 10).oneSigmaIn < 6, `10 fps SD should be a couple of inches at 1000 yd, got ${cone(1000, 10).oneSigmaIn.toFixed(1)}`);
ok(Number.isFinite(cone(1936, 50).ninetyFiveIn), 'a poor load at extreme range still resolves');

/* ------------------------------------------------------------------ *
 * 9. Budget
 * ------------------------------------------------------------------ */
const started = performance.now();
for (let i = 0; i < 50; i++) calculateBallistics({ ...defaultInputs, rangeYd: MAX_RANGE_YD, windSpeedMph: i % 20 });
const perSolution = (performance.now() - started) / 50;
ok(perSolution < 8, `a full 1.1-mile solution should stay interactive, took ${perSolution.toFixed(2)} ms`);

console.log(`Ballistics checks passed (${checks} assertions, ${perSolution.toFixed(2)} ms per full-range solution).`);
