import assert from 'node:assert/strict';
import { calculateBallistics, defaultInputs } from '../app/lib/ballistics.ts';

const baseline = calculateBallistics(defaultInputs);
const calm = calculateBallistics({ ...defaultInputs, windSpeedMph: 0 });
const zero = baseline.trajectory.find((point) => point.rangeYd === defaultInputs.zeroRangeYd);

assert.ok(zero, 'zero-range trajectory point should exist');
assert.ok(Math.abs(zero.pathIn) < 0.1, 'path should cross line of sight at zero range');
assert.ok(Math.abs(calm.target.windageMil) < 1e-9, 'calm conditions should produce zero windage');
assert.ok(baseline.trajectory.every((point, index, points) => index === 0 || point.velocityFps <= points[index - 1].velocityFps), 'velocity should decrease monotonically');
assert.ok(baseline.trajectory.every((point) => Object.values(point).every(Number.isFinite)), 'all trajectory outputs should be finite');
assert.ok(baseline.target.timeSec > 0 && baseline.target.energyFtLb > 0, 'target state should remain physical');

console.log('Ballistics invariants passed.');
