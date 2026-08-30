import assert from 'node:assert/strict';
import { MAX_RANGE_YD, calculateBallistics, defaultInputs } from '../app/lib/ballistics.ts';

const baseline = calculateBallistics(defaultInputs);
const calm = calculateBallistics({ ...defaultInputs, windSpeedMph: 0 });
const longRange = calculateBallistics({ ...defaultInputs, rangeYd: MAX_RANGE_YD });
const overLimit = calculateBallistics({ ...defaultInputs, rangeYd: MAX_RANGE_YD + 500 });
const zero = baseline.trajectory.find((point) => point.rangeYd === defaultInputs.zeroRangeYd);

assert.ok(zero, 'zero-range trajectory point should exist');
assert.ok(Math.abs(zero.pathIn) < 0.1, 'path should cross line of sight at zero range');
assert.ok(Math.abs(calm.target.windageMil) < 1e-9, 'calm conditions should produce zero windage');
assert.ok(baseline.trajectory.every((point, index, points) => index === 0 || point.velocityFps <= points[index - 1].velocityFps), 'velocity should decrease monotonically');
assert.ok(baseline.trajectory.every((point) => Object.values(point).every(Number.isFinite)), 'all trajectory outputs should be finite');
assert.ok(baseline.target.timeSec > 0 && baseline.target.energyFtLb > 0, 'target state should remain physical');
assert.equal(longRange.target.rangeYd, MAX_RANGE_YD, '1.1-mile target should be supported');
assert.equal(longRange.table.at(-1)?.rangeYd, MAX_RANGE_YD, 'range card should include the exact selected limit');
assert.ok(longRange.table.length >= 20, 'extended range card should contain 100-yard increments');
assert.equal(overLimit.target.rangeYd, MAX_RANGE_YD, 'requests beyond the revision envelope should be clamped');

console.log('Ballistics invariants passed.');
