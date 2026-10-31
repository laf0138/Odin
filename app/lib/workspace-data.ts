import type { BallisticInputs } from './ballistics';
import type { Bullet } from './bullets';

export const WORKSPACE_KEY = 'odin:workspace';
export const RECOVERY_KEY = 'odin:restore-recovery';
export const MAX_BACKUP_BYTES = 10 * 1024 * 1024;
export const PROFILE_FIELDS = ['profileName', 'bulletName', 'muzzleVelocityFps', 'ballisticCoefficient', 'bulletWeightGr', 'bulletDiameterIn', 'bulletLengthIn', 'twistRateIn', 'sightHeightIn', 'opticTravelMil', 'zeroRangeYd', 'muzzleVelocityRefTempF', 'powderSensitivityFpsPerF', 'muzzleVelocitySdFps', 'zeroAtmosphereTracksCurrent', 'zeroTemperatureF', 'zeroPressureInHg', 'zeroHumidityPct'] as const;
export type Theme = 'default' | 'night' | 'day';
export type ProfilePatch = Pick<BallisticInputs, typeof PROFILE_FIELDS[number]>;
export type Profile = { id: string; builtIn: boolean; patch: ProfilePatch };
export type Session = { id: string; createdAt: string; inputs: BallisticInputs; opticId?: string; elevation: number; windage: number; appVersion?: string };
export type WorkspaceData = { currentInputs: BallisticInputs; currentOpticId: string; profiles: Profile[]; customBullets: Bullet[]; sessions: Session[]; theme: Theme };
export type WorkspaceBackup = WorkspaceData & { product: 'ODIN Ballistics Lab'; schemaVersion: 3; exportedAt: string; appVersion?: string };

const record = (value: unknown, name: string): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${name} must be an object.`);
  return value as Record<string, unknown>;
};
const string = (value: unknown, name: string) => {
  if (typeof value !== 'string' || value.length > 10000) throw new Error(`${name} must be text.`);
  return value;
};
const number = (value: unknown, name: string) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${name} must be a finite number.`);
  return value;
};
const bounded = (value: unknown, min: number, max: number, name: string) => {
  const parsed = number(value, name);
  if (parsed < min || parsed > max) throw new Error(`${name} is outside the supported library range.`);
  return parsed;
};
const date = (value: unknown, name: string) => {
  const text = string(value, name);
  if (!text || !Number.isFinite(Date.parse(text))) throw new Error(`${name} is not a valid date.`);
  return text;
};
const list = <T>(value: unknown, name: string, parse: (entry: unknown, index: number) => T): T[] => {
  if (!Array.isArray(value) || value.length > 10000) throw new Error(`${name} must be a list of at most 10,000 items.`);
  return value.map(parse);
};
const unique = <T extends { id: string }>(items: T[], name: string) => {
  if (items.some((item) => !item.id) || new Set(items.map((item) => item.id)).size !== items.length) throw new Error(`${name} contain empty or duplicate IDs.`);
  return items;
};

