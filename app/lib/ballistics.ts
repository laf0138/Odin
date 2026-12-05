/**
 * ODIN exterior ballistics engine.
 *
 * Model: flat-fire point mass integrated with RK4 against the McCoy G7 standard drag
 * function, plus post-hoc spin drift and Coriolis terms.
 *
 * SIGN CONVENTIONS — these are corrections the shooter applies to the scope, never the
 * bullet's displacement:
 *   elevationMil > 0  ->  come UP
 *   windageMil   > 0  ->  come RIGHT
 *   windClock         ->  the clock position the wind blows FROM (3 = from the shooter's right)
 *   twistRateIn  > 0  ->  right-hand twist
 *   azimuthDeg        ->  direction of fire, degrees clockwise from true north
 */

export type BallisticInputs = {
  profileName: string;
  bulletName: string;
  rangeYd: number;
  currentDialRangeYd: number;
  muzzleVelocityFps: number;
  ballisticCoefficient: number;
  bulletWeightGr: number;
  bulletDiameterIn: number;
  bulletLengthIn: number;
  twistRateIn: number;
  zeroRangeYd: number;
  sightHeightIn: number;
  /** Usable elevation above zero for the fitted scope, in mil. 0 means not measured. */
  opticTravelMil: number;
  /** Air temperature at which muzzleVelocityFps was chronographed. */
  muzzleVelocityRefTempF: number;
  /** Propellant velocity sensitivity, fps per degree F. 0 disables the correction. */
  powderSensitivityFpsPerF: number;
  /** Round-to-round muzzle velocity standard deviation, fps. 0 means not characterised. */
  muzzleVelocitySdFps: number;
  /** Measured propellant temperature. Ignored while powderTempTracksAir is set. */
  powderTempF: number;
  powderTempTracksAir: boolean;
  /** Conditions in which the rifle was zeroed. Ignored while zeroAtmosphereTracksCurrent is set. */
  zeroAtmosphereTracksCurrent: boolean;
  zeroTemperatureF: number;
  zeroPressureInHg: number;
  zeroHumidityPct: number;
  temperatureF: number;
  stationPressureInHg: number;
  pressureIsStation: boolean;
  humidityPct: number;
  altitudeFt: number;
  inclineDeg: number;
  windSpeedMph: number;
  windClock: number;
  /** Raw meteorological bearing wind blows FROM (0–360°). Stored so windClock can be recomputed when azimuth changes. */
  windFromDeg?: number;
  latitudeDeg: number;
  azimuthDeg: number;
};

export type TrajectoryPoint = {
  rangeYd: number;
  elevationMil: number;
  windageMil: number;
  velocityFps: number;
  machNumber: number;
  energyFtLb: number;
  timeSec: number;
  pathIn: number;
  /** Correction components, in mil, that sum into elevationMil / windageMil. */
  windMil: number;
  spinDriftMil: number;
  aeroJumpMil: number;
  coriolisHorizontalMil: number;
  coriolisVerticalMil: number;
};

export type VelocityCone = {
  sdFps: number;
  /** Half-height of the one-sigma band at the target. */
  oneSigmaMil: number;
  oneSigmaIn: number;
  /** Full height of the band containing ~95% of rounds, i.e. plus and minus 1.96 sigma. */
  ninetyFiveMil: number;
  ninetyFiveIn: number;
};

export type BallisticSolution = {
  target: TrajectoryPoint;
  table: TrajectoryPoint[];
  trajectory: TrajectoryPoint[];
  densityRatio: number;
  stationPressureInHg: number;
  /** Muzzle velocity after the propellant-temperature correction. */
  muzzleVelocityFps: number;
  powderTempF: number;
  speedOfSoundFps: number;
  stabilityFactor: number;
  /** Vertical dispersion implied by round-to-round velocity spread. Null when uncharacterised. */
  velocityCone: VelocityCone | null;
  maxOrdinateFt: number;
  /**
   * Reads any range off the integration that produced this solution. The turret reference
   * needed a second full solve per keystroke before this existed, which doubled the cost of
   * every drag of the range slider for one number.
   */
  pointAt: (rangeYd: number) => TrajectoryPoint;
  confidence: number;
  confidenceNotes: string[];
  warnings: string[];
  model: string;
};

