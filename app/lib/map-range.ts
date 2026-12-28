/**
 * Map range: a rough fallback when there is no laser. Distance and bearing come from two points
 * tapped on a map; incline comes from a 90 m elevation model. Every figure is an estimate and is
 * reported with the error it is likely to carry.
 */
export type LatLon = { lat: number; lon: number };

const RAD = Math.PI / 180;
const EARTH_M = 6371008.8;
export const M_PER_YD = 0.9144;
export const TILE_PX = 256;
/** Deepest level the USGS tile cache serves; closer views stretch these tiles. */
export const MAX_TILE_Z = 16;

export const MAP_LAYERS = {
  photo: { label: 'Photo', service: 'USGSImageryOnly' },
  topo: { label: 'Topo', service: 'USGSTopo' },
} as const;
export type MapLayer = keyof typeof MAP_LAYERS;

export const tileUrl = (layer: MapLayer, z: number, x: number, y: number) =>
  `https://basemap.nationalmap.gov/arcgis/rest/services/${MAP_LAYERS[layer].service}/MapServer/tile/${z}/${y}/${x}`;

/** Web Mercator pixel coordinates at a (possibly fractional) zoom. */
export function project({ lat, lon }: LatLon, zoom: number) {
  const size = TILE_PX * 2 ** zoom;
  const sin = Math.sin(Math.max(-85.0511, Math.min(85.0511, lat)) * RAD);
  return { x: (lon + 180) / 360 * size, y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * size };
}

export function unproject(x: number, y: number, zoom: number): LatLon {
  const size = TILE_PX * 2 ** zoom;
  return { lat: Math.atan(Math.sinh(Math.PI * (1 - 2 * y / size))) / RAD, lon: x / size * 360 - 180 };
}

export const metersPerPixel = (lat: number, zoom: number) => Math.cos(lat * RAD) * 2 * Math.PI * 6378137 / (TILE_PX * 2 ** zoom);

export function distanceM(a: LatLon, b: LatLon) {
  const h = Math.sin((b.lat - a.lat) * RAD / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin((b.lon - a.lon) * RAD / 2) ** 2;
  return 2 * EARTH_M * Math.asin(Math.sqrt(h));
}

/** True bearing from a to b, whole degrees 0–359. */
export function bearingDeg(a: LatLon, b: LatLon) {
  const dLon = (b.lon - a.lon) * RAD;
  const y = Math.sin(dLon) * Math.cos(b.lat * RAD);
  const x = Math.cos(a.lat * RAD) * Math.sin(b.lat * RAD) - Math.sin(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.cos(dLon);
  return Math.round((Math.atan2(y, x) / RAD + 360) % 360) % 360;
}

/** How far a fingertip typically lands from where it was meant to, in screen pixels. */
const TAP_PX = 8;
/** Allowance for the photo itself being shifted against GPS. */
const MAP_M = 5;
/** Allowance for the error in the height difference between two points of the 90 m model. */
const HEIGHT_M = 5;

/** A hand-placed spot's error on the ground, metres. */
export const tapErrorM = (lat: number, zoom: number) => TAP_PX * metersPerPixel(lat, zoom);

export type Estimate = {
  /** Line-of-sight distance, which is what the solver's target distance means. */
  rangeYd: number;
  rangeErrYd: number;
  bearingDeg: number;
  bearingErrDeg: number;
  inclineDeg: number | null;
  inclineErrDeg: number | null;
};

export function estimate(me: LatLon, target: LatLon, meErrM: number, targetErrM: number, heights: { me: number; target: number } | null): Estimate {
  const ground = distanceM(me, target);
  const rise = heights ? heights.target - heights.me : 0;
  const slant = Math.hypot(ground, rise);
  const errM = Math.hypot(meErrM, targetErrM, MAP_M);
  const safeGround = Math.max(ground, 1);
  return {
    rangeYd: Math.round(slant / M_PER_YD),
    rangeErrYd: Math.max(1, Math.ceil(errM / M_PER_YD)),
    bearingDeg: bearingDeg(me, target),
    bearingErrDeg: Math.max(1, Math.ceil(Math.atan(errM / safeGround) / RAD)),
    inclineDeg: heights ? Math.round(Math.atan2(rise, safeGround) / RAD) : null,
    inclineErrDeg: heights ? Math.max(1, Math.ceil(Math.atan(HEIGHT_M / safeGround) / RAD)) : null,
  };
}

/** Tiles covering a circle around a point, for saving an area before losing signal. */
export function tilesAround(center: LatLon, radiusM: number, zooms: number[] = [13, 14, 15, 16]) {
  const tiles: { z: number; x: number; y: number }[] = [];
  for (const z of zooms) {
    const c = project(center, z);
    const r = radiusM / metersPerPixel(center.lat, z);
    for (let x = Math.floor((c.x - r) / TILE_PX); x <= Math.floor((c.x + r) / TILE_PX); x++)
      for (let y = Math.floor((c.y - r) / TILE_PX); y <= Math.floor((c.y + r) / TILE_PX); y++) tiles.push({ z, x, y });
  }
  return tiles;
}
