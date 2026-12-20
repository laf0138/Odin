/**
 * Stadiametric ranging from a phone camera. Pure functions only; the camera and the
 * on-screen bracket lines live in page.tsx.
 *
 * range (yd) = target size (in) x 1000 / (36 x mils)       [1 mil = 3.6 in at 100 yd]
 *
 * The camera has no printed mil scale, so its focal length in pixels is measured once by
 * bracketing something of known size at a known range ("calibration"). Angles are then
 * atan differences from the image centre, so they stay right away from the middle of the frame.
 *
 * Focal length is stored as a fraction of the video's long side at 1x optical zoom, so it
 * survives a change of stream resolution. A digital crop changes only how big the picture is
 * drawn, never the source focal length, so it does not enter the calibration at all.
 */

export const IN_PER_MIL_PER_YD = 0.036; // inches subtended by 1 mil at 1 yd

/** Edge uncertainty of one bracket line, in source pixels, floored at what the picture can show. */
export const MIN_EDGE_ERR_PX = 1;

export function rangeYdFromMils(sizeIn: number, mils: number): number | null {
  if (!(sizeIn > 0) || !(mils > 0) || !Number.isFinite(sizeIn) || !Number.isFinite(mils)) return null;
  return sizeIn / (IN_PER_MIL_PER_YD * mils);
}

export function milsFromRange(sizeIn: number, rangeYd: number): number | null {
  if (!(sizeIn > 0) || !(rangeYd > 0) || !Number.isFinite(sizeIn) || !Number.isFinite(rangeYd)) return null;
  return sizeIn / (IN_PER_MIL_PER_YD * rangeYd);
}

/**
 * Angle in mils between two points on one axis of the image. Positions are source pixels
 * measured from the image centre (the principal point is taken to be the centre).
 */
export function angularSizeMils(p1Px: number, p2Px: number, focalPx: number): number | null {
  if (!(focalPx > 0) || !Number.isFinite(p1Px) || !Number.isFinite(p2Px)) return null;
  return Math.abs(Math.atan(p2Px / focalPx) - Math.atan(p1Px / focalPx)) * 1000;
}

/**
 * Focal length in source pixels from a reference of known size at a known range. The two edges
 * are centred-pixel positions on one axis. Exact inverse of angularSizeMils for a symmetric span.
 */
export function focalPxFromReference(p1Px: number, p2Px: number, refSizeIn: number, refRangeYd: number): number | null {
  const mils = milsFromRange(refSizeIn, refRangeYd);
  if (mils === null || !Number.isFinite(p1Px) || !Number.isFinite(p2Px)) return null;
  const target = mils / 1000; // radians subtended
  if (!(target > 0) || target >= Math.PI / 2) return null;
  // Solve atan(hi/f) - atan(lo/f) = target for f by bisection. With the edges on opposite sides of
  // the centre the span falls steadily with f; with both on one side it peaks at f = sqrt(lo*hi)
  // and a real camera is on the long (falling) branch, so the search starts there.
  const lo0 = Math.min(p1Px, p2Px), hi0 = Math.max(p1Px, p2Px);
  if (!(hi0 - lo0 > 0)) return null;
  const span = (f: number) => Math.atan(hi0 / f) - Math.atan(lo0 / f);
  let lo = lo0 * hi0 > 0 ? Math.sqrt(lo0 * hi0) : 1e-3, hi = 1e7;
  if (span(lo) < target || span(hi) > target) return null;
  for (let i = 0; i < 200; i += 1) {
    const mid = Math.sqrt(lo * hi); // geometric: f spans many decades
    if (span(mid) > target) lo = mid; else hi = mid;
  }
  return Math.sqrt(lo * hi);
}

/** Convert source-pixel focal length to the stored, resolution-independent form. */
export function normalizeFocal(focalPx: number, videoW: number, videoH: number, opticalZoom: number): number | null {
  const longSide = Math.max(videoW, videoH);
  if (!(focalPx > 0) || !(longSide > 0) || !(opticalZoom > 0)) return null;
  return focalPx / longSide / opticalZoom;
}

export function focalPxFromNormalized(fNorm: number, videoW: number, videoH: number, opticalZoom: number): number | null {
  const longSide = Math.max(videoW, videoH);
  if (!(fNorm > 0) || !(longSide > 0) || !(opticalZoom > 0)) return null;
  return fNorm * longSide * opticalZoom;
}