const G_FPS2 = 32.174;
const STANDARD_DENSITY = 1.225;
const EARTH_RATE_RAD_S = 7.292115e-5;
const MOA_PER_MIL = 3.43775;
const FPS_PER_MPH = 1.466667;
/** (pi/8) * standard air density (lb/ft^3) / 144, so that BC may be used in lb/in^2. */
const DRAG_K = Math.PI / 8 * 0.0764742 / 144;
/** grains -> ft-lb: 7000 gr/lb, and v^2/2g. */
const ENERGY_DIVISOR = 7000 * 2 * G_FPS2;
const INTEGRATION_STEP_FT = 1;
export const MAX_RANGE_YD = 1_936;

/**
 * McCoy G7 standard drag function, Cd against Mach number, as published by JBM Ballistics
 * from Robert McCoy's Ballistics Research Laboratory tables.
 *
 * The previous engine used v = v0 * exp(-k*x), which is a constant-Cd model. One exponential
 * cannot represent the transonic drag rise: Cd climbs from 0.12 to 0.40 between Mach 0.9 and
 * Mach 1.05, so the single decay constant that fits at 300 yd is 11% wrong at 1,200 yd and
 * 11% wrong the other way at 1,900 yd.
 */
const G7_MACH = [0, .05, .1, .15, .2, .25, .3, .35, .4, .45, .5, .55, .6, .65, .7, .725, .75, .775, .8, .825, .85, .875, .9, .925, .95, .975, 1, 1.025, 1.05, 1.075, 1.1, 1.125, 1.15, 1.2, 1.25, 1.3, 1.35, 1.4, 1.5, 1.55, 1.6, 1.65, 1.7, 1.75, 1.8, 1.85, 1.9, 1.95, 2, 2.05, 2.1, 2.15, 2.2, 2.25, 2.3, 2.35, 2.4, 2.45, 2.5, 2.55, 2.6, 2.65, 2.7, 2.75, 2.8, 2.85, 2.9, 2.95, 3, 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9, 4, 4.2, 4.4, 4.6, 4.8, 5];
const G7_CD = [.1198, .1197, .1196, .1194, .1193, .1194, .1194, .1194, .1193, .1193, .1194, .1193, .1194, .1197, .1202, .1207, .1215, .1226, .1242, .1266, .1306, .1368, .1464, .166, .2054, .2993, .3803, .4015, .4043, .4034, .4014, .3987, .3955, .3884, .381, .3732, .3657, .358, .344, .3376, .3315, .326, .3209, .316, .3117, .3078, .3042, .301, .298, .2951, .2922, .2892, .2864, .2835, .2807, .2779, .2752, .2725, .2697, .267, .2643, .2615, .2588, .2561, .2533, .2506, .2479, .2451, .2424, .2368, .2313, .2258, .2205, .2154, .2106, .206, .2017, .1975, .1935, .1861, .1793, .173, .1672, .1618];

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function dragCoefficientG7(mach: number) {
  const last = G7_MACH.length - 1;
  if (!(mach > 0)) return G7_CD[0];
  if (mach >= G7_MACH[last]) return G7_CD[last];
  let lo = 0, hi = last;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (G7_MACH[mid] <= mach) lo = mid; else hi = mid; }
  return G7_CD[lo] + (G7_CD[hi] - G7_CD[lo]) * (mach - G7_MACH[lo]) / (G7_MACH[hi] - G7_MACH[lo]);
}

/**
 * Every numeric field is user-editable, and an empty <input type="number"> yields
 * Number('') === 0. Left unguarded that puts a zero muzzle velocity or a zero zero-range
 * into the solver and propagates NaN through the entire solution, including the canvases.
 */
function safe(value: number, min: number, max: number, fallback: number) {
  return Number.isFinite(value) ? clamp(value, min, max) : fallback;
}

