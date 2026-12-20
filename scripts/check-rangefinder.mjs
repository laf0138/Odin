import assert from 'node:assert/strict';
import { rangeYdFromMils, milsFromRange, angularSizeMils, focalPxFromReference, normalizeFocal, focalPxFromNormalized, drawnScale, rangeUncertainty, edgeErrPx, stadiametricFix, RANGE_TARGETS } from '../app/lib/rangefinder.ts';

let checks = 0;
const ok = (c, m) => { assert.ok(c, m); checks++; };
const near = (a, b, tol, m) => ok(Math.abs(a - b) <= tol, `${m} — got ${a}, expected ${b} +/- ${tol}`);

/* ---- the stadiametric formula (1 mil = 3.6 in at 100 yd) ---- */
near(rangeYdFromMils(18, 1), 500, 1e-9, '18 in at 1 mil is 500 yd');
near(rangeYdFromMils(36, 2), 500, 1e-9, '36 in at 2 mil is 500 yd');
near(rangeYdFromMils(10, 4), 69.4444444, 1e-6, '10 in at 4 mil');
near(milsFromRange(18, 100), 5, 1e-12, '18 in at 100 yd is 5 mil');
near(milsFromRange(36, 1000), 1, 1e-12, '36 in at 1000 yd is 1 mil');
near(rangeYdFromMils(18, milsFromRange(18, 437)), 437, 1e-9, 'range/mil round trip');
assert.equal(rangeYdFromMils(0, 1), null); checks++;
assert.equal(rangeYdFromMils(18, 0), null); checks++;
assert.equal(rangeYdFromMils(18, -1), null); checks++;
assert.equal(rangeYdFromMils(NaN, 1), null); checks++;
assert.equal(milsFromRange(18, 0), null); checks++;

/* ---- angles are atan differences from the image centre ---- */
near(angularSizeMils(-1.5, 1.5, 3000), 0.99999992, 1e-7, 'centred 3 px at f=3000 px is 1 mil');
near(angularSizeMils(1.5, -1.5, 3000), 0.99999992, 1e-7, 'edge order does not matter');
// Independent value from tan(a-b) = (0.6-0.5)/(1+0.6*0.5) at f = 1000, edges 500 and 600 px off centre.
near(angularSizeMils(500, 600, 1000), 76.771891, 1e-5, 'off-centre span uses atan, not a flat scale');
ok(angularSizeMils(500, 600, 1000) < (100 / 1000) * 1000, 'off-centre span is smaller than the small-angle estimate');
assert.equal(angularSizeMils(0, 10, 0), null); checks++;
assert.equal(angularSizeMils(0, NaN, 100), null); checks++;

/* ---- calibration: solve the focal length from a reference, then ranging it back ---- */
// 18 in at 100 yd is 5 mil; centred span 2*f*tan(2.5 mrad) = 16.350034 px at f = 3270 px.
near(focalPxFromReference(-8.175017, 8.175017, 18, 100), 3270, 0.01, 'centred reference recovers f');
near(focalPxFromReference(8.175017, -8.175017, 18, 100), 3270, 0.01, 'reference edge order does not matter');
// Off-centre: f = 2500, lower edge 300 px, upper edge 312.687718 px for the same 5 mil.
near(focalPxFromReference(300, 312.687718, 18, 100), 2500, 0.01, 'off-centre reference recovers f');
near(focalPxFromReference(-300, -312.687718, 18, 100), 2500, 0.01, 'negative-side reference recovers f');
assert.equal(focalPxFromReference(5, 5, 18, 100), null, 'zero-width bracket cannot calibrate'); checks++;
assert.equal(focalPxFromReference(0, 10, 0, 100), null); checks++;
assert.equal(focalPxFromReference(0, 10, 18, 0), null); checks++;
{
  // Calibrate, then range the same 18 in target at 100 yd and at 500 yd.
  const f = focalPxFromReference(-30, 30, 18, 100);
  const at100 = stadiametricFix({ p1Px: -30, p2Px: 30, focalPx: f, sizeIn: 18, sizeTolFrac: 0, calTolFrac: 0, edgeErr: 1 });
  near(at100.rangeYd, 100, 1e-6, 'calibrated target reads its own range');
  const halfAngle = Math.tan(0.001); // 1 mil total => each edge tan(0.5 mrad)
  void halfAngle;
  const px500 = 2 * f * Math.tan(milsFromRange(18, 500) / 2000);
  const at500 = stadiametricFix({ p1Px: -px500 / 2, p2Px: px500 / 2, focalPx: f, sizeIn: 18, sizeTolFrac: 0, calTolFrac: 0, edgeErr: 1 });
  near(at500.rangeYd, 500, 1e-6, 'same camera, same target at 500 yd');
  near(at500.mils, 1, 1e-9, '500 yd reads 1 mil');
}