/** Validate imported data without silently changing values or dropping damaged entries. */
export function parseWorkspaceBackup(raw: unknown, defaults: BallisticInputs, opticIds: string[], fallbackTheme: Theme = 'default'): { data: WorkspaceBackup; notices: string[] } {
  const source = record(raw, 'Backup');
  if (source.product !== 'ODIN Ballistics Lab') throw new Error('Choose an Odin backup file, not a CSV or bullet-library export.');
  if (source.schemaVersion !== 2 && source.schemaVersion !== 3) throw new Error('This backup version is not supported. Use an Odin version that supports it.');
  const notices: string[] = [];
  const readInputs = (value: unknown, name: string) => {
    const input = record(value, name);
    const result = { ...defaults };
    for (const key of Object.keys(defaults) as (keyof BallisticInputs)[]) {
      if (input[key] === undefined) { notices.push(`${name}: missing ${key}; using the app default.`); continue; }
      const expected = typeof defaults[key];
      if (typeof input[key] !== expected || (expected === 'number' && !Number.isFinite(input[key]))) throw new Error(`${name}: ${key} has an invalid value.`);
      if (expected === 'string') string(input[key], `${name}: ${key}`);
      Object.assign(result, { [key]: input[key] });
    }
    if (input.windFromDeg !== undefined) result.windFromDeg = number(input.windFromDeg, `${name}: windFromDeg`);
    return result;
  };
  const optic = (value: unknown, name: string) => {
    const id = string(value, name);
    if (!opticIds.includes(id)) throw new Error(`${name} refers to an unsupported scope preset.`);
    return id;
  };
  const profiles = unique(list(source.profiles, 'Profiles', (entry, i) => {
    const profile = record(entry, `Profile ${i + 1}`);
    const patch = record(profile.patch, `Profile ${i + 1} settings`);
    for (const key of PROFILE_FIELDS) if (patch[key] === undefined) notices.push(`Profile ${i + 1}: missing ${key}; using the app default.`);
    // Only profile fields belong here; unrelated working inputs are never restored from a profile.
    const settings = readInputs({ ...defaults, ...patch }, `Profile ${i + 1}`);
    const clean = {} as ProfilePatch;
    for (const key of PROFILE_FIELDS) Object.assign(clean, { [key]: settings[key] });
    if (!clean.profileName.trim()) throw new Error(`Profile ${i + 1} has no name.`);
    return { id: string(profile.id, 'Profile ID'), builtIn: false, patch: clean };
  }), 'Profiles');
  const sessions = unique(list(source.sessions, 'Sessions', (entry, i): Session => {
    const session = record(entry, `Session ${i + 1}`);
    return {
      id: string(session.id, 'Session ID'), createdAt: date(session.createdAt, 'Session date'),
      inputs: readInputs(session.inputs, `Session ${i + 1}`),
      ...(session.opticId !== undefined ? { opticId: optic(session.opticId, 'Session scope') } : {}),
      elevation: number(session.elevation, 'Saved elevation'), windage: number(session.windage, 'Saved windage'),
      ...(session.appVersion !== undefined ? { appVersion: string(session.appVersion, 'Session app version') } : {}),
    };
  }), 'Sessions');
  const customBullets = list(source.customBullets, 'Custom library', (entry, i): Bullet => {
    const item = record(entry, `Custom entry ${i + 1}`);
    const manufacturer = string(item.manufacturer, 'Manufacturer'), model = string(item.model, 'Model');
    if (!manufacturer.trim() || !model.trim()) throw new Error('Custom library entries need a manufacturer and model.');
    return {
      manufacturer, model, weightGr: bounded(item.weightGr, 10, 1000, 'Weight'), diameterIn: bounded(item.diameterIn, 0.1, 1, 'Diameter'),
      lengthIn: bounded(item.lengthIn, Number.MIN_VALUE, Number.MAX_VALUE, 'Length'), bcG7: bounded(item.bcG7, 0.05, 1.5, 'G7 coefficient'),
      ...(item.bcG1 !== undefined ? { bcG1: number(item.bcG1, 'G1 coefficient') } : {}),
      source: string(item.source, 'Library source'), custom: true,
    };
  });
  let theme = fallbackTheme;
  if (source.theme === undefined) notices.push('Display theme was not included; the current theme will be kept.');
  else if (source.theme === 'default' || source.theme === 'night' || source.theme === 'day') theme = source.theme;
  else throw new Error('Backup display theme is not supported.');
  return { data: {
    product: 'ODIN Ballistics Lab', schemaVersion: 3, exportedAt: date(source.exportedAt, 'Backup date'),
    ...(source.appVersion !== undefined ? { appVersion: string(source.appVersion, 'App version') } : {}),
    currentInputs: readInputs(source.currentInputs, 'Current settings'), currentOpticId: optic(source.currentOpticId, 'Current scope'),
    profiles, customBullets, sessions, theme,
  }, notices };
}

export function createWorkspaceBackup(data: WorkspaceData, appVersion?: string): WorkspaceBackup {
  return { ...data, product: 'ODIN Ballistics Lab', schemaVersion: 3, exportedAt: new Date().toISOString(), ...(appVersion ? { appVersion } : {}) };
}

/** One localStorage replacement is atomic; a failed write leaves the previous workspace intact. */
export function writeWorkspace(storage: Pick<Storage, 'setItem'>, data: WorkspaceBackup) {
  storage.setItem(WORKSPACE_KEY, JSON.stringify(data));
}

export function replaceWorkspace(storage: Pick<Storage, 'setItem'>, next: WorkspaceBackup, previous: WorkspaceBackup) {
  // Do not replace anything if the recovery copy cannot be saved first.
  storage.setItem(RECOVERY_KEY, JSON.stringify(previous));
  writeWorkspace(storage, next);
}

export function changedSettings(current: BallisticInputs, saved: BallisticInputs): (keyof BallisticInputs)[] {
  const keys = new Set([...Object.keys(current), ...Object.keys(saved)]) as Set<keyof BallisticInputs>;
  return [...keys].filter((key) => current[key] !== saved[key]);
}

const LABELS: Partial<Record<keyof BallisticInputs, string>> = {
  profileName: 'Profile name', bulletName: 'Library entry', rangeYd: 'Target distance (yd)', currentDialRangeYd: 'Recorded scope setting (yd)',
  zeroRangeYd: 'Confirmed zero distance (yd)', sightHeightIn: 'Sight height (in)', temperatureF: 'Air temperature (°F)',
  stationPressureInHg: 'Pressure (inHg)', pressureIsStation: 'Station pressure selected', humidityPct: 'Humidity (%)', altitudeFt: 'Altitude (ft)',
  inclineDeg: 'Target angle (°)', windSpeedMph: 'Wind speed (mph)', windClock: 'Wind from (clock)', windFromDeg: 'Recorded wind bearing (°)',
  latitudeDeg: 'Latitude (°)', azimuthDeg: 'Direction (°)', powderTempF: 'Powder temperature (°F)',
};
export const settingLabel = (key: keyof BallisticInputs) => LABELS[key] ?? key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (letter) => letter.toUpperCase());
export const settingValue = (value: unknown) => value === undefined ? 'Not recorded' : typeof value === 'boolean' ? value ? 'Yes' : 'No' : String(value);