export function sanitizeInputs(inputs: BallisticInputs): BallisticInputs {
  return {
    ...inputs,
    profileName: typeof inputs.profileName === 'string' && inputs.profileName.trim() ? inputs.profileName : 'Unnamed profile',
    bulletName: typeof inputs.bulletName === 'string' ? inputs.bulletName : '',
    rangeYd: safe(inputs.rangeYd, 0, MAX_RANGE_YD, 100),
    currentDialRangeYd: safe(inputs.currentDialRangeYd, 0, MAX_RANGE_YD, 100),
    muzzleVelocityFps: safe(inputs.muzzleVelocityFps, 300, 5000, 2700),
    ballisticCoefficient: safe(inputs.ballisticCoefficient, 0.05, 1.5, 0.3),
    bulletWeightGr: safe(inputs.bulletWeightGr, 10, 1000, 140),
    bulletDiameterIn: safe(inputs.bulletDiameterIn, 0.1, 1, 0.308),
    bulletLengthIn: safe(inputs.bulletLengthIn, 0.2, 6, 1.2),
    twistRateIn: safe(inputs.twistRateIn, -40, 40, 10),
    zeroRangeYd: safe(inputs.zeroRangeYd, 25, MAX_RANGE_YD, 100),
    sightHeightIn: safe(inputs.sightHeightIn, 0, 12, 1.5),
    opticTravelMil: safe(inputs.opticTravelMil, 0, 40, 0),
    muzzleVelocityRefTempF: safe(inputs.muzzleVelocityRefTempF, -60, 140, 59),
    powderSensitivityFpsPerF: safe(inputs.powderSensitivityFpsPerF, 0, 5, 0),
    muzzleVelocitySdFps: safe(inputs.muzzleVelocitySdFps, 0, 200, 0),
    powderTempF: safe(inputs.powderTempF, -60, 160, 59),
    zeroTemperatureF: safe(inputs.zeroTemperatureF, -60, 140, 59),
    zeroPressureInHg: safe(inputs.zeroPressureInHg, 10, 35, 29.92),
    zeroHumidityPct: safe(inputs.zeroHumidityPct, 0, 100, 0),
    temperatureF: safe(inputs.temperatureF, -60, 140, 59),
    stationPressureInHg: safe(inputs.stationPressureInHg, 10, 35, 29.92),
    humidityPct: safe(inputs.humidityPct, 0, 100, 0),
    altitudeFt: safe(inputs.altitudeFt, -1400, 30000, 0),
    inclineDeg: safe(inputs.inclineDeg, -60, 60, 0),
    windSpeedMph: safe(inputs.windSpeedMph, 0, 100, 0),
    windClock: safe(inputs.windClock, 0, 12, 12),
    windFromDeg: inputs.windFromDeg,
    latitudeDeg: safe(inputs.latitudeDeg, -90, 90, 0),
    azimuthDeg: safe(inputs.azimuthDeg, 0, 360, 0),
  };
}

/** Mach 1 depends only on temperature; a fixed 1,125 fps is wrong by 50 fps across a season. */
export function speedOfSoundFps(temperatureF: number) {
  return 49.0223 * Math.sqrt(Math.max(1, temperatureF + 459.67));
}

/**
 * Air density needs the pressure at the shooter, not the sea-level-corrected figure a weather
 * app reports. When the user supplies a corrected reading, back out station pressure from the
 * ICAO standard-atmosphere lapse; altitudeFt previously fed nothing at all.
 */
function resolveStationPressure(inputs: BallisticInputs) {
  if (inputs.pressureIsStation) return inputs.stationPressureInHg;
  return inputs.stationPressureInHg * Math.pow(1 - 6.8755856e-6 * inputs.altitudeFt, 5.2558797);
}

function airDensityRatio(inputs: BallisticInputs, stationInHg: number) {
  const tempK = (inputs.temperatureF - 32) * (5 / 9) + 273.15;
  const pressurePa = stationInHg * 3386.389;
  const saturationPa = 610.94 * Math.exp((17.625 * (tempK - 273.15)) / (tempK - 30.11));
  const vaporPressure = saturationPa * clamp(inputs.humidityPct, 0, 100) / 100;
  const dryPressure = Math.max(0, pressurePa - vaporPressure);
  const density = dryPressure / (287.05 * tempK) + vaporPressure / (461.495 * tempK);
  return density / STANDARD_DENSITY;
}