/* ---- resolution-independent focal constant ---- */
{
  const fNorm = normalizeFocal(3270, 3840, 2160, 1);
  near(fNorm, 3270 / 3840, 1e-12, 'normalised by the long side');
  near(focalPxFromNormalized(fNorm, 1920, 1080, 1), 1635, 1e-9, 'half-resolution stream gets half the pixels');
  near(focalPxFromNormalized(fNorm, 2160, 3840, 1), 3270, 1e-9, 'portrait or landscape use the same long side');
  const f2 = normalizeFocal(6540, 3840, 2160, 2);
  near(f2, fNorm, 1e-12, 'a 2x hardware zoom calibration normalises back to 1x');
  near(focalPxFromNormalized(fNorm, 3840, 2160, 2), 6540, 1e-9, 'a 2x hardware zoom doubles the focal length');
  assert.equal(normalizeFocal(0, 3840, 2160, 1), null); checks++;
  assert.equal(normalizeFocal(3270, 0, 0, 1), null); checks++;
  assert.equal(focalPxFromNormalized(0.8, 3840, 2160, 0), null); checks++;
}

/* ---- screen-to-source scale ---- */
near(drawnScale(390, 844, 2160, 3840, 1), 0.2197917, 1e-6, 'portrait stream cover-fit on a phone');
near(drawnScale(390, 844, 2160, 3840, 8), 1.7583333, 1e-6, '8x digital crop scales the drawn picture');
near(drawnScale(390, 844, 3840, 2160, 1), 0.3907407, 1e-6, 'landscape stream in a portrait box is cropped to fit the height');
assert.equal(drawnScale(0, 844, 2160, 3840, 1), null); checks++;
near(edgeErrPx(0.21979), 2.2749, 1e-3, 'coarse drawing means a coarse edge');
near(edgeErrPx(1.7583), 1, 1e-9, 'an edge is never better than one source pixel');
near(edgeErrPx(0), 1, 1e-9, 'bad scale falls back to one pixel');

/* ---- uncertainty ---- */
near(rangeUncertainty(30, 1, 0.05, 0.03), 0.07498148, 1e-7, 'edge, size and calibration add in quadrature');
near(rangeUncertainty(30, 1, 0, 0), Math.SQRT2 / 30, 1e-12, 'edge-only term');
ok(rangeUncertainty(10, 1, 0, 0) > rangeUncertainty(100, 1, 0, 0), 'a smaller span is less certain');
assert.equal(rangeUncertainty(0, 1, 0, 0), null); checks++;
{
  const fix = stadiametricFix({ p1Px: -15, p2Px: 15, focalPx: 3000, sizeIn: 18, sizeTolFrac: 0.12, calTolFrac: 0.03, edgeErr: 1 });
  ok(fix.lowYd < fix.rangeYd && fix.rangeYd < fix.highYd, 'band brackets the estimate');
  near((fix.highYd - fix.rangeYd) / fix.rangeYd, fix.relErr, 1e-12, 'band half-width is relErr');
  near(fix.spanPx, 30, 1e-12, 'span in pixels');
}
assert.equal(stadiametricFix({ p1Px: 0, p2Px: 0, focalPx: 3000, sizeIn: 18, sizeTolFrac: 0, calTolFrac: 0, edgeErr: 1 }), null, 'no bracket, no range'); checks++;

/* ---- target list ---- */
ok(RANGE_TARGETS.length >= 8, 'target list is populated');
ok(new Set(RANGE_TARGETS.map((t) => t.id)).size === RANGE_TARGETS.length, 'target ids are unique');
ok(RANGE_TARGETS.every((t) => t.sizeIn > 0 && t.tolFrac >= 0 && t.tolFrac < 0.5), 'every target has a sane size and tolerance');
ok(RANGE_TARGETS.some((t) => t.id === 'custom'), 'custom size is offered');
ok(RANGE_TARGETS.filter((t) => /steel|18 in target|Letter/.test(t.label)).every((t) => t.tolFrac <= 0.01), 'exact-size objects carry no size tolerance');
ok(RANGE_TARGETS.filter((t) => /chest/.test(t.label)).every((t) => t.tolFrac >= 0.1), 'game sizes carry a real tolerance');

console.log(`Rangefinder checks passed (${checks} assertions).`);
