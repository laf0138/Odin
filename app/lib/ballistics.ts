export type BallisticInputs = {
  rangeYd: number;
  currentDialRangeYd: number;
  muzzleVelocityFps: number;
  ballisticCoefficient: number;
  bulletWeightGr: number;
  zeroRangeYd: number;
  sightHeightIn: number;
  temperatureF: number;
  stationPressureInHg: number;
  humidityPct: number;
  altitudeFt: number;
  inclineDeg: number;
  windSpeedMph: number;
  windClock: number;
};

export type TrajectoryPoint = {
  rangeYd: number;
  elevationMil: number;
  windageMil: number;
  velocityFps: number;
  energyFtLb: number;
  timeSec: number;
  pathIn: number;
};

export type BallisticSolution = {
  target: TrajectoryPoint;
  table: TrajectoryPoint[];
  trajectory: TrajectoryPoint[];
  densityRatio: number;
  maxOrdinateFt: number;
  confidence: number;
  warnings: string[];
  model: string;
};

const G_FPS2 = 32.174;
const STANDARD_DENSITY = 1.225;
const DRAG_LENGTH_FT = 17_000;
export const MAX_RANGE_YD = 1_936;

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

/**
 * Every numeric field is user-editable, and an empty <input type="number"> yields
 * Number('') === 0. Left unguarded that puts a zero muzzle velocity or a zero zero-range
 * into the solver and propagates NaN through the entire solution, including the canvases.
 * Clamp to physically sane envelopes before any arithmetic touches these values.
 */
function safe(value: number, min: number, max: number, fallback: number) {
  return Number.isFinite(value) ? clamp(value, min, max) : fallback;
}

export function sanitizeInputs(inputs: BallisticInputs): BallisticInputs {
  return {
    ...inputs,
    rangeYd: safe(inputs.rangeYd, 0, MAX_RANGE_YD, 100),
    currentDialRangeYd: safe(inputs.currentDialRangeYd, 0, MAX_RANGE_YD, 100),
    muzzleVelocityFps: safe(inputs.muzzleVelocityFps, 300, 5000, 2700),
    ballisticCoefficient: safe(inputs.ballisticCoefficient, 0.05, 1.5, 0.3),
    bulletWeightGr: safe(inputs.bulletWeightGr, 10, 1000, 140),
    zeroRangeYd: safe(inputs.zeroRangeYd, 25, MAX_RANGE_YD, 100),
    sightHeightIn: safe(inputs.sightHeightIn, 0, 12, 1.5),
    temperatureF: safe(inputs.temperatureF, -60, 140, 59),
    stationPressureInHg: safe(inputs.stationPressureInHg, 10, 35, 29.92),
    humidityPct: safe(inputs.humidityPct, 0, 100, 0),
    altitudeFt: safe(inputs.altitudeFt, -1400, 30000, 0),
    inclineDeg: safe(inputs.inclineDeg, -60, 60, 0),
    windSpeedMph: safe(inputs.windSpeedMph, 0, 100, 0),
    windClock: safe(inputs.windClock, 0, 12, 12),
  };
}

function airDensityRatio(inputs: BallisticInputs) {
  const tempK = (inputs.temperatureF - 32) * (5 / 9) + 273.15;
  const pressurePa = inputs.stationPressureInHg * 3386.389;
  const saturationPa = 610.94 * Math.exp((17.625 * (tempK - 273.15)) / (tempK - 30.11));
  const vaporPressure = saturationPa * clamp(inputs.humidityPct, 0, 100) / 100;
  const dryPressure = Math.max(0, pressurePa - vaporPressure);
  const density = dryPressure / (287.05 * tempK) + vaporPressure / (461.495 * tempK);
  return density / STANDARD_DENSITY;
}

function stateAtRange(rangeYd: number, inputs: BallisticInputs, densityRatio: number) {
  const rangeFt = Math.max(0, rangeYd * 3);
  const bc = clamp(inputs.ballisticCoefficient, 0.05, 1.5);
  const decay = densityRatio / (DRAG_LENGTH_FT * bc);
  const velocity = inputs.muzzleVelocityFps * Math.exp(-decay * rangeFt);
  const time = rangeFt === 0
    ? 0
    : (Math.exp(decay * rangeFt) - 1) / (inputs.muzzleVelocityFps * decay);
  return { rangeFt, velocity, time };
}