/** Miller twist-rule gyroscopic stability factor, used to scale Litz's spin-drift estimate. */
function millerStability(inputs: BallisticInputs, stationInHg: number, muzzleVelocityFps: number) {
  const d = inputs.bulletDiameterIn;
  const lengthCal = inputs.bulletLengthIn / d;
  const twistCal = Math.abs(inputs.twistRateIn) / d;
  if (!(twistCal > 0) || !(lengthCal > 0)) return 0;
  const base = 30 * inputs.bulletWeightGr / (twistCal * twistCal * d * d * d * lengthCal * (1 + lengthCal * lengthCal));
  const velocityCorrection = Math.cbrt(muzzleVelocityFps / 2800);
  const airCorrection = ((inputs.temperatureF + 460) / 519) * (29.92 / Math.max(1, stationInHg));
  return base * velocityCorrection * airCorrection;
}

type FlightSample = { velocityFps: number; timeSec: number; dropIntegral: number };

/**
 * Flat-fire integration against down-range distance, RK4 over the coupled system
 *
 *   dv/dx  = -(rho/rho_std) * Cd(M) * v / (K * BC)
 *   dt/dx  = 1/v
 *   dI1/dx = 1/v^2
 *   dI2/dx = I1
 *
 * The trajectory slope obeys ds/dx = -g/v^2, so the drop below the straight bore line is
 * g * I2, NOT the schoolbook g*t^2/2. Those agree only for a projectile that does not slow
 * down: drag damps the vertical velocity too, and at 1,000 yd the naive form overstates drop
 * by roughly 20%. I1 and I2 therefore have to be accumulated inside the same integration.
 */
function integrateFlight(inputs: BallisticInputs, densityRatio: number, maxRangeYd: number, muzzleVelocityFps: number, temperatureF: number): FlightSample[] {
  const soundFps = speedOfSoundFps(temperatureF);
  const k = DRAG_K * densityRatio / inputs.ballisticCoefficient;
  const dvdx = (v: number) => -k * dragCoefficientG7(v / soundFps) * v;
  const samples: FlightSample[] = [{ velocityFps: muzzleVelocityFps, timeSec: 0, dropIntegral: 0 }];
  const totalFt = Math.ceil(maxRangeYd * 3) + 3;
  const dx = INTEGRATION_STEP_FT;
  let v = muzzleVelocityFps, t = 0, i1 = 0, i2 = 0;
  for (let ft = 0; ft < totalFt; ft++) {
    const a1 = dvdx(v), b1 = 1 / v, c1 = 1 / (v * v), d1 = i1;
    const v2 = Math.max(50, v + a1 * dx / 2), i1b = i1 + c1 * dx / 2;
    const a2 = dvdx(v2), b2 = 1 / v2, c2 = 1 / (v2 * v2), d2 = i1b;
    const v3 = Math.max(50, v + a2 * dx / 2), i1c = i1 + c2 * dx / 2;
    const a3 = dvdx(v3), b3 = 1 / v3, c3 = 1 / (v3 * v3), d3 = i1c;
    const v4 = Math.max(50, v + a3 * dx), i1d = i1 + c3 * dx;
    const a4 = dvdx(v4), b4 = 1 / v4, c4 = 1 / (v4 * v4), d4 = i1d;
    v = Math.max(50, v + (a1 + 2 * a2 + 2 * a3 + a4) * dx / 6);
    t += (b1 + 2 * b2 + 2 * b3 + b4) * dx / 6;
    i2 += (d1 + 2 * d2 + 2 * d3 + d4) * dx / 6;
    i1 += (c1 + 2 * c2 + 2 * c3 + c4) * dx / 6;
    if ((ft + 1) % 3 === 0) samples.push({ velocityFps: v, timeSec: t, dropIntegral: i2 });
  }
  return samples;
}

