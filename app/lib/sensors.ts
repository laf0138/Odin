/**
 * Sensor link.
 *
 * The app polls a JSON endpoint for live wind, air and ammunition-temperature readings. The
 * transport is deliberately dumb HTTP+JSON so that anything can serve it: a Pi in the range
 * bag, an ESP32 on a hotspot, or a file pasted in by hand.
 *
 * One constraint drives the deployment shape: a page served over HTTPS may not fetch an
 * http:// endpoint, and browsers offer no way around that. So either the probe serves this app
 * as well as its data (same origin, no mixed content, and the only arrangement that needs no
 * internet at all), or both sides are reachable over HTTPS.
 *
 * Readings are advisory. Nothing here writes to the solver on its own.
 */

export type SensorReading = {
  /** Seconds since epoch, from the payload if it carried a timestamp, otherwise on arrival. */
  atSec: number;
  windMph?: number;
  gustMph?: number;
  /** Compass bearing the wind blows FROM, degrees from true north. */
  windFromDeg?: number;
  temperatureF?: number;
  pressureInHg?: number;
  humidityPct?: number;
  powderTempF?: number;
};

const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

const pick = (source: Record<string, unknown> | undefined, ...keys: string[]): number | undefined => {
  if (!source) return undefined;
  for (const key of keys) { const value = num(source[key]); if (value !== undefined) return value; }
  return undefined;
};

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

const inRange = (value: number | undefined, min: number, max: number) =>
  value !== undefined && value >= min && value <= max ? value : undefined;

/**
 * Tolerant of unit and naming conventions, because the firmware on the other end will be
 * whatever the shooter or a hobbyist board happened to emit. Values outside physical bounds
 * are dropped rather than clamped: a sensor reporting nonsense should go quiet, not lie
 * quietly within range.
 */
export function parseSensorPayload(raw: unknown, receivedAtSec = Date.now() / 1000): SensorReading | null {
  const root = asRecord(raw);
  if (!root) return null;
  const wind = asRecord(root.wind) ?? root;
  const air = asRecord(root.air) ?? asRecord(root.weather) ?? root;
  const ammo = asRecord(root.ammo) ?? asRecord(root.powder) ?? root;

  const mps = pick(wind, 'speedMps', 'windSpeedMps', 'speed_ms');
  const knots = pick(wind, 'speedKnots', 'windSpeedKnots', 'speed_kt', 'knots');
  const kph = pick(wind, 'speedKph', 'speed_kmh');
  const windMph = pick(wind, 'speedMph', 'windSpeedMph', 'speed_mph', 'mph')
    ?? (mps !== undefined ? mps * 2.236936 : undefined)
    ?? (knots !== undefined ? knots * 1.150779 : undefined)
    ?? (kph !== undefined ? kph * 0.621371 : undefined);

  const gustMps = pick(wind, 'gustMps', 'gust_ms');
  const gustKnots = pick(wind, 'gustKnots', 'gust_kt');
  const gustMph = pick(wind, 'gustMph', 'gust_mph', 'gust')
    ?? (gustMps !== undefined ? gustMps * 2.236936 : undefined)
    ?? (gustKnots !== undefined ? gustKnots * 1.150779 : undefined);

  const windFromDegRaw = pick(wind, 'fromDeg', 'directionDeg', 'windFromDeg', 'bearing', 'direction');

  const tempC = pick(air, 'temperatureC', 'tempC', 'temp_c');
  const temperatureF = pick(air, 'temperatureF', 'tempF', 'temp_f')
    ?? (tempC !== undefined ? tempC * 9 / 5 + 32 : undefined);

  const hpa = pick(air, 'pressureHpa', 'pressureMbar', 'pressure_hpa');
  const pressureInHg = pick(air, 'pressureInHg', 'pressure_inhg')
    ?? (hpa !== undefined ? hpa * 0.02952998 : undefined);

  const ammoC = pick(ammo, 'temperatureC', 'powderTempC', 'ammoTempC');
  const powderTempF = pick(ammo, 'powderTempF', 'ammoTempF', 'temperatureF')
    ?? (ammoC !== undefined ? ammoC * 9 / 5 + 32 : undefined);

  const stampSec = num(root.atSec) ?? num(root.timestamp)
    ?? (typeof root.at === 'string' && !Number.isNaN(Date.parse(root.at)) ? Date.parse(root.at) / 1000 : undefined);

  const reading: SensorReading = {
    atSec: stampSec ?? receivedAtSec,
    windMph: inRange(windMph, 0, 200),
    gustMph: inRange(gustMph, 0, 250),
    windFromDeg: windFromDegRaw === undefined ? undefined : ((windFromDegRaw % 360) + 360) % 360,
    temperatureF: inRange(temperatureF, -80, 160),
    pressureInHg: inRange(pressureInHg, 10, 35),
    humidityPct: inRange(pick(air, 'humidityPct', 'humidity', 'rh'), 0, 100),
    powderTempF: inRange(powderTempF, -80, 200),
  };
  const carriesData = ['windMph', 'gustMph', 'windFromDeg', 'temperatureF', 'pressureInHg', 'humidityPct', 'powderTempF']
    .some((key) => reading[key as keyof SensorReading] !== undefined);
  return carriesData ? reading : null;
}

/** Shortest angle between two compass bearings, 0 to 180. */
export function bearingDelta(a: number, b: number) {
  const raw = Math.abs(((a - b) % 360 + 360) % 360);
  return raw > 180 ? 360 - raw : raw;
}

