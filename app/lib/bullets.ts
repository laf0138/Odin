/**
 * Bullet library. The shipped catalogue lives at /bullets.json so it can be replaced or
 * extended without a rebuild, and so the service worker caches it alongside the app shell.
 * User-added bullets are merged in from local storage and always win on a name collision.
 */

export type Bullet = {
  manufacturer: string;
  model: string;
  weightGr: number;
  diameterIn: number;
  lengthIn: number;
  bcG7: number;
  bcG1?: number;
  source: string;
  custom?: boolean;
};

export type BulletLibrary = { schemaVersion: number; updated: string; note: string; bullets: Bullet[] };

export const bulletLabel = (bullet: Bullet) => `${bullet.weightGr} gr ${bullet.model}`;
export const bulletKey = (bullet: Bullet) => `${bullet.manufacturer}|${bullet.model}|${bullet.weightGr}|${bullet.diameterIn}`;
export const bulletDisplayName = (bullet: Bullet) => `${bullet.manufacturer} ${bullet.weightGr} gr ${bullet.model}`;

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/**
 * The catalogue is data the app does not control: a hand-edited file or an imported one.
 * Anything malformed is dropped rather than allowed to reach the solver, where a missing BC
 * would silently become a clamped default.
 */
export function parseBullets(raw: unknown): Bullet[] {
  const list = Array.isArray(raw) ? raw : Array.isArray((raw as BulletLibrary | null)?.bullets) ? (raw as BulletLibrary).bullets : [];
  const seen = new Set<string>();
  const out: Bullet[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    if (typeof item.manufacturer !== 'string' || !item.manufacturer.trim()) continue;
    if (typeof item.model !== 'string' || !item.model.trim()) continue;
    if (!isFiniteNumber(item.weightGr) || item.weightGr < 10 || item.weightGr > 1000) continue;
    if (!isFiniteNumber(item.diameterIn) || item.diameterIn < 0.1 || item.diameterIn > 1) continue;
    if (!isFiniteNumber(item.bcG7) || item.bcG7 < 0.05 || item.bcG7 > 1.5) continue;
    const bullet: Bullet = {
      manufacturer: item.manufacturer.trim(),
      model: item.model.trim(),
      weightGr: item.weightGr,
      diameterIn: item.diameterIn,
      // Length only feeds gyroscopic stability. Fall back to a plausible 4.8 calibres rather
      // than rejecting an otherwise good entry over a field most makers do not publish.
      lengthIn: isFiniteNumber(item.lengthIn) && item.lengthIn > 0 ? item.lengthIn : item.diameterIn * 4.8,
      bcG7: item.bcG7,
      bcG1: isFiniteNumber(item.bcG1) ? item.bcG1 : undefined,
      source: typeof item.source === 'string' && item.source.trim() ? item.source.trim() : 'unspecified',
      custom: item.custom === true,
    };
    const key = bulletKey(bullet);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(bullet);
  }
  return out;
}

/** Custom entries override catalogue entries with the same identity. */
export function mergeBullets(catalogue: Bullet[], custom: Bullet[]): Bullet[] {
  const overridden = new Set(custom.map(bulletKey));
  return [...catalogue.filter((bullet) => !overridden.has(bulletKey(bullet))), ...custom]
    .sort((a, b) => a.manufacturer.localeCompare(b.manufacturer) || a.diameterIn - b.diameterIn || a.weightGr - b.weightGr);
}

export function manufacturersOf(bullets: Bullet[]): string[] {
  return [...new Set(bullets.map((bullet) => bullet.manufacturer))].sort((a, b) => a.localeCompare(b));
}

/** Bullets are grouped by bore, so a .264 rifle is not offered .308 projectiles. */
export function matchesCaliber(bullet: Bullet, diameterIn: number) {
  return Math.abs(bullet.diameterIn - diameterIn) < 0.003;
}