// Invariant: integrateFlight stores exactly one sample per yard (every third 1-ft step), so the
// array index is the range in yards. check-ballistics asserts this; change both together.
function sampleAt(samples: FlightSample[], rangeYd: number): FlightSample {
  const last = samples.length - 1;
  const clamped = clamp(rangeYd, 0, last);
  const lo = Math.floor(clamped), hi = Math.min(last, lo + 1), frac = clamped - lo;
  if (frac === 0 || lo === hi) return samples[lo];
  const mix = (a: number, b: number) => a + (b - a) * frac;
  return {
    velocityFps: mix(samples[lo].velocityFps, samples[hi].velocityFps),
    timeSec: mix(samples[lo].timeSec, samples[hi].timeSec),
    dropIntegral: mix(samples[lo].dropIntegral, samples[hi].dropIntegral),
  };
}

export function calculateBallistics(rawInputs: BallisticInputs): BallisticSolution {
  const inputs = sanitizeInputs(rawInputs);
  const stationInHg = resolveStationPressure(inputs);
  const densityRatio = airDensityRatio(inputs, stationInHg);
  const soundFps = speedOfSoundFps(inputs.temperatureF);

  /**
   * Propellant burn rate tracks the temperature of the powder, not of the air around the
   * shooter. Ammunition left to acclimate in a box reaches that box's temperature, which is
   * why a measured case or box probe is a better input than the weather station reading.
   * Typical single-base powders run about 1 to 2 fps per degree F.
   */
  const powderTempF = inputs.powderTempTracksAir ? inputs.temperatureF : inputs.powderTempF;
  const velocityAt = (propellantTempF: number) =>
    clamp(inputs.muzzleVelocityFps + inputs.powderSensitivityFpsPerF * (propellantTempF - inputs.muzzleVelocityRefTempF), 300, 5000);
  const muzzleVelocityFps = velocityAt(powderTempF);
  // Sg scales with the velocity the bullet actually leaves at, not the chronographed nominal.
  const stabilityFactor = millerStability(inputs, stationInHg, muzzleVelocityFps);

  const targetRangeYd = inputs.rangeYd;
  const chartRangeYd = Math.max(targetRangeYd, 1000);
  const samples = integrateFlight(inputs, densityRatio, Math.max(chartRangeYd, inputs.zeroRangeYd, inputs.currentDialRangeYd), muzzleVelocityFps, inputs.temperatureF);

  /**
   * The bore angle is fixed by the rifle when it was zeroed, so it must be solved in the
   * atmosphere of that day rather than today's. Zeroing indoors at a known temperature and
   * pressure and recording it here is what makes a long-range solution repeatable across
   * seasons; while zeroAtmosphereTracksCurrent is set the app behaves as before.
   */
  const zeroStationInHg = inputs.zeroAtmosphereTracksCurrent ? stationInHg : inputs.zeroPressureInHg;
  const zeroDensityRatio = inputs.zeroAtmosphereTracksCurrent
    ? densityRatio
    : airDensityRatio({ ...inputs, temperatureF: inputs.zeroTemperatureF, humidityPct: inputs.zeroHumidityPct }, zeroStationInHg);
  const zeroSamples = inputs.zeroAtmosphereTracksCurrent
    ? samples
    : integrateFlight(inputs, zeroDensityRatio, inputs.zeroRangeYd, velocityAt(inputs.zeroTemperatureF), inputs.zeroTemperatureF);

  const sightHeightFt = inputs.sightHeightIn / 12;
  // Improved rifleman's rule: only the drop term scales with the cosine of the incline.
  const gravity = G_FPS2 * Math.cos(inputs.inclineDeg * Math.PI / 180);
  // The rifle was zeroed on level ground, so the bore angle must not move with today's incline.
  const zeroDrop = G_FPS2 * sampleAt(zeroSamples, inputs.zeroRangeYd).dropIntegral;
  const zeroFt = inputs.zeroRangeYd * 3;
  // The bore line is straight in space, so the launch angle is a slope in x.
  const tanPhi = zeroFt > 0 ? (sightHeightFt + zeroDrop) / zeroFt : 0;

  // Positive at 3 o'clock. A wind FROM 3 o'clock pushes the bullet left, so this signed value
  // is already the required right-hand correction rather than the drift.
  const crosswindFps = inputs.windSpeedMph * FPS_PER_MPH * Math.sin(inputs.windClock / 12 * Math.PI * 2);
  // A twist rate of zero means "not entered", not "infinitely fast". Without this guard the
  // (Sg + 1.2) term still yields drift for a rifle whose barrel the user never described.
  const twistSign = Math.sign(inputs.twistRateIn);
  const spinDriftScale = stabilityFactor > 0 && twistSign !== 0 ? 1.25 * (stabilityFactor + 1.2) / 12 : 0;

  /**
   * Aerodynamic jump. A crosswind briefly tilts the bullet's axis relative to the airflow as it
   * leaves the muzzle, and a gyroscopically stable bullet answers that off-axis load by
   * deflecting at right angles to it: a horizontal wind produces a VERTICAL error.
   *
   * Litz's estimate, in MOA per mph of crosswind:  0.01*Sg - 0.0024*L + 0.032, L in calibres.
   * It is an angular perturbation imparted at the muzzle, so unlike drop or drift it does not
   * grow with range: the mil value is the same at 300 yd as at 1,900.
   *
   * Direction, which is counter-intuitive: with a right-hand twist a wind from the RIGHT puts
   * the bullet HIGH, so the correction is downward. Guarded on stability for the same reason as
   * spin drift, since an uncharacterised barrel must not manufacture a correction.
   */
  const bulletLengthCal = inputs.bulletLengthIn / inputs.bulletDiameterIn;
  const jumpMoaPerMph = stabilityFactor > 0 && twistSign !== 0
    ? Math.max(0, 0.01 * stabilityFactor - 0.0024 * bulletLengthCal + 0.032)
    : 0;
  const aeroJumpMil = -twistSign * jumpMoaPerMph * (crosswindFps / FPS_PER_MPH) / MOA_PER_MIL;
  const latRad = inputs.latitudeDeg * Math.PI / 180;
  const azRad = inputs.azimuthDeg * Math.PI / 180;

  const pointAt = (requestedRangeYd: number): TrajectoryPoint => {
    // Clamp once so the sampled state and the geometry always describe the same range.
    const rangeYd = clamp(requestedRangeYd, 0, samples.length - 1);
    const state = sampleAt(samples, rangeYd);
    const rangeFt = rangeYd * 3;
    const t = state.timeSec;
    const pathFt = rangeFt * tanPhi - gravity * state.dropIntegral - sightHeightFt;
    const toMil = rangeFt > 0 ? 1000 / rangeFt : 0;

    const dropMil = -pathFt * toMil;
    const windMil = crosswindFps * Math.max(0, t - rangeFt / muzzleVelocityFps) * toMil;
    // Litz: a right-hand twist drifts the bullet right, so the correction is to the left.
    const spinDriftMil = -twistSign * spinDriftScale * Math.pow(t, 1.83) * toMil;
    // Northern latitudes deflect the bullet right; firing east lifts it.
    const coriolisHorizontalMil = -EARTH_RATE_RAD_S * Math.sin(latRad) * rangeFt * t * toMil;
    const coriolisVerticalMil = -EARTH_RATE_RAD_S * Math.cos(latRad) * Math.sin(azRad) * rangeFt * t * toMil;

    const jumpMil = rangeFt > 0 ? aeroJumpMil : 0;
    return {
      rangeYd,
      elevationMil: dropMil + coriolisVerticalMil + jumpMil,
      windageMil: windMil + spinDriftMil + coriolisHorizontalMil,
      velocityFps: state.velocityFps,
      machNumber: state.velocityFps / soundFps,
      energyFtLb: inputs.bulletWeightGr * state.velocityFps * state.velocityFps / ENERGY_DIVISOR,
      timeSec: t,
      pathIn: pathFt * 12,
      windMil,
      spinDriftMil,
      aeroJumpMil: jumpMil,
      coriolisHorizontalMil,
      coriolisVerticalMil,
    };
  };

  const trajectory: TrajectoryPoint[] = [];
  for (let yard = 0; yard <= chartRangeYd; yard += 10) trajectory.push(pointAt(yard));
  const tableRanges = new Set<number>();
  for (let yard = 100; yard <= targetRangeYd; yard += 100) tableRanges.add(yard);
  tableRanges.add(targetRangeYd);
  const table = [...tableRanges].sort((a, b) => a - b).map(pointAt);
  const target = pointAt(targetRangeYd);
  const maxOrdinateFt = Math.max(0, ...trajectory.filter((p) => p.rangeYd <= targetRangeYd).map((p) => p.pathIn / 12));

  /**
   * Velocity spread becomes vertical spread at range, and it is the term that decides whether a
   * small target is even hittable. Solved by re-running the trajectory one standard deviation
   * either side of the nominal velocity and taking half the difference in elevation, so it
   * inherits the real drag curve instead of assuming drop scales linearly with velocity.
   *
   * The nested calls pass a zero SD, which is what terminates the recursion.
   */
  let velocityCone: VelocityCone | null = null;
  if (inputs.muzzleVelocitySdFps > 0 && targetRangeYd > 0) {
    const elevationAtOffset = (offsetFps: number) => calculateBallistics({
      ...inputs, muzzleVelocitySdFps: 0, muzzleVelocityFps: inputs.muzzleVelocityFps + offsetFps,
    }).target.elevationMil;
    const slow = elevationAtOffset(-inputs.muzzleVelocitySdFps);
    const fast = elevationAtOffset(inputs.muzzleVelocitySdFps);
    const oneSigmaMil = Math.abs(slow - fast) / 2;
    const milToIn = targetRangeYd * 36 / 1000;
    velocityCone = {
      sdFps: inputs.muzzleVelocitySdFps,
      oneSigmaMil,
      oneSigmaIn: oneSigmaMil * milToIn,
      ninetyFiveMil: oneSigmaMil * 3.92,
      ninetyFiveIn: oneSigmaMil * 3.92 * milToIn,
    };
  }

  const warnings: string[] = [];
  const confidenceNotes: string[] = [];
  let confidence = 96;
  if (rawInputs.rangeYd > MAX_RANGE_YD) warnings.push('Requested range was limited to the 1.1-mile revision envelope.');
  if (rawInputs.zeroRangeYd !== inputs.zeroRangeYd) warnings.push('Zero range was out of range and has been clamped; confirm the ballistic zero.');
  if (rawInputs.muzzleVelocityFps !== inputs.muzzleVelocityFps) warnings.push('Muzzle velocity was out of range and has been clamped.');
  if (target.machNumber < 1) {
    warnings.push('Impact is subsonic. Drag past the transonic transition is bullet-specific and this solution is an estimate only.');
    confidence -= 22; confidenceNotes.push('Subsonic impact');
  } else if (target.machNumber < 1.2) {
    warnings.push('Impact is transonic. Expect dispersion and reduced solution accuracy.');
    confidence -= 12; confidenceNotes.push('Transonic impact');
  }
  if (stabilityFactor > 0 && stabilityFactor < 1.4) {
    warnings.push(`Gyroscopic stability is marginal (Sg ${stabilityFactor.toFixed(2)}); the effective BC will be lower than entered.`);
    confidence -= 10; confidenceNotes.push('Marginal stability');
  }
  if (stationInHg < 20 || stationInHg > 32) {
    warnings.push('Check station pressure; it is outside the usual operating range.');
    confidence -= 9; confidenceNotes.push('Unusual station pressure');
  }
  if (inputs.ballisticCoefficient < 0.1 || inputs.ballisticCoefficient > 0.8) {
    warnings.push('Ballistic coefficient is unusual; confirm the drag-model source.');
    confidence -= 9; confidenceNotes.push('Unusual BC');
  }
  if (inputs.windSpeedMph > 0 && inputs.windClock % 6 === 0) confidenceNotes.push('Pure head/tailwind: no crosswind component');
  if (targetRangeYd > 1200) { confidence -= 6; confidenceNotes.push('Beyond 1,200 yd, unverified against live fire'); }
  if (inputs.latitudeDeg === 0 && inputs.azimuthDeg === 0) confidenceNotes.push('Coriolis inactive: latitude and azimuth unset');
  if (inputs.powderSensitivityFpsPerF === 0) confidenceNotes.push('Powder temperature sensitivity not characterised');
  if (inputs.muzzleVelocitySdFps === 0) confidenceNotes.push('Velocity spread not characterised');
  else if (Math.abs(muzzleVelocityFps - inputs.muzzleVelocityFps) >= 15) warnings.push(`Powder at ${powderTempF.toFixed(0)}°F shifts muzzle velocity to ${muzzleVelocityFps.toFixed(0)} fps from the ${inputs.muzzleVelocityRefTempF.toFixed(0)}°F reference.`);
  if (inputs.zeroAtmosphereTracksCurrent) confidenceNotes.push('Zero assumed established in today\'s conditions');

  return {
    target,
    table,
    trajectory,
    pointAt,
    densityRatio,
    stationPressureInHg: stationInHg,
    muzzleVelocityFps,
    powderTempF,
    speedOfSoundFps: soundFps,
    stabilityFactor,
    velocityCone,
    maxOrdinateFt,
    confidence: clamp(confidence, 40, 96),
    confidenceNotes,
    warnings,
    model: 'Point mass · McCoy G7 drag table · RK4 · spin drift, Coriolis, aerodynamic jump',
  };
}