/**
 * Source pixels per CSS pixel is 1/S, with S the drawn scale of the picture: CSS pixels per source
 * pixel for an object-fit: cover box, times the digital crop.
 */
export function drawnScale(boxW: number, boxH: number, videoW: number, videoH: number, digitalZoom: number): number | null {
  if (!(boxW > 0) || !(boxH > 0) || !(videoW > 0) || !(videoH > 0) || !(digitalZoom > 0)) return null;
  return Math.max(boxW / videoW, boxH / videoH) * digitalZoom;
}

/**
 * Relative 1-sigma-style uncertainty of a range (fraction). Edge placement on both lines, the
 * assumed target size, and the stored calibration add in quadrature.
 */
export function rangeUncertainty(spanPx: number, edgeErrPx: number, sizeTolFrac: number, calTolFrac: number): number | null {
  if (!(spanPx > 0) || !(edgeErrPx >= 0)) return null;
  const edge = Math.SQRT2 * edgeErrPx / spanPx;
  return Math.sqrt(edge * edge + sizeTolFrac * sizeTolFrac + calTolFrac * calTolFrac);
}

/** Edge error of one line: the picture's own resolution, or half a screen pixel of drag if that is coarser. */
export function edgeErrPx(drawnScaleS: number): number {
  return Math.max(MIN_EDGE_ERR_PX, drawnScaleS > 0 ? 0.5 / drawnScaleS : MIN_EDGE_ERR_PX);
}

export type RangeFix = { rangeYd: number; mils: number; spanPx: number; relErr: number; lowYd: number; highYd: number };

/** One ranging result from two bracket positions, all inputs in source pixels from the image centre. */
export function stadiametricFix(opts: { p1Px: number; p2Px: number; focalPx: number; sizeIn: number; sizeTolFrac: number; calTolFrac: number; edgeErr: number }): RangeFix | null {
  const mils = angularSizeMils(opts.p1Px, opts.p2Px, opts.focalPx);
  if (mils === null) return null;
  const rangeYd = rangeYdFromMils(opts.sizeIn, mils);
  if (rangeYd === null) return null;
  const spanPx = Math.abs(opts.p2Px - opts.p1Px);
  const relErr = rangeUncertainty(spanPx, opts.edgeErr, opts.sizeTolFrac, opts.calTolFrac);
  if (relErr === null) return null;
  return { rangeYd, mils, spanPx, relErr, lowYd: rangeYd * (1 - relErr), highYd: rangeYd * (1 + relErr) };
}

export type RangeTarget = { id: string; label: string; sizeIn: number; tolFrac: number };

/**
 * Named sizes. Steel and paper are exact. Game sizes are rules of thumb that vary by animal and
 * angle, so they carry a tolerance that widens the reported range band; chest depth is the
 * brisket-to-withers depth seen broadside.
 */
export const RANGE_TARGETS: RangeTarget[] = [
  { id: 'plate-8', label: '8 in steel plate', sizeIn: 8, tolFrac: 0.01 },
  { id: 'plate-10', label: '10 in steel plate', sizeIn: 10, tolFrac: 0.01 },
  { id: 'plate-12', label: '12 in steel plate', sizeIn: 12, tolFrac: 0.01 },
  { id: 'plate-18', label: '18 in target', sizeIn: 18, tolFrac: 0.01 },
  { id: 'plate-24', label: '24 in steel plate', sizeIn: 24, tolFrac: 0.01 },
  { id: 'letter-long', label: 'US Letter, long side (11 in)', sizeIn: 11, tolFrac: 0.01 },
  { id: 'letter-short', label: 'US Letter, short side (8.5 in)', sizeIn: 8.5, tolFrac: 0.01 },
  { id: 'pronghorn-chest', label: 'Pronghorn chest (~15 in)', sizeIn: 15, tolFrac: 0.12 },
  { id: 'deer-chest', label: 'Mule deer chest (~18 in)', sizeIn: 18, tolFrac: 0.12 },
  { id: 'elk-chest', label: 'Elk chest (~25 in)', sizeIn: 25, tolFrac: 0.15 },
  { id: 'custom', label: 'Custom size', sizeIn: 18, tolFrac: 0.02 },
];