/** A shooter's clock position from a compass bearing and the direction of fire. */
export function clockFromBearing(windFromDeg: number, azimuthDeg: number) {
  const relative = (((windFromDeg - azimuthDeg) % 360) + 360) % 360;
  const clock = relative / 30;
  return Math.round(clock * 2) / 2 % 12 || 12;
}

export type ShearVerdict = {
  shear: boolean;
  dropMph: number;
  pivotDeg: number;
  spanSec: number;
  /** Highest speed seen in the window, i.e. the baseline the drop is measured against. */
  baselineMph: number;
};

export type ShearOptions = { windowSec?: number; dropMph?: number; pivotDeg?: number };

/**
 * Front-boundary and microburst detector.
 *
 * A gust front announces itself as a violent vector change rather than a gradual one: the
 * speed collapses off its baseline while the direction swings hard, inside a couple of
 * seconds. Both conditions must hold together in the same window - wind that merely drops is
 * a lull, and wind that merely pivots is a switch - which is what keeps this from crying wolf
 * on ordinary range conditions.
 *
 * Defaults follow the usual gust-front rule of thumb: 15 knots of collapse and 90 degrees of
 * pivot inside 3 seconds.
 */
export function detectWindShear(samples: SensorReading[], options: ShearOptions = {}): ShearVerdict {
  const windowSec = options.windowSec ?? 3;
  const dropThreshold = options.dropMph ?? 15 * 1.150779;
  const pivotThreshold = options.pivotDeg ?? 90;
  const quiet: ShearVerdict = { shear: false, dropMph: 0, pivotDeg: 0, spanSec: 0, baselineMph: 0 };

  const usable = samples.filter((s) => s.windMph !== undefined).sort((a, b) => a.atSec - b.atSec);
  if (usable.length < 2) return quiet;

  const latest = usable[usable.length - 1];
  const window = usable.filter((s) => latest.atSec - s.atSec <= windowSec);
  if (window.length < 2) return quiet;

  let baseline = window[0];
  for (const sample of window) if ((sample.windMph ?? 0) > (baseline.windMph ?? 0)) baseline = sample;

  const dropMph = (baseline.windMph ?? 0) - (latest.windMph ?? 0);
  const pivotDeg = baseline.windFromDeg !== undefined && latest.windFromDeg !== undefined
    ? bearingDelta(baseline.windFromDeg, latest.windFromDeg)
    : 0;

  return {
    shear: dropMph >= dropThreshold && pivotDeg >= pivotThreshold,
    dropMph,
    pivotDeg,
    spanSec: latest.atSec - window[0].atSec,
    baselineMph: baseline.windMph ?? 0,
  };
}

/** Keeps the rolling buffer bounded in both age and count. */
export function trimSamples(samples: SensorReading[], keepSec = 120, keepCount = 400): SensorReading[] {
  if (!samples.length) return samples;
  // Payloads can arrive out of order, so "newest" is the largest timestamp, not the last element.
  const newest = samples.reduce((max, s) => Math.max(max, s.atSec), -Infinity);
  return samples.filter((s) => newest - s.atSec <= keepSec).sort((a, b) => a.atSec - b.atSec).slice(-keepCount);
}

/** Circular mean of compass bearings in degrees, 0–359. Null for an empty list. */
export function circularMeanDeg(bearings: number[]): number | null {
  const finite = bearings.filter((b) => Number.isFinite(b));
  if (!finite.length) return null;
  const rad = Math.PI / 180;
  const x = finite.reduce((sum, d) => sum + Math.cos(d * rad), 0);
  const y = finite.reduce((sum, d) => sum + Math.sin(d * rad), 0);
  return Math.round((Math.atan2(y, x) / rad + 360) % 360) % 360;
}

/**
 * Elevation angle of the line of sight for a phone held upright with its camera toward the target.
 * In ZXY Euler terms the camera axis (0,0,-1) has earth-frame vertical component
 * -cos(beta)*cos(gamma). Upright reads 0, tilted up reads positive. Returns null within ~18
 * degrees of straight up or down: the phone is flat, not aimed, so don't guess.
 */
export function inclineFromTilt(betaDeg: number, gammaDeg: number): number | null {
  if (!Number.isFinite(betaDeg) || !Number.isFinite(gammaDeg)) return null;
  const rad = Math.PI / 180;
  const vertical = -Math.cos(betaDeg * rad) * Math.cos(gammaDeg * rad);
  if (Math.abs(vertical) > 0.95) return null;
  return Math.max(-60, Math.min(60, Math.round(Math.asin(vertical) / rad)));
}

/** Compass heading from a DeviceOrientationEvent: iOS webkitCompassHeading, else absolute alpha. */
export function headingFromOrientation(event: { alpha?: number | null; absolute?: boolean; webkitCompassHeading?: number }): number | null {
  if (typeof event.webkitCompassHeading === 'number' && Number.isFinite(event.webkitCompassHeading)) return event.webkitCompassHeading;
  if (event.absolute && typeof event.alpha === 'number' && Number.isFinite(event.alpha)) return (360 - event.alpha) % 360;
  return null;
}

/**
 * How much digital zoom is still needed to reach `target` magnification when the camera is
 * already at `hardwareZoom` of its own range starting at `hardwareMin`. Never below 1.
 */
export function digitalZoomNeeded(target: number, hardwareZoom: number | null, hardwareMin = 1): number {
  const optical = hardwareZoom !== null && hardwareZoom > 0 && hardwareMin > 0 ? hardwareZoom / hardwareMin : 1;
  return Math.max(1, target / optical);
}