/**
 * Solve for the muzzle velocity that reproduces an observed elevation correction at a known
 * range. One confirmed drop off the rifle is worth more than any published BC or chronograph
 * figure, so truing is the shortest path from "close" to "on call" at distance.
 * Returns null when the observation cannot be met inside a sane velocity envelope, which
 * usually means the BC, the zero or the range is wrong rather than the velocity.
 */
export function trueMuzzleVelocity(inputs: BallisticInputs, observedRangeYd: number, observedElevationMil: number): number | null {
  if (!Number.isFinite(observedRangeYd) || !Number.isFinite(observedElevationMil)) return null;
  const range = clamp(observedRangeYd, 100, MAX_RANGE_YD);
  const elevationAt = (mv: number) => calculateBallistics({ ...inputs, muzzleVelocitySdFps: 0, muzzleVelocityFps: mv, rangeYd: range }).target.elevationMil;
  let lo = 300, hi = 5000;
  // Elevation falls monotonically as velocity rises, so the observation has to be bracketed.
  if (elevationAt(lo) < observedElevationMil || elevationAt(hi) > observedElevationMil) return null;
  for (let i = 0; i < 16; i++) {
    const mid = (lo + hi) / 2;
    if (elevationAt(mid) > observedElevationMil) lo = mid; else hi = mid;
  }
  return Math.round((lo + hi) / 2);
}

export const defaultInputs: BallisticInputs = {
  profileName: 'Atlas / 6.5 CM',
  bulletName: 'Hornady 140 gr ELD Match',
  rangeYd: 700,
  currentDialRangeYd: 100,
  muzzleVelocityFps: 2720,
  ballisticCoefficient: 0.326,
  bulletWeightGr: 140,
  bulletDiameterIn: 0.264,
  bulletLengthIn: 1.35,
  twistRateIn: 8,
  zeroRangeYd: 100,
  sightHeightIn: 2.1,
  opticTravelMil: 0,
  muzzleVelocityRefTempF: 59,
  powderSensitivityFpsPerF: 0,
  muzzleVelocitySdFps: 0,
  powderTempF: 59,
  powderTempTracksAir: true,
  zeroAtmosphereTracksCurrent: true,
  zeroTemperatureF: 68,
  zeroPressureInHg: 29.92,
  zeroHumidityPct: 40,
  temperatureF: 61,
  stationPressureInHg: 24.12,
  pressureIsStation: true,
  humidityPct: 28,
  altitudeFt: 6240,
  inclineDeg: 4,
  windSpeedMph: 12,
  windClock: 3,
  latitudeDeg: 39,
  azimuthDeg: 0,
};