export function calculateBallistics(rawInputs: BallisticInputs): BallisticSolution {
  const inputs = sanitizeInputs(rawInputs);
  const densityRatio = airDensityRatio(inputs);
  const zero = stateAtRange(inputs.zeroRangeYd, inputs, densityRatio);
  const sightHeightFt = inputs.sightHeightIn / 12;
  const gravityComponent = G_FPS2 * Math.cos(inputs.inclineDeg * Math.PI / 180);
  const launchVerticalFps = zero.time > 0
    ? (sightHeightFt + 0.5 * gravityComponent * zero.time * zero.time) / zero.time
    : 0;
  const crosswindFps = inputs.windSpeedMph * 1.466667 * Math.sin(inputs.windClock / 12 * Math.PI * 2);

  const pointAt = (rangeYd: number): TrajectoryPoint => {
    const state = stateAtRange(rangeYd, inputs, densityRatio);
    const pathFt = -sightHeightFt + launchVerticalFps * state.time - 0.5 * gravityComponent * state.time * state.time;
    const elevationMil = state.rangeFt > 0 ? (-pathFt / state.rangeFt) * 1000 : 0;
    const lagTime = Math.max(0, state.time - state.rangeFt / inputs.muzzleVelocityFps);
    const driftFt = crosswindFps * lagTime;
    const windageMil = state.rangeFt > 0 ? (driftFt / state.rangeFt) * 1000 : 0;
    const energyFtLb = inputs.bulletWeightGr * state.velocity * state.velocity / 450240;
    return {
      rangeYd,
      elevationMil,
      windageMil,
      velocityFps: state.velocity,
      energyFtLb,
      timeSec: state.time,
      pathIn: pathFt * 12,
    };
  };

  const targetRangeYd = clamp(inputs.rangeYd, 0, MAX_RANGE_YD);
  const maximum = Math.max(targetRangeYd, 1000);
  const trajectory: TrajectoryPoint[] = [];
  for (let yard = 0; yard <= maximum; yard += 10) trajectory.push(pointAt(yard));
  const tableRanges = new Set<number>();
  for (let yard = 100; yard <= targetRangeYd; yard += 100) tableRanges.add(yard);
  tableRanges.add(targetRangeYd);
  const table = [...tableRanges].sort((a, b) => a - b).map(pointAt);
  const target = pointAt(targetRangeYd);
  const maxOrdinateFt = Math.max(0, ...trajectory.filter((p) => p.rangeYd <= targetRangeYd).map((p) => p.pathIn / 12));

  const warnings: string[] = [];
  if (rawInputs.rangeYd > MAX_RANGE_YD) warnings.push('Requested range was limited to the 1.1-mile revision envelope.');
  else if (inputs.rangeYd > 1200) warnings.push('Long-range preview: model confidence is reduced beyond 1,200 yd.');
  if (rawInputs.zeroRangeYd !== inputs.zeroRangeYd) warnings.push('Zero range was out of range and has been clamped; confirm the ballistic zero.');
  if (rawInputs.muzzleVelocityFps !== inputs.muzzleVelocityFps) warnings.push('Muzzle velocity was out of range and has been clamped.');
  if (target.velocityFps < 1_125) warnings.push('Predicted impact velocity is near or below the transonic region.');
  if (inputs.stationPressureInHg < 20 || inputs.stationPressureInHg > 32) warnings.push('Check station pressure; it is outside the usual operating range.');
  if (inputs.ballisticCoefficient < 0.1 || inputs.ballisticCoefficient > 0.8) warnings.push('Ballistic coefficient is unusual; confirm the drag-model source.');
  const confidence = clamp(96 - warnings.length * 9 - (inputs.rangeYd > 1000 ? 6 : 0), 55, 96);

  return {
    target,
    table,
    trajectory,
    densityRatio,
    maxOrdinateFt,
    confidence,
    warnings,
    model: 'ODIN preview point-mass · exponential G7 proxy',
  };
}

export const defaultInputs: BallisticInputs = {
  rangeYd: 700,
  currentDialRangeYd: 100,
  muzzleVelocityFps: 2720,
  ballisticCoefficient: 0.326,
  bulletWeightGr: 140,
  zeroRangeYd: 100,
  sightHeightIn: 2.1,
  temperatureF: 61,
  stationPressureInHg: 24.12,
  humidityPct: 28,
  altitudeFt: 6240,
  inclineDeg: 4,
  windSpeedMph: 12,
  windClock: 3,
};
