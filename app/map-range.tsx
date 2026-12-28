'use client';

import { useEffect, useRef, useState } from 'react';
import { MAX_RANGE_YD } from './lib/ballistics';
import { Estimate, LatLon, MAP_LAYERS, MAX_TILE_Z, MapLayer, TILE_PX, estimate, project, tapErrorM, tileUrl, tilesAround, unproject } from './lib/map-range';

export type MapRangePatch = { rangeYd: number; azimuthDeg: number; inclineDeg?: number };

const MIN_Z = 12;
const MAX_Z = 18;
type Spot = LatLon & { errM: number };
type View = LatLon & { zoom: number };

export function MapRange({ onClose, onApply }: { onClose: () => void; onApply: (patch: MapRangePatch, summary: string, aimCamera: boolean) => void }) {
  const [me, setMe] = useState<Spot | null>(null);
  const [target, setTarget] = useState<Spot | null>(null);
  const [view, setView] = useState<View | null>(null);
  const [layer, setLayer] = useState<MapLayer>('photo');
  const [movingMe, setMovingMe] = useState(false);
  const [gpsNote, setGpsNote] = useState('Finding your position…');
  const [heights, setHeights] = useState<{ key: string; value: { me: number; target: number } | null } | null>(null);
  const [saveNote, setSaveNote] = useState('');
  const [tileTrouble, setTileTrouble] = useState(false);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const box = useRef<HTMLDivElement | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef({ moved: 0, multi: false });

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setSize({ w: element.clientWidth, h: element.clientHeight }));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let active = true;
    const fail = (message: string) => { if (active) setGpsNote(message); };
    if (!navigator.geolocation) { queueMicrotask(() => fail('This device has no location service.')); return; }
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        if (!active) return;
        const here = { lat: coords.latitude, lon: coords.longitude };
        setMe({ ...here, errM: coords.accuracy });
        setView({ ...here, zoom: 15 });
        setGpsNote('');
      },
      (error) => fail(error.code === 1 ? 'Location is blocked. Allow it in Settings, then open the map again.' : 'No GPS fix. Get a clear view of the sky, then open the map again.'),
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 15000 },
    );
    return () => { active = false; };
  }, []);

  // Heights need a signal. Without one the distance and bearing still work.
  const key = me && target ? `${me.lat.toFixed(5)},${me.lon.toFixed(5)},${target.lat.toFixed(5)},${target.lon.toFixed(5)}` : '';
  useEffect(() => {
    if (!key) return;
    const [aLat, aLon, bLat, bLon] = key.split(',');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    let active = true;
    fetch(`https://api.open-meteo.com/v1/elevation?latitude=${aLat},${bLat}&longitude=${aLon},${bLon}`, { signal: controller.signal })
      .then((response) => (response.ok ? (response.json() as Promise<{ elevation?: unknown }>) : Promise.reject(new Error(String(response.status)))))
      .then((data) => {
        const [a, b] = Array.isArray(data.elevation) ? data.elevation : [];
        if (typeof a !== 'number' || typeof b !== 'number') throw new Error('bad elevation reply');
        if (active) setHeights({ key, value: { me: a, target: b } });
      })
      .catch(() => { if (active) setHeights({ key, value: null }); });
    return () => { active = false; clearTimeout(timer); controller.abort(); };
  }, [key]);

  const waiting = Boolean(key) && heights?.key !== key;
  const result: Estimate | null = me && target ? estimate(me, target, me.errM, target.errM, heights?.key === key ? heights.value : null) : null;
  const usable = result !== null && result.rangeYd >= 100 && result.rangeYd <= MAX_RANGE_YD;

  const apply = (aimCamera: boolean) => {
    if (!result) return;
    onApply(
      { rangeYd: result.rangeYd, azimuthDeg: result.bearingDeg, ...(result.inclineDeg !== null ? { inclineDeg: Math.max(-60, Math.min(60, result.inclineDeg)) } : {}) },
      `Map estimate: ${result.rangeYd} yd ± ${result.rangeErrYd} yd${result.inclineDeg === null && !aimCamera ? ' (uphill/downhill not updated)' : ''}`,
      aimCamera,
    );
  };

  const zoomBy = (delta: number) => setView((v) => v && { ...v, zoom: Math.max(MIN_Z, Math.min(MAX_Z, v.zoom + delta)) });
  const panBy = (dx: number, dy: number) => setView((v) => {
    if (!v) return v;
    const c = project(v, v.zoom);
    return { ...unproject(c.x - dx, c.y - dy, v.zoom), zoom: v.zoom };
  });
  const place = (clientX: number, clientY: number) => {
    const rect = box.current?.getBoundingClientRect();
    if (!rect || !view) return;
    const c = project(view, view.zoom);
    const spot = unproject(c.x + clientX - rect.left - rect.width / 2, c.y + clientY - rect.top - rect.height / 2, view.zoom);
    const placed = { ...spot, errM: tapErrorM(spot.lat, view.zoom) };
    if (movingMe) { setMe(placed); setMovingMe(false); } else setTarget(placed);
  };

  const down = (event: React.PointerEvent) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    if (!pointers.current.size) gesture.current = { moved: 0, multi: false };
    else gesture.current.multi = true;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
  };
  const move = (event: React.PointerEvent) => {
    const before = pointers.current.get(event.pointerId);
    if (!before) return;
    const now = { x: event.clientX, y: event.clientY };
    const other = [...pointers.current].find(([id]) => id !== event.pointerId)?.[1];
    pointers.current.set(event.pointerId, now);
    if (other) {
      const was = Math.hypot(before.x - other.x, before.y - other.y);
      const is = Math.hypot(now.x - other.x, now.y - other.y);
      if (was > 0 && is > 0) zoomBy(Math.log2(is / was));
      return;
    }
    gesture.current.moved += Math.hypot(now.x - before.x, now.y - before.y);
    panBy(now.x - before.x, now.y - before.y);
  };
  const up = (event: React.PointerEvent) => {
    if (!pointers.current.delete(event.pointerId)) return;
    if (event.type === 'pointerup' && !pointers.current.size && !gesture.current.multi && gesture.current.moved < 8) place(event.clientX, event.clientY);
  };

  /** Pulls the tiles through the service worker, which keeps them for use without signal. */
  const saveArea = async () => {
    if (!me) return;
    if (!navigator.serviceWorker?.controller) { setSaveNote('Offline saving isn’t ready. Close ODIN, open it again, then retry.'); return; }
    const urls = tilesAround(me, MAX_RANGE_YD * 0.9144).map((t) => tileUrl(layer, t.z, t.x, t.y));
    let done = 0; let saved = 0;
    for (let i = 0; i < urls.length; i += 6) {
      await Promise.all(urls.slice(i, i + 6).map(async (url) => {
        try { await fetch(url); if (await caches.match(url)) saved++; } catch { /* counted as not saved */ }
        done++;
      }));
      setSaveNote(`Saving map… ${done} of ${urls.length}`);
    }
    setSaveNote(saved === urls.length
      ? `${MAP_LAYERS[layer].label} map saved for 1.1 miles around you.`
      : `Only ${saved} of ${urls.length} map pieces saved. Try again with a better signal.`);
  };

  const tiles: React.ReactNode[] = [];
  let marks: React.ReactNode = null;
  if (view && size.w) {
    const z = Math.max(MIN_Z, Math.min(MAX_TILE_Z, Math.round(view.zoom)));
    const scale = 2 ** (view.zoom - z);
    const c = project(view, z);
    const px = TILE_PX * scale;
    for (let x = Math.floor((c.x - size.w / 2 / scale) / TILE_PX); x <= Math.floor((c.x + size.w / 2 / scale) / TILE_PX); x++)
      for (let y = Math.floor((c.y - size.h / 2 / scale) / TILE_PX); y <= Math.floor((c.y + size.h / 2 / scale) / TILE_PX); y++) {
        const src = tileUrl(layer, z, x, y);
        // eslint-disable-next-line @next/next/no-img-element
        tiles.push(<img key={src} src={src} alt="" draggable={false} style={{ left: size.w / 2 + (x * TILE_PX - c.x) * scale, top: size.h / 2 + (y * TILE_PX - c.y) * scale, width: px + 0.5, height: px + 0.5 }}
          onError={(e) => { e.currentTarget.style.visibility = 'hidden'; setTileTrouble(true); }} onLoad={(e) => { e.currentTarget.style.visibility = ''; }}/>);
      }
    const at = (spot: LatLon) => {
      const p = project(spot, view.zoom); const o = project(view, view.zoom);
      return { x: size.w / 2 + p.x - o.x, y: size.h / 2 + p.y - o.y };
    };
    const a = me && at(me); const b = target && at(target);
    marks = <svg className="mr-marks" width={size.w} height={size.h} aria-hidden="true">
      {a && b && <line x1={a.x} y1={a.y} x2={b.x} y2={b.y}/>}
      {a && <g><circle className="mr-me" cx={a.x} cy={a.y} r="7"/><text x={a.x + 11} y={a.y + 4}>YOU</text></g>}
      {b && <g><circle cx={b.x} cy={b.y} r="10"/><path d={`M${b.x - 16} ${b.y}H${b.x - 4}M${b.x + 4} ${b.y}H${b.x + 16}M${b.x} ${b.y - 16}V${b.y - 4}M${b.x} ${b.y + 4}V${b.y + 16}`}/></g>}
    </svg>;
  }

  return <div className="mr-overlay" role="dialog" aria-label="Map range">
    <header className="mr-bar"><b>Map range (estimate)</b><button className="secondary" onClick={onClose}>✕ Close</button></header>
    <div className="mr-bar">
      <div className="mr-group">{(Object.keys(MAP_LAYERS) as MapLayer[]).map((id) => <button key={id} className={layer === id ? 'primary' : 'secondary'} onClick={() => { setLayer(id); setTileTrouble(false); setSaveNote(''); }}>{MAP_LAYERS[id].label}</button>)}</div>
      <div className="mr-group">
        <button className={movingMe ? 'primary' : 'secondary'} disabled={!me} onClick={() => setMovingMe((m) => !m)}>Fix my spot</button>
        <button className="secondary" aria-label="Zoom out" onClick={() => zoomBy(-1)}>−</button>
        <button className="secondary" aria-label="Zoom in" onClick={() => zoomBy(1)}>+</button>
      </div>
    </div>
    <div className="mr-map" ref={box} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onWheel={(e) => zoomBy(-e.deltaY / 300)}>
      {tiles}{marks}
      {gpsNote && <p className="mr-banner">{gpsNote}</p>}
      {!gpsNote && tileTrouble && <p className="mr-banner">Some of the map is missing. There may be no signal and nothing saved here (US maps only).</p>}
      <small className="mr-credit">Map: USGS The National Map · Elevation: Copernicus DEM via Open-Meteo</small>
    </div>
    <div className="mr-result" aria-live="polite">
      {result ? <>
        <p><b>{result.rangeYd} yd</b> give or take {result.rangeErrYd} yd</p>
        <p>Direction {result.bearingDeg}° (±{result.bearingErrDeg}°) · {result.inclineDeg !== null
          ? `Uphill/downhill ${result.inclineDeg > 0 ? '+' : ''}${result.inclineDeg}° (±${result.inclineErrDeg}°)`
          : waiting ? 'Checking uphill/downhill…' : 'Uphill/downhill not available (needs signal). Yours is left unchanged.'}</p>
        {!usable && <p>ODIN only solves from 100 to {MAX_RANGE_YD} yd.</p>}
      </> : <p>{movingMe ? 'Tap the map where you are standing.' : 'Drag to move, pinch or use + and − to zoom, then tap your target.'}</p>}
      <p className="mr-hint">A rough guess, not a laser reading. Zoom in before tapping to tighten it. The map angle is to the ground, not the top of a building; aim the camera for that.</p>
      <div className="mr-group">
        <button className="primary" disabled={!usable} onClick={() => apply(true)}>Use, then aim camera for angle</button>
        <button className="secondary" disabled={!usable || waiting} onClick={() => apply(false)}>Use map numbers only</button>
        <button className="secondary" disabled={!me || saveNote.startsWith('Saving')} onClick={() => void saveArea()}>Save this area for no signal</button>
      </div>
      {saveNote && <p>{saveNote}</p>}
    </div>
  </div>;
}
