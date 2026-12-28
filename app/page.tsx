'use client';

import { useCallback, useEffect, useId, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { BallisticInputs, BallisticSolution, MAX_RANGE_YD, calculateBallistics, defaultInputs, trueMuzzleVelocity } from './lib/ballistics';
import { elevationFromDial, rangeCardCsv } from './lib/range-card';
import { Bullet, bulletDisplayName, bulletKey, bulletLabel, manufacturersOf, matchesCaliber, mergeBullets, parseBullets } from './lib/bullets';
import { BackupManager, SessionReview } from './session-data';
import { MapRange } from './map-range';
import { createWorkspaceBackup, parseWorkspaceBackup, PROFILE_FIELDS, RECOVERY_KEY, replaceWorkspace, WORKSPACE_KEY, writeWorkspace } from './lib/workspace-data';
import type { Profile, ProfilePatch, Session, Theme, WorkspaceBackup, WorkspaceData } from './lib/workspace-data';
import { RANGE_TARGETS, drawnScale, edgeErrPx, focalPxFromNormalized, focalPxFromReference, normalizeFocal, rangeUncertainty, stadiametricFix } from './lib/rangefinder';
import { SensorReading, circularMeanDeg, clockFromBearing, detectWindShear, digitalZoomNeeded, headingFromOrientation, inclineFromTilt, parseSensorPayload, trimSamples } from './lib/sensors';

type View = 'solver' | 'setup' | 'card' | 'profiles' | 'sessions' | 'backup';
const BUILD_VERSION = process.env.NEXT_PUBLIC_BUILD_STAMP ?? 'dev';
type ReticleMode = 'hold' | 'dial';
type TargetStyle = 'steel' | 'paper' | 'game' | 'comp';
type ReticleFamily = 'mil-tree' | 'mil-crosshair' | 'bdc' | 'duplex' | 'red-dot';
type OpticPreset = { id: string; name: string; detail: string; focalPlane: 'FFP' | 'SFP'; unit: 'MIL' | 'MOA'; clickValue: number; minMag: number; maxMag: number; reticle: ReticleFamily; turnMil?: number; travelMil?: number; fieldMilAtMax?: number };

/**
 * A profile is the rifle and its load: everything that stays true when you walk to a different
 * firing point. Environment, wind, target range and turret state are deliberately excluded so
 * loading a profile mid-string never discards the conditions you just measured.
 */


const profilePatchFrom = (inputs: BallisticInputs, name: string): ProfilePatch => {
  const patch = {} as ProfilePatch;
  for (const key of PROFILE_FIELDS) Object.assign(patch, { [key]: inputs[key] });
  patch.profileName = name;
  return patch;
};
const profileDetail = (patch: ProfilePatch) => `${patch.bulletWeightGr} gr · G7 ${patch.ballisticCoefficient} · ${patch.muzzleVelocityFps.toLocaleString('en-US')} fps · 1:${Math.abs(patch.twistRateIn)}`;

const builtinPatch = (over: Partial<ProfilePatch>): ProfilePatch => {
  const base = {} as ProfilePatch;
  for (const key of PROFILE_FIELDS) Object.assign(base, { [key]: defaultInputs[key] });
  return { ...base, ...over };
};

const BUILTIN_PROFILES: Profile[] = [
  { id: 'builtin-atlas', builtIn: true, patch: builtinPatch({ profileName: 'Atlas / 6.5 CM', bulletName: 'Hornady 140 gr ELD Match', muzzleVelocityFps: 2720, ballisticCoefficient: .326, bulletWeightGr: 140, bulletDiameterIn: .264, bulletLengthIn: 1.35, twistRateIn: 8, sightHeightIn: 2.1 }) },
  { id: 'builtin-ridge', builtIn: true, patch: builtinPatch({ profileName: 'Ridge / .308', bulletName: 'Sierra 175 gr MatchKing', muzzleVelocityFps: 2600, ballisticCoefficient: .243, bulletWeightGr: 175, bulletDiameterIn: .308, bulletLengthIn: 1.24, twistRateIn: 10, sightHeightIn: 1.9 }) },
  { id: 'builtin-valkyrie', builtIn: true, patch: builtinPatch({ profileName: 'Valkyrie / .300 PRC', bulletName: 'Hornady 225 gr ELD Match', muzzleVelocityFps: 2850, ballisticCoefficient: .391, bulletWeightGr: 225, bulletDiameterIn: .308, bulletLengthIn: 1.60, twistRateIn: 9, sightHeightIn: 2.2 }) },
];

const OPTIC_PRESETS: OpticPreset[] = [
  // Arken SH-4J GenII 6-24x50, MIL/VPR: 0.1 mil clicks, 8 mil per turn, 32 mil total internal travel, 20.88-5.22 ft @ 100 yd (17.4 mil across at 24x). Reticle is drawn as a generic MIL tree, not the exact VPR pattern.
  { id: 'arken-sh4j-g2-mil', name: 'Arken SH-4J GenII', detail: 'MIL VPR FFP · 6–24×50 · 0.1 mil · 8 mil/turn', focalPlane: 'FFP', unit: 'MIL', clickValue: .1, minMag: 6, maxMag: 24, reticle: 'mil-tree', turnMil: 8, travelMil: 32, fieldMilAtMax: 17.4 },
  { id: 'precision-tree', name: 'Precision FFP', detail: 'MIL tree · 5–25×', focalPlane: 'FFP', unit: 'MIL', clickValue: .1, minMag: 5, maxMag: 25, reticle: 'mil-tree' },
  { id: 'precision-cross', name: 'Fine MIL FFP', detail: 'MIL crosshair · 3–18×', focalPlane: 'FFP', unit: 'MIL', clickValue: .1, minMag: 3, maxMag: 18, reticle: 'mil-crosshair' },
  { id: 'hunting-duplex', name: 'Hunting SFP', detail: 'Duplex · 3–9×', focalPlane: 'SFP', unit: 'MOA', clickValue: .25, minMag: 3, maxMag: 9, reticle: 'duplex' },
  { id: 'lpvo-bdc', name: 'LPVO BDC', detail: 'BDC ladder · 1–6×', focalPlane: 'SFP', unit: 'MOA', clickValue: .5, minMag: 1, maxMag: 6, reticle: 'bdc' },
  { id: 'red-dot', name: 'Red Dot', detail: '2 MOA dot · fixed 1×', focalPlane: 'SFP', unit: 'MOA', clickValue: .5, minMag: 1, maxMag: 1, reticle: 'red-dot' },
];

// --- Target SVG silhouettes ---
const ELK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">
  <ellipse cx="100" cy="100" rx="72" ry="52" fill="none" stroke="#111" stroke-width="3"/>
  <ellipse cx="100" cy="100" rx="50" ry="36" fill="none" stroke="#111" stroke-width="2.5"/>
  <ellipse cx="100" cy="100" rx="28" ry="20" fill="none" stroke="#111" stroke-width="2"/>
  <ellipse cx="100" cy="100" rx="10" ry="7" fill="#111"/>
  <line x1="100" y1="42" x2="100" y2="58" stroke="#111" stroke-width="2"/>
  <line x1="100" y1="142" x2="100" y2="158" stroke="#111" stroke-width="2"/>
  <line x1="22" y1="100" x2="38" y2="100" stroke="#111" stroke-width="2"/>
  <line x1="162" y1="100" x2="178" y2="100" stroke="#111" stroke-width="2"/>
</svg>`;

const PAPER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 200"><rect width="120" height="200" rx="3" fill="#d5c9a2" stroke="#3a3020" stroke-width="2"/><ellipse cx="60" cy="28" rx="17" ry="19" fill="#2a2218"/><path d="M 44 44 C 30 52 18 68 16 92 L 16 162 L 104 162 L 104 92 C 102 68 90 52 76 44 C 72 56 66 62 60 62 C 54 62 48 56 44 44 Z" fill="#2a2218"/><rect x="36" y="158" width="19" height="38" rx="4" fill="#2a2218"/><rect x="65" y="158" width="19" height="38" rx="4" fill="#2a2218"/><ellipse cx="60" cy="108" rx="34" ry="46" fill="none" stroke="#2a2218" stroke-width="1.5"/><ellipse cx="60" cy="108" rx="26" ry="35" fill="none" stroke="#2a2218" stroke-width="1.2"/><ellipse cx="60" cy="108" rx="18" ry="24" fill="none" stroke="#2a2218" stroke-width="1.2"/><ellipse cx="60" cy="108" rx="11" ry="15" fill="none" stroke="#1a120a" stroke-width="1.5"/><ellipse cx="60" cy="108" rx="5" ry="7" fill="none" stroke="#1a120a" stroke-width="1.8"/><text x="96" y="78" font-size="9" fill="#2a2218" font-family="Arial">6</text><text x="88" y="90" font-size="9" fill="#2a2218" font-family="Arial">7</text><text x="80" y="100" font-size="9" fill="#2a2218" font-family="Arial">8</text><text x="72" y="110" font-size="9" fill="#1a120a" font-family="Arial" font-weight="bold">9</text><text x="65" y="112" font-size="8" fill="#1a120a" font-family="Arial" font-weight="bold">10</text></svg>`;

const COMP_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 160"><rect x="90" y="52" width="108" height="9" rx="4" fill="#111"/><line x1="152" y1="61" x2="142" y2="86" stroke="#111" stroke-width="6" stroke-linecap="round"/><line x1="152" y1="61" x2="162" y2="86" stroke="#111" stroke-width="6" stroke-linecap="round"/><ellipse cx="62" cy="76" rx="36" ry="44" fill="#111" transform="rotate(-12 62 76)"/><ellipse cx="84" cy="36" rx="18" ry="17" fill="#111"/><ellipse cx="90" cy="62" rx="26" ry="10" fill="#111" transform="rotate(-8 90 62)"/><ellipse cx="36" cy="120" rx="30" ry="18" fill="#111" transform="rotate(18 36 120)"/><ellipse cx="72" cy="140" rx="36" ry="13" fill="#111"/></svg>`;

/** Night-mode brightness (0.15 to 1). Web pages cannot set the phone's backlight, so a black layer does it. */
const dimListeners = new Set<() => void>();
let dimLevel = 0.8;
function readDim() { try { const v = Number(localStorage.getItem('odin:dim')); if (Number.isFinite(v) && v >= 0.15 && v <= 1) dimLevel = v; } catch {} }
function writeDim(v: number) { dimLevel = v; try { localStorage.setItem('odin:dim', String(v)); } catch {} dimListeners.forEach((f) => f()); }
function useDim() {
  const level = useSyncExternalStore((cb) => { dimListeners.add(cb); return () => { dimListeners.delete(cb); }; }, () => dimLevel, () => 0.8);
  useEffect(() => { readDim(); dimListeners.forEach((f) => f()); }, []);
  return level;
}
function DimControl() {
  const level = useDim();
  return <label className="dim-control"><span title="Night brightness">☾</span><input type="range" min="15" max="100" step="5" value={Math.round(level * 100)} aria-label="Night brightness" onChange={(event) => writeDim(Number(event.target.value) / 100)}/></label>;
}
/** Black layer over the whole app at night, plus the SVG filter that turns every canvas red-only. */
function NightLayer({ night }: { night: boolean }) {
  const level = useDim();
  return <>
    <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden="true" focusable="false"><filter id="odin-night-red" colorInterpolationFilters="sRGB"><feColorMatrix type="matrix" values="0.3 0.59 0.11 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0"/><feComponentTransfer><feFuncR type="gamma" amplitude="1" exponent="1.5" offset="0"/></feComponentTransfer></filter></svg>
    {night && <div className="night-dim" style={{ opacity: 1 - level }} aria-hidden="true"/>}
  </>;
}

const _svgCache: Record<string, HTMLImageElement | null> = {};
const _svgQueue: Record<string, (() => void)[]> = {};
function loadSvg(key: string, svg: string, onLoad: () => void) {
  if (_svgCache[key]) { onLoad(); return; }
  if (!_svgQueue[key]) {
    _svgQueue[key] = [onLoad];
    const img = new Image();
    img.onload = () => { _svgCache[key] = img; (_svgQueue[key] ?? []).forEach(f => f()); delete _svgQueue[key]; };
    img.onerror = () => { (_svgQueue[key] ?? []).forEach(f => f()); delete _svgQueue[key]; };
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  } else { _svgQueue[key].push(onLoad); }
}

/** SVG compass rose: arrow tail at the FROM clock position, tip toward center. */
function WindRose({ windClock, windSpeedMph }: { windClock: number; windSpeedMph: number }) {
  const cx = 28, cy = 28, r = 20;
  const rad = ((windClock / 12) * 360 - 90) * Math.PI / 180;
  const fx = cx + r * Math.cos(rad), fy = cy + r * Math.sin(rad);
  const dx = cx - fx, dy = cy - fy, len = Math.hypot(dx, dy) || 1;
  const ux = dx / len, uy = dy / len;
  const ax = cx - ux * 5, ay = cy - uy * 5;
  const hasWind = windSpeedMph > 0;
  return (
    <svg width="56" height="56" viewBox="0 0 56 56" style={{flex:'none',display:'block'}}>
      <circle cx={cx} cy={cy} r={r} fill="rgba(8,19,15,.7)" stroke="var(--line)" strokeWidth="1.5"/>
      <text x={cx} y={9} textAnchor="middle" fontSize="8" fontWeight="700" fill="var(--muted)">N</text>
      <text x={cx} y={51} textAnchor="middle" fontSize="7" fill="#334d44">S</text>
      <text x={9} y={31} textAnchor="middle" fontSize="7" fill="#334d44">W</text>
      <text x={49} y={31} textAnchor="middle" fontSize="7" fill="#334d44">E</text>
      {hasWind ? <>
        <circle cx={fx} cy={fy} r="3" fill="#fff" opacity=".7"/>
        <line x1={fx} y1={fy} x2={ax} y2={ay} stroke="#fff" strokeWidth="2.5" strokeLinecap="round"/>
        <polygon points={`${ax},${ay} ${ax-uy*4-ux*5},${ay+ux*4-uy*5} ${ax+uy*4-ux*5},${ay-ux*4-uy*5}`} fill="#fff"/>
      </> : <circle cx={cx} cy={cy} r="3" fill="#fff" opacity=".35"/>}
    </svg>
  );
}

function OdinMark({ size = 34 }: { size?: number }) {
  // The badge is raster artwork with a transparent ground, so it sits on the page rather than
  // carrying its own panel of background colour. A plain img is deliberate: the asset is 128 px
  // and precached by the service worker, so the optimiser would add a network hop offline for
  // nothing, and next/image cannot run on a statically served field box anyway.
  // eslint-disable-next-line @next/next/no-img-element
  return <img className="odin-mark" src={`${process.env.NEXT_PUBLIC_BASE_PATH ?? ''}/odin-mark.png`} width={size} height={size} alt="" aria-hidden="true"/>;
}

const fmt = (value: number, digits = 0) => (Number.isFinite(value) ? value : 0).toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits });
const clampNum = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function safeWrite(key: string, value: string) {
  try { localStorage.setItem(key, value); return true; } catch { return false; }
}

/** Detached anchors are not clicked by Firefox, and revoking the URL in the same tick can abort the transfer. */
function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url; link.download = filename; link.rel = 'noopener';
  document.body.appendChild(link); link.click(); document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** crypto.randomUUID is unavailable outside secure contexts — i.e. on a plain-http range LAN. */
function newId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') { try { return crypto.randomUUID(); } catch {} }
  return `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}



/**
 * Redraws on element resize as well as on data change. Sizing the backing store once on mount
 * left the canvas stretched after any viewport change or device rotation.
 */
function useCanvasPainter(draw: (ctx: CanvasRenderingContext2D, width: number, height: number) => void) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drawRef = useRef(draw);
  const frame = useRef<number | null>(null);

  const paint = useCallback(() => {
    frame.current = null;
    const canvas = ref.current;
    if (!canvas) return;
    const box = canvas.getBoundingClientRect();
    if (box.width < 2 || box.height < 2) return;
    const ratio = window.devicePixelRatio || 1;
    const width = Math.round(box.width * ratio), height = Math.round(box.height * ratio);
    // Assigning width/height reallocates the backing store and resets the context, so only do
    // it when the element actually changed size rather than on every repaint.
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, box.width, box.height);
    drawRef.current(ctx, box.width, box.height);
  }, []);

  /**
   * Dragging the range slider fires a change per pixel. Painting synchronously in the effect
   * meant two full canvas redraws per event, and rebuilding the ResizeObserver each time fired
   * a third. Coalescing to one animation frame keeps the drag smooth.
   */
  const schedule = useCallback(() => {
    if (frame.current === null) frame.current = requestAnimationFrame(paint);
  }, [paint]);

  useEffect(() => { drawRef.current = draw; schedule(); });
  // The reticle colour is read from the theme at draw time, so a theme switch must repaint.
  useEffect(() => {
    const observer = new MutationObserver(schedule);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, [schedule]);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const observer = new ResizeObserver(schedule);
    observer.observe(canvas);
    return () => { observer.disconnect(); if (frame.current !== null) { cancelAnimationFrame(frame.current); frame.current = null; } };
  }, [schedule]);

  return ref;
}

/**
 * Keeps a text draft while the field is being edited so that clearing it to retype does not
 * momentarily commit Number('') === 0 to the solver.
 */
function NumberInput({ label, value, unit, step = 1, min, max, help, onChange }: { label: string; value: number; unit: string; step?: number; min?: number; max?: number; help?: string; onChange: (value: number) => void }) {
  const helpId = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const [lastSeen, setLastSeen] = useState(value);
  // Loading a profile or truing the velocity changes this field from outside. Without this the
  // draft kept showing what the user had typed and the control looked stuck.
  if (value !== lastSeen) {
    setLastSeen(value);
    if (draft !== null && Number(draft) !== value) setDraft(null);
  }
  const inRange = (n: number) => (min === undefined || n >= min) && (max === undefined || n <= max);
  const handle = (raw: string) => {
    setDraft(raw);
    const parsed = Number(raw);
    if (raw.trim() !== '' && Number.isFinite(parsed) && inRange(parsed)) onChange(parsed);
  };
  const commit = (raw: string) => {
    const parsed = Number(raw);
    setDraft(null);
    if (raw.trim() === '' || !Number.isFinite(parsed)) return;
    const next = clampNum(parsed, min ?? -Infinity, max ?? Infinity);
    if (next !== value) onChange(next);
  };
  return <label className="number-field"><span>{label}</span><span className="number-control"><input aria-label={`${label} in ${unit}`} aria-describedby={help ? helpId : undefined} type="number" inputMode="decimal" value={draft ?? String(value)} step={step} min={min} max={max} onChange={(event) => handle(event.target.value)} onBlur={(event) => commit(event.target.value)}/><small>{unit}</small></span>{help && <span className="field-help" id={helpId}>{help}</span>}</label>;
}

function TrajectoryCanvas({ solution, targetRange }: { solution: BallisticSolution; targetRange: number }) {
  const ref = useCanvasPainter((ctx, w, h) => {
    const pad = 18;
    const span = Math.max(targetRange, 1000);
    const points = solution.trajectory.filter((point) => point.rangeYd <= span);
    if (points.length < 2) return;
    const paths = points.map((point) => point.pathIn);
    const min = Math.min(...paths), max = Math.max(...paths, 1);
    ctx.strokeStyle = 'rgba(106, 141, 128, .18)'; ctx.lineWidth = 1;
    for (let x = pad; x <= w - pad; x += (w - pad * 2) / 5) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h - pad); ctx.stroke(); }
    for (let y = 12; y <= h - pad; y += (h - pad) / 4) { ctx.beginPath(); ctx.moveTo(pad, y); ctx.lineTo(w - pad, y); ctx.stroke(); }
    const gradient = ctx.createLinearGradient(0, 0, w, 0); gradient.addColorStop(0, '#9df5b7'); gradient.addColorStop(1, '#ffad66');
    ctx.strokeStyle = gradient; ctx.lineWidth = 2.5; ctx.shadowColor = 'rgba(157,245,183,.35)'; ctx.shadowBlur = 8; ctx.beginPath();
    points.forEach((point, index) => { const x = pad + point.rangeYd / span * (w - pad * 2); const y = 12 + (max - point.pathIn) / Math.max(1, max - min) * (h - pad - 16); if (index) ctx.lineTo(x, y); else ctx.moveTo(x, y); }); ctx.stroke();
    const target = solution.target; const tx = pad + target.rangeYd / span * (w - pad * 2); const ty = 12 + (max - target.pathIn) / Math.max(1, max - min) * (h - pad - 16);
    ctx.shadowBlur = 0; ctx.fillStyle = '#ffad66'; ctx.beginPath(); ctx.arc(tx, ty, 4.5, 0, Math.PI * 2); ctx.fill();
  });
  return <canvas className="trajectory-canvas" ref={ref} aria-label="Calculated trajectory plot"/>;
}

function ReticleCanvas({ solution, mode, targetStyle, magnification, targetSizeIn, dispersionMoa, optic = OPTIC_PRESETS[0], onDoubleTap }: { solution: BallisticSolution; mode: ReticleMode; targetStyle: TargetStyle; magnification: number; targetSizeIn: number; dispersionMoa: number; optic?: OpticPreset; onDoubleTap?: () => void }) {
  const coneSigmaMil = solution.velocityCone?.oneSigmaMil ?? 0;
  const [, forceRepaint] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    loadSvg('elk', ELK_SVG, forceRepaint);
    loadSvg('paper', PAPER_SVG, forceRepaint);
    loadSvg('comp', COMP_SVG, forceRepaint);
  }, []);
  const ref = useCanvasPainter((ctx, w, h) => {
    const cx = w / 2, cy = h / 2, radius = Math.min(w, h) * .49;
    ctx.fillStyle = '#030806'; ctx.fillRect(0, 0, w, h); ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, radius, 0, Math.PI * 2); ctx.clip();
    if (targetStyle === 'game') {
      const sky = ctx.createLinearGradient(0, 0, 0, h); sky.addColorStop(0, '#3a5c72'); sky.addColorStop(.38, '#7ea89b'); sky.addColorStop(.6, '#5a8050'); sky.addColorStop(1, '#1e2e1c'); ctx.fillStyle = sky; ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#2a3e28'; ctx.beginPath(); ctx.moveTo(0,h*.62); ctx.lineTo(w*.28,h*.55); ctx.lineTo(w*.52,h*.6); ctx.lineTo(w*.78,h*.52); ctx.lineTo(w,h*.6); ctx.lineTo(w,h*.66); ctx.lineTo(0,h*.66); ctx.fill();
      ctx.fillStyle = '#1e2e1c'; ctx.fillRect(0, h * .65, w, h * .35);
    } else {
      const bg = ctx.createLinearGradient(0, 0, 0, h); bg.addColorStop(0, '#3e4e46'); bg.addColorStop(.5, '#72806e'); bg.addColorStop(1, '#1c2c20'); ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#1c2820'; ctx.fillRect(0, h * .7, w, h * .3);
    }
    const visibleMilRadius = optic.reticle === 'red-dot' ? 35 : (optic.fieldMilAtMax ? optic.fieldMilAtMax / 2 : 10) * (optic.maxMag / (optic.focalPlane === 'SFP' ? optic.maxMag : clampNum(magnification, optic.minMag, optic.maxMag))); const milPx = radius / visibleMilRadius;
    const cueElevation = mode === 'hold' ? solution.target.elevationMil : 0; const cueWindage = mode === 'hold' ? solution.target.windageMil : 0;
    // Corrections are scope movements. A right-hand correction puts the reticle centre right of the
    // target, so the target sits LEFT of centre; canvas y grows downward, so an up correction puts it low.
    const rawX = cx - cueWindage * milPx; const rawY = cy + cueElevation * milPx;
    const rawDistance = Math.hypot(rawX - cx, rawY - cy); const edge = Math.max(12, radius - 28); const cueLimited = rawDistance > edge; const angle = Math.atan2(rawY - cy, rawX - cx); const distance = Math.min(rawDistance, edge); const tx = cx + Math.cos(angle) * distance; const ty = cy + Math.sin(angle) * distance;
    const targetMil = targetSizeIn / Math.max(1, solution.target.rangeYd * 36) * 1000; const targetRadius = Math.max(7, targetMil * milPx / 2);
    if (targetStyle === 'steel') {
      ctx.strokeStyle = '#101915'; ctx.lineWidth = 4; ctx.beginPath(); ctx.moveTo(tx, ty + targetRadius); ctx.lineTo(tx, Math.min(h, ty + targetRadius + 58)); ctx.stroke(); ctx.fillStyle = '#d8d1b8'; ctx.strokeStyle = '#282d27'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(tx, ty, targetRadius, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    } else if (targetStyle === 'paper') {
      // Paper: B27 silhouette SVG — vitals at SVG(60,108), viewBox 120×200
      { const img = _svgCache['paper']; const sc = Math.min(Math.max(targetRadius * 3.2, 70), radius * .7) / 120;
        if (img) ctx.drawImage(img, tx - 60 * sc, ty - 108 * sc, 120 * sc, 200 * sc); }
    } else if (targetStyle === 'game') {
      // Game: concentric ring vital-zone target — center at SVG(100,100), viewBox 200×200
      { const img = _svgCache['elk']; const sc = Math.min(Math.max(targetRadius * 3.0, 80), radius * .82) / 210;
        if (img) ctx.drawImage(img, tx - 100 * sc, ty - 100 * sc, 200 * sc, 200 * sc); }
    } else {
      // Comp: kneeling shooter SVG — torso center at SVG(62,80), viewBox 200×160
      { const img = _svgCache['comp']; const sc = Math.min(Math.max(targetRadius * 3.0, 70), radius * .75) / 200;
        if (img) ctx.drawImage(img, tx - 62 * sc, ty - 80 * sc, 200 * sc, 160 * sc); }
    }
    const theme = typeof document !== 'undefined' ? document.documentElement.dataset.theme : '';
    // At night the canvas is passed through a red-only filter that maps brightness to red, so the
    // reticle and cue are drawn white: brightest in, brightest red out. Scene colours stay dark.
    const night = theme === 'night';
    const reticleColor = night ? 'rgba(255,255,255,.95)' : 'rgba(228,242,235,.95)';
    const tickPx = optic.focalPlane === 'FFP' ? milPx : radius / 10; ctx.strokeStyle = reticleColor;
    if (optic.reticle === 'red-dot') { ctx.fillStyle = 'rgba(184,24,20,.92)'; ctx.shadowColor = '#ff3c32'; ctx.shadowBlur = 8; ctx.beginPath(); ctx.arc(cx, cy, 3.5, 0, Math.PI * 2); ctx.fill(); ctx.shadowBlur = 0; }
    else if (optic.reticle === 'duplex') { ctx.lineWidth = 5; ctx.beginPath(); ctx.moveTo(cx - radius, cy); ctx.lineTo(cx - radius * .36, cy); ctx.moveTo(cx + radius * .36, cy); ctx.lineTo(cx + radius, cy); ctx.moveTo(cx, cy - radius); ctx.lineTo(cx, cy - radius * .36); ctx.moveTo(cx, cy + radius * .36); ctx.lineTo(cx, cy + radius); ctx.stroke(); ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(cx - radius * .36, cy); ctx.lineTo(cx - 9, cy); ctx.moveTo(cx + 9, cy); ctx.lineTo(cx + radius * .36, cy); ctx.moveTo(cx, cy - radius * .36); ctx.lineTo(cx, cy - 9); ctx.moveTo(cx, cy + 9); ctx.lineTo(cx, cy + radius * .36); ctx.stroke(); }
    else { ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(cx - radius, cy); ctx.lineTo(cx - 10, cy); ctx.moveTo(cx + 10, cy); ctx.lineTo(cx + radius, cy); ctx.moveTo(cx, cy - radius); ctx.lineTo(cx, cy - 10); ctx.moveTo(cx, cy + 10); ctx.lineTo(cx, cy + radius); ctx.stroke(); const tickLimit = Math.min(30, Math.ceil(radius / tickPx)); for (let i = -tickLimit; i <= tickLimit; i++) { if (!i) continue; const size = i % 5 === 0 ? 9 : 5; ctx.beginPath(); ctx.moveTo(cx + i * tickPx, cy - size); ctx.lineTo(cx + i * tickPx, cy + size); if (optic.reticle !== 'bdc') { ctx.moveTo(cx - size, cy + i * tickPx); ctx.lineTo(cx + size, cy + i * tickPx); } ctx.stroke(); }
      if (optic.reticle === 'mil-tree') { ctx.fillStyle = reticleColor; for (let row = 2; row <= 9; row++) for (let col = -row; col <= row; col += 2) { ctx.beginPath(); ctx.arc(cx + col * tickPx, cy + row * tickPx, 1.25, 0, Math.PI * 2); ctx.fill(); } }
      if (optic.reticle === 'bdc') { for (let row = 1; row <= 5; row++) { const half = (6 - row) * tickPx * .42; ctx.beginPath(); ctx.moveTo(cx - half, cy + row * tickPx); ctx.lineTo(cx + half, cy + row * tickPx); ctx.stroke(); } }
    }
    // dispersionMoa describes group DIAMETER, so the ring radius is half of it. Velocity spread
    // adds vertically only, which makes the group an ellipse rather than a circle. A group's
    // extreme spread is roughly four sigma, so the radius is treated as two sigma of precision
    // and combined with the velocity sigma in quadrature before going back out to two sigma.
    const groupRadiusMil = dispersionMoa * .2909 / 2;
    const verticalRadiusMil = coneSigmaMil > 0 ? 2 * Math.hypot(groupRadiusMil / 2, coneSigmaMil) : groupRadiusMil;
    const dispersionPx = Math.max(4, groupRadiusMil * milPx); const verticalPx = Math.max(4, verticalRadiusMil * milPx);
    ctx.fillStyle = 'rgba(255,75,54,.08)'; ctx.strokeStyle = 'rgba(255,115,90,.45)'; ctx.setLineDash([3, 4]); ctx.beginPath(); ctx.ellipse(tx, ty, dispersionPx, verticalPx, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = night ? '#fff' : 'rgba(255,64,50,.98)'; ctx.shadowColor = night ? '#fff' : '#ff493b'; ctx.shadowBlur = 8; ctx.beginPath(); ctx.arc(tx, ty, 2.5, 0, Math.PI * 2); ctx.fill(); ctx.shadowBlur = 0; ctx.strokeStyle = 'rgba(255,100,82,.6)'; ctx.beginPath(); ctx.arc(tx, ty, 5.5, 0, Math.PI * 2); ctx.stroke();
    if (cueLimited) { ctx.fillStyle = '#ffbd78'; ctx.font = '700 9px Arial'; ctx.textAlign = 'center'; ctx.fillText('HOLD OUTSIDE VIEW', tx, Math.max(18, ty - 20)); }
    ctx.restore();
    const vignette = ctx.createRadialGradient(cx, cy, radius * .72, cx, cy, radius); vignette.addColorStop(0, 'rgba(0,0,0,0)'); vignette.addColorStop(1, night ? 'rgba(0,0,0,.6)' : 'rgba(0,0,0,.95)'); ctx.fillStyle = vignette; ctx.beginPath(); ctx.arc(cx, cy, radius, 0, Math.PI * 2); ctx.fill(); ctx.strokeStyle = night ? 'rgba(255,255,255,.55)' : '#315047'; ctx.lineWidth = 2; ctx.stroke();
  });
  const lastTapRef = useRef(0);
  const handleTap = () => {
    const now = Date.now();
    if (now - lastTapRef.current < 320) { onDoubleTap?.(); lastTapRef.current = 0; }
    else lastTapRef.current = now;
  };
  return <canvas ref={ref} className="reticle-canvas" aria-label="Simulated scope reticle showing calculated target placement" onClick={handleTap}/>;
}

type SensorLinkApi = ReturnType<typeof useSensorLink>;

/**
 * Lives above the views because the link must keep polling while the shooter is on the solver
 * tab. Mounted inside the setup panel it would unmount, and the shear detector would go blind
 * exactly when it matters.
 */
function useSensorLink(onApply: (reading: SensorReading) => void) {
  const [endpoint, setEndpoint] = useState(`${process.env.NEXT_PUBLIC_BASE_PATH ?? ''}/sensors.json`);
  const [endpointDraft, setEndpointDraft] = useState(endpoint);
  const [intervalSec, setIntervalSec] = useState(2);
  const [live, setLive] = useState(false);
  const [autoApply, setAutoApply] = useState(true);
  const [samples, setSamples] = useState<SensorReading[]>([]);
  const [status, setStatus] = useState('');
  const applyRef = useRef(onApply);
  const autoRef = useRef(autoApply);
  useEffect(() => { applyRef.current = onApply; autoRef.current = autoApply; });

  const accept = (reading: SensorReading | null, source: string) => {
    if (!reading) { setStatus(`${source}: no usable readings in that payload`); return false; }
    setSamples((current) => trimSamples([...current, reading]));
    if (autoRef.current) applyRef.current(reading);
    setStatus(`${source}: ${new Date(reading.atSec * 1000).toLocaleTimeString()}`);
    return true;
  };

  useEffect(() => {
    if (!live) return;
    let stopped = false;
    const poll = async () => {
      try {
        const response = await fetch(endpoint, { cache: 'no-store' });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const reading = parseSensorPayload(await response.json());
        if (!stopped) accept(reading, 'Live');
      } catch (error) {
        if (!stopped) setStatus(`Link down: ${error instanceof Error ? error.message : 'unreachable'}. An https page cannot read an http probe; serve both from the same origin.`);
      }
    };
    poll();
    const handle = setInterval(poll, Math.max(1, intervalSec) * 1000);
    return () => { stopped = true; clearInterval(handle); };
  }, [live, endpoint, intervalSec]);

  const pause = () => { autoRef.current = false; setLive(false); setAutoApply(false); };
  return { pause, endpoint, setEndpoint, endpointDraft, setEndpointDraft, intervalSec, setIntervalSec, live, setLive, autoApply, setAutoApply, samples, status, setStatus, accept,
    latest: samples[samples.length - 1], shear: detectWindShear(samples) };
}

/**
 * Acquires GPS coordinates then, if online, fetches current conditions from Open-Meteo (free,
 * no key). Fills altitude and latitude from GPS; temperature, pressure, humidity, wind from the
 * API. Altitude may be null on desktop browsers that use IP geolocation instead of a GPS chip.
 */
function useLocationWeather(onApply: (patch: Partial<BallisticInputs>) => void) {
  const [status, setStatus] = useState<'idle' | 'locating' | 'fetching' | 'ready' | 'error'>('idle');
  const [source, setSource] = useState<'gps+weather' | 'gps-only' | null>(null);
  const [note, setNote] = useState('');
  const generation = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const cancel = useCallback(() => {
    generation.current++; controller.current?.abort(); setStatus('idle'); setSource(null); setNote('');
  }, []);
  useEffect(() => () => { generation.current++; controller.current?.abort(); }, []);
  const applyRef = useRef(onApply);
  useEffect(() => { applyRef.current = onApply; });

  const refresh = useCallback(() => {
    if (!navigator.geolocation) { setStatus('error'); setNote('Geolocation is not available on this device.'); return; }
    const request = ++generation.current;
    controller.current?.abort(); controller.current = new AbortController();
    setStatus('locating');
    navigator.geolocation.getCurrentPosition(
      async (position) => {
        if (request !== generation.current) return;
        const { latitude, longitude, altitude } = position.coords;
        const patch: Partial<BallisticInputs> = { latitudeDeg: Math.round(latitude * 10) / 10 };
        if (altitude !== null) patch.altitudeFt = Math.round(altitude * 3.28084);
        if (navigator.onLine) {
          setStatus('fetching');
          try {
            const url = `https://api.open-meteo.com/v1/forecast?latitude=${latitude.toFixed(4)}&longitude=${longitude.toFixed(4)}&current=temperature_2m,relative_humidity_2m,surface_pressure,wind_speed_10m,wind_direction_10m,wind_gusts_10m&wind_speed_unit=mph&temperature_unit=fahrenheit&timezone=auto`;
            const res = await fetch(url, { signal: controller.current?.signal });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const c = ((await res.json()) as Record<string, unknown>)['current'] as Record<string, number | null> ?? {};
            if (request !== generation.current) return;
            if (c.temperature_2m != null) patch.temperatureF = Math.round(c.temperature_2m * 10) / 10;
            if (c.relative_humidity_2m != null) patch.humidityPct = Math.round(c.relative_humidity_2m);
            if (c.surface_pressure != null) { patch.stationPressureInHg = Math.round(c.surface_pressure / 33.8639 * 100) / 100; patch.pressureIsStation = true; }
            if (c.wind_speed_10m != null) patch.windSpeedMph = Math.round(c.wind_speed_10m * 10) / 10;
            if (c.wind_direction_10m != null) { patch.windFromDeg = c.wind_direction_10m; }
            setSource('gps+weather'); setNote(`GPS + weather · ${latitude.toFixed(3)}°N ${Math.abs(longitude).toFixed(3)}°${longitude >= 0 ? 'E' : 'W'}`);
          } catch {
            if (request !== generation.current) return;
            setSource('gps-only'); setNote(`GPS only · weather unavailable · ${latitude.toFixed(3)}°N`);
          }
        } else {
          setSource('gps-only'); setNote(`GPS only · offline · ${latitude.toFixed(3)}°N`);
        }
        if (request !== generation.current) return;
        applyRef.current(patch);
        setStatus('ready');
      },
      (err) => {
        if (request !== generation.current) return;
        setStatus('error');
        setNote(err.code === 1 ? 'Location permission denied — allow it in Safari Settings → ODIN.' : 'Could not acquire location. Try again.');
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 },
    );
  }, []);

  return { refresh, cancel, status, source, note };
}
type LocationWeatherApi = ReturnType<typeof useLocationWeather>;

/**
 * Reads the device compass via DeviceOrientationEvent. iOS 13+ requires the
 * permission request to originate from a user gesture, so start() must be
 * called directly from an onClick handler — not from an effect.
 */
function useCompass(onLock: (heading: number) => void) {
  const [status, setStatus] = useState<'idle' | 'active' | 'denied' | 'unavailable'>('idle');
  const [heading, setHeading] = useState<number | null>(null);
  const lockRef = useRef(onLock);
  useEffect(() => { lockRef.current = onLock; });

  const start = useCallback(async () => {
    if (typeof DeviceOrientationEvent === 'undefined') { setStatus('unavailable'); return; }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const DOE = DeviceOrientationEvent as any;
    if (typeof DOE.requestPermission === 'function') {
      try {
        const result = await DOE.requestPermission();
        if (result !== 'granted') { setStatus('denied'); return; }
      } catch { setStatus('denied'); return; }
    }
    setStatus('active');
  }, []);

  useEffect(() => {
    if (status !== 'active') return;
    const handler = (event: DeviceOrientationEvent) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const anyEvent = event as any;
      let h: number | null = null;
      if (typeof anyEvent.webkitCompassHeading === 'number' && Number.isFinite(anyEvent.webkitCompassHeading)) h = anyEvent.webkitCompassHeading;
      else if (event.absolute && typeof event.alpha === 'number' && Number.isFinite(event.alpha)) h = (360 - event.alpha) % 360;
      if (h !== null) setHeading(Math.round(h) % 360);
    };
    window.addEventListener('deviceorientation', handler, true);
    window.addEventListener('deviceorientationabsolute', handler as EventListener, true);
    return () => {
      window.removeEventListener('deviceorientation', handler, true);
      window.removeEventListener('deviceorientationabsolute', handler as EventListener, true);
    };
  }, [status]);

  const lock = useCallback(() => {
    if (heading === null) return;
    lockRef.current(heading);
    setStatus('idle');
    setHeading(null);
  }, [heading]);

  const cancel = useCallback(() => { setStatus('idle'); setHeading(null); }, []);

  return { start, lock, cancel, heading, status };
}
type CompassApi = ReturnType<typeof useCompass>;

/**
 * Horizontal Angle: opens a round, live 8x view from the rear camera. The shooter lines the
 * crosshair up on the target and taps Lock, which captures azimuth (compass), incline (tilt),
 * GPS and weather in one step. There is no countdown.
 *
 * Camera, motion and location access are requested once, on first use, from a single explainer
 * screen, and the outcome is remembered on this device. iOS Safari exposes no hardware zoom to
 * web pages, so there the 8x is a digital crop of the camera's own field of view.
 * open() must be called straight from a tap: iOS only grants motion access from a user gesture.
 */
const HA_ZOOM = 8;
const PERMS_KEY = 'odin:permissions';
type PermState = 'granted' | 'denied' | 'unavailable' | 'unset'; // unset = not asked yet
type PermRecord = { motion: PermState; camera: PermState; location: PermState; at: number };
type HAPhase = 'idle' | 'intro' | 'starting' | 'live' | 'done' | 'error';
type Sample = { t: number; v: number };

function readPerms(): PermRecord | null {
  try {
    const raw = localStorage.getItem(PERMS_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<PermRecord>;
    const valid = (v: unknown): v is PermState => v === 'granted' || v === 'denied' || v === 'unavailable' || v === 'unset';
    return valid(p.motion) && valid(p.camera) && valid(p.location) ? { motion: p.motion, camera: p.camera, location: p.location, at: Number(p.at) || 0 } : null;
  } catch { return null; }
}

async function requestMotionPermission(): Promise<PermState> {
  if (typeof DeviceOrientationEvent === 'undefined') return 'unavailable';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const DOE = DeviceOrientationEvent as any;
  if (typeof DOE.requestPermission !== 'function') return 'granted'; // Android and desktop need no prompt
  try { return (await DOE.requestPermission()) === 'granted' ? 'granted' : 'denied'; } catch { return 'denied'; }
}

async function openRearCamera(): Promise<MediaStream> {
  const devices = navigator.mediaDevices;
  try {
    return await devices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } }, audio: false });
  } catch (err) {
    const name = (err as DOMException | undefined)?.name;
    if (name === 'NotAllowedError' || name === 'SecurityError') throw err;
    return devices.getUserMedia({ video: true, audio: false }); // over-constrained: take whatever camera there is
  }
}

/** Hardware zoom where the browser exposes it (Chrome on Android); the rest of the 8x is a digital crop. */
async function applyZoom(track: MediaStreamTrack | undefined, target: number = HA_ZOOM): Promise<{ optical: number; digital: number }> {
  let hardware: number | null = null;
  let hardwareMin = 1;
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const caps = (typeof track?.getCapabilities === 'function' ? track.getCapabilities() : {}) as any;
    if (track && caps.zoom && typeof caps.zoom.max === 'number') {
      hardwareMin = caps.zoom.min > 0 ? caps.zoom.min : 1;
      const wanted = Math.min(target * hardwareMin, caps.zoom.max);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await track.applyConstraints({ advanced: [{ zoom: wanted } as any] });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const got = (track.getSettings() as any).zoom;
      hardware = typeof got === 'number' ? got : wanted;
    }
  } catch { hardware = null; }
  const digital = digitalZoomNeeded(target, hardware, hardwareMin);
  return { optical: target / digital, digital };
}

function currentPosition(): Promise<GeolocationPosition | { denied: boolean }> {
  return new Promise((resolve) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) { resolve({ denied: false }); return; }
    navigator.geolocation.getCurrentPosition(resolve, (error) => resolve({ denied: error.code === 1 }), { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
  });
}

/** GPS fix plus Open-Meteo conditions (same fields and rounding as the old ALIGN). Empty if no fix. */
async function locationWeatherPatch(): Promise<Partial<BallisticInputs>> {
  const patch: Partial<BallisticInputs> = {};
  const result = await currentPosition();
  if (!('coords' in result)) return patch;
  const { latitude, longitude, altitude } = result.coords;
  patch.latitudeDeg = Math.round(latitude * 10) / 10;
  if (altitude !== null) patch.altitudeFt = Math.round(altitude * 3.28084);
  if (navigator.onLine) {
    try {
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${latitude.toFixed(4)}&longitude=${longitude.toFixed(4)}&current=temperature_2m,relative_humidity_2m,surface_pressure,wind_speed_10m,wind_direction_10m,wind_gusts_10m&wind_speed_unit=mph&temperature_unit=fahrenheit&timezone=auto`;
      const res = await fetch(url);
      if (res.ok) {
        const c = ((await res.json()) as Record<string, unknown>)['current'] as Record<string, number | null> ?? {};
        if (c.temperature_2m != null) patch.temperatureF = Math.round(c.temperature_2m * 10) / 10;
        if (c.relative_humidity_2m != null) patch.humidityPct = Math.round(c.relative_humidity_2m);
        if (c.surface_pressure != null) { patch.stationPressureInHg = Math.round(c.surface_pressure / 33.8639 * 100) / 100; patch.pressureIsStation = true; }
        if (c.wind_speed_10m != null) patch.windSpeedMph = Math.round(c.wind_speed_10m * 10) / 10;
        if (c.wind_direction_10m != null) patch.windFromDeg = c.wind_direction_10m;
      }
    } catch { /* GPS-only if weather fails */ }
  }
  return patch;
}

function useHorizontalAngle(onApply: (patch: Partial<BallisticInputs>) => void) {
  const [phase, setPhase] = useState<HAPhase>('idle');
  const [note, setNote] = useState('');
  const [perms, setPerms] = useState<PermRecord | null>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [zoom, setZoom] = useState({ optical: 1, digital: HA_ZOOM });
  const applyRef = useRef(onApply);
  useEffect(() => { applyRef.current = onApply; });
  const streamRef = useRef<MediaStream | null>(null);
  const runRef = useRef(0); // bumped on every start and close so a slow start can't outlive a close
  const angleOnlyRef = useRef(false); // set when the map has already supplied distance and direction
  const samplesRef = useRef<{ heading: Sample[]; beta: Sample[]; gamma: Sample[]; events: number }>({ heading: [], beta: [], gamma: [], events: 0 });
  const listenerRef = useRef<((event: DeviceOrientationEvent) => void) | null>(null);

  const stopSampling = useCallback(() => {
    if (!listenerRef.current) return;
    window.removeEventListener('deviceorientation', listenerRef.current, true);
    window.removeEventListener('deviceorientationabsolute', listenerRef.current as EventListener, true);
    listenerRef.current = null;
  }, []);

  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    setStream(null);
  }, []);

  const shutdown = useCallback(() => { runRef.current += 1; stopSampling(); stopCamera(); }, [stopSampling, stopCamera]);
  useEffect(() => shutdown, [shutdown]);

  // Keep a rolling, timestamped buffer so Lock can average the steady moment before the tap, not the tap itself.
  const startSampling = useCallback(() => {
    stopSampling();
    samplesRef.current = { heading: [], beta: [], gamma: [], events: 0 };
    const push = (list: Sample[], v: number, t: number) => { list.push({ t, v }); if (list.length > 240) list.splice(0, list.length - 240); };
    const handler = (event: DeviceOrientationEvent) => {
      const s = samplesRef.current;
      const t = performance.now();
      s.events += 1;
      const h = headingFromOrientation(event as DeviceOrientationEvent & { webkitCompassHeading?: number });
      if (h !== null) push(s.heading, h, t);
      if (typeof event.beta === 'number' && Number.isFinite(event.beta) && typeof event.gamma === 'number' && Number.isFinite(event.gamma)) { push(s.beta, event.beta, t); push(s.gamma, event.gamma, t); }
    };
    listenerRef.current = handler;
    window.addEventListener('deviceorientation', handler, true);
    window.addEventListener('deviceorientationabsolute', handler as EventListener, true);
  }, [stopSampling]);

  /** Latest smoothed heading and incline for the live readout. */
  const peek = useCallback((): { heading: number | null; incline: number | null } => {
    const s = samplesRef.current;
    const last = (xs: Sample[]) => xs.slice(-6).map((x) => x.v);
    const mean = (xs: number[]) => xs.reduce((sum, v) => sum + v, 0) / xs.length;
    const beta = last(s.beta), gamma = last(s.gamma);
    return { heading: circularMeanDeg(last(s.heading)), incline: beta.length ? inclineFromTilt(mean(beta), mean(gamma)) : null };
  }, []);

  const begin = useCallback(async () => {
    const run = ++runRef.current;
    const stale = () => run !== runRef.current;
    setNote(''); setPhase('starting');
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setPhase('error');
      setNote('Camera, motion and GPS need a secure (https) connection. Open ODIN from its https address, then try again.');
      return;
    }
    const prior = readPerms();
    const record: PermRecord = { motion: 'unavailable', camera: 'unavailable', location: 'unavailable', at: Date.now() };
    // Motion first: iOS only honours it while the tap's user gesture is still fresh.
    record.motion = await requestMotionPermission();
    if (stale()) return;
    if (record.motion === 'granted') startSampling();
    try {
      const media = await openRearCamera();
      if (stale()) { media.getTracks().forEach((track) => track.stop()); return; }
      streamRef.current = media; setStream(media);
      record.camera = 'granted';
      setZoom(await applyZoom(media.getVideoTracks()[0]));
    } catch (err) {
      const name = (err as DOMException | undefined)?.name;
      record.camera = name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : 'unavailable';
    }
    if (stale()) return;
    if (record.camera !== 'granted') {
      stopSampling();
      safeWrite(PERMS_KEY, JSON.stringify(record)); setPerms(record);
      setPhase('error');
      setNote(record.camera === 'denied'
        ? 'Camera access is blocked. Allow the camera for ODIN in the iPhone Settings app (Safari, or ODIN if installed), then tap Try again.'
        : 'No usable camera was found on this device.');
      return;
    }
    // Location: asked once, here, the first time. Afterwards just warm the fix so Lock is quick.
    if (prior?.location === 'granted') { record.location = 'granted'; void currentPosition(); }
    else { const fix = await currentPosition(); if (stale()) return; record.location = 'coords' in fix ? 'granted' : fix.denied ? 'denied' : 'unavailable'; }
    safeWrite(PERMS_KEY, JSON.stringify(record)); setPerms(record);
    setPhase('live');
  }, [startSampling, stopSampling]);

  const start = useCallback((angleOnly: boolean) => {
    if (phase === 'starting' || phase === 'live' || phase === 'intro') return;
    angleOnlyRef.current = angleOnly;
    const perms = readPerms();
    if (perms === null || perms.motion === 'unset' || perms.location === 'unset') { setNote(''); setPhase('intro'); return; } // first use: explain once, then ask
    void begin();
  }, [phase, begin]);
  const open = useCallback(() => start(false), [start]);
  /** Reads the uphill or downhill angle and nothing else, so map distance and direction survive. */
  const openAngle = useCallback(() => start(true), [start]);
  const retry = useCallback(() => start(angleOnlyRef.current), [start]);

  const close = useCallback(() => { shutdown(); setPhase('idle'); }, [shutdown]);

  const lock = useCallback(() => {
    if (phase !== 'live') return;
    const now = performance.now();
    const s = samplesRef.current;
    const settled = (xs: Sample[]) => { const w = xs.filter((x) => x.t >= now - 1200 && x.t <= now - 250); return (w.length >= 5 ? w : xs.slice(-15)).map((x) => x.v); };
    const heading = settled(s.heading), beta = settled(s.beta), gamma = settled(s.gamma);
    const mean = (xs: number[]) => xs.reduce((sum, v) => sum + v, 0) / xs.length;
    const patch: Partial<BallisticInputs> = {};
    const azimuth = circularMeanDeg(heading);
    if (azimuth !== null) patch.azimuthDeg = azimuth;
    const incline = beta.length ? inclineFromTilt(mean(beta), mean(gamma)) : null;
    if (incline !== null) patch.inclineDeg = incline;
    const events = s.events;
    shutdown();
    setPhase('done');
    if (angleOnlyRef.current) {
      if (incline !== null) applyRef.current({ inclineDeg: incline });
      setNote(incline !== null ? `Camera angle ${incline}° · distance and direction unchanged` : 'No angle read · angle unchanged');
      return;
    }
    const headingNote = azimuth !== null
      ? `Azimuth ${azimuth}° (${heading.length} compass samples)`
      : events === 0
        ? 'No orientation events — motion access blocked or unavailable; azimuth unchanged'
        : `${events} orientation events but no compass heading — azimuth unchanged`;
    const inclineNote = incline !== null ? `incline ${incline}°` : beta.length ? 'Hold upright — incline unchanged' : '';
    if (Object.keys(patch).length) applyRef.current(patch);
    setNote([headingNote, inclineNote, 'GPS & weather updating…'].filter(Boolean).join(' · '));
    // The shooter doesn't wait on the GPS fix: angles are applied now, conditions follow.
    void locationWeatherPatch().then((geo) => {
      const got = Object.keys(geo).length > 0;
      if (got) applyRef.current(geo);
      setNote([headingNote, inclineNote, got ? 'GPS & weather updated' : 'no GPS fix — location & weather unchanged'].filter(Boolean).join(' · '));
    });
  }, [phase, shutdown]);

  // iOS stops the camera when the app is backgrounded; bring it back instead of leaving a frozen lens.
  useEffect(() => {
    if (phase !== 'live') return;
    const onVisible = async () => {
      if (document.visibilityState !== 'visible') return;
      if (streamRef.current?.getVideoTracks()[0]?.readyState === 'live') return;
      const run = runRef.current;
      try {
        const media = await openRearCamera();
        if (run !== runRef.current) { media.getTracks().forEach((track) => track.stop()); return; }
        stopCamera(); streamRef.current = media; setStream(media);
        setZoom(await applyZoom(media.getVideoTracks()[0]));
      } catch { if (run === runRef.current) { shutdown(); setPhase('error'); setNote('The camera stopped. Tap Try again to restart it.'); } }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [phase, stopCamera, shutdown]);

  return { open, openAngle, retry, begin, close, lock, peek, phase, note, perms, stream, zoom };
}
type HorizontalAngleApi = ReturnType<typeof useHorizontalAngle>;

/** Round 8x camera view with a crosshair and live azimuth/incline. Owns its own 7 Hz readout state so the solver doesn't re-render. */
function HorizontalAngleOverlay({ ha }: { ha: HorizontalAngleApi }) {
  const { phase, stream, peek } = ha;
  const [reading, setReading] = useState<{ heading: number | null; incline: number | null }>({ heading: null, incline: null });
  const videoRef = useRef<HTMLVideoElement>(null);
  const active = phase === 'starting' || phase === 'live';
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setReading(peek()), 150);
    return () => clearInterval(timer);
  }, [active, peek]);
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.srcObject = stream;
    if (stream) video.play().catch(() => { /* autoplay is allowed for muted inline video; ignore */ });
  }, [stream, phase]);
  if (phase === 'idle' || phase === 'done') return null;
  const mode = ha.zoom.digital <= 1.05 ? 'optical' : ha.zoom.optical <= 1.05 ? 'digital' : `${ha.zoom.optical.toFixed(1)}× optical + ${ha.zoom.digital.toFixed(1)}× digital`;
  const warnings = [
    ha.perms?.motion === 'denied' ? 'Motion access is blocked, so azimuth and incline can’t be read. Allow Motion & Orientation in Settings.' : '',
    ha.perms?.motion === 'unavailable' ? 'This device has no motion sensors, so azimuth and incline can’t be read.' : '',
    ha.perms?.location === 'denied' ? 'Location is blocked, so GPS and weather won’t update. Allow it in Settings.' : '',
  ].filter(Boolean);
  return <div className="ha-overlay" role="dialog" aria-label="Horizontal Angle">
    <header className="ha-top"><b>Horizontal Angle</b><button className="ha-close" onClick={ha.close}>✕ Close</button></header>
    {phase === 'intro' && <div className="ha-card">
      <h2>Allow access once</h2>
      <p>Horizontal Angle needs three things on this device. iOS will ask for each one now; ODIN remembers the answer and won’t explain this again.</p>
      <ul><li><b>Camera</b> — the round 8× view</li><li><b>Motion &amp; orientation</b> — compass azimuth and incline</li><li><b>Location</b> — GPS, altitude and local weather</li></ul>
      <button className="ha-lock" onClick={() => void ha.begin()}>Continue</button>
    </div>}
    {phase === 'error' && <div className="ha-card"><h2>Can’t open the camera</h2><p>{ha.note}</p><button className="ha-lock" onClick={ha.retry}>Try again</button></div>}
    {active && <>
      <div className="ha-lens" style={{ ['--ha-zoom' as string]: ha.zoom.digital }}>
        <video ref={videoRef} playsInline muted autoPlay aria-label="Rear camera view"/>
        <svg className="ha-cross" viewBox="0 0 100 100" aria-hidden="true">
          {[[50, 4, 50, 44], [50, 56, 50, 96], [4, 50, 44, 50], [56, 50, 96, 50]].map(([x1, y1, x2, y2]) => <g key={`${x1}-${y1}`}><line x1={x1} y1={y1} x2={x2} y2={y2} className="ha-cross-halo"/><line x1={x1} y1={y1} x2={x2} y2={y2} className="ha-cross-line"/></g>)}
          <circle cx="50" cy="50" r="1.6" className="ha-cross-dot"/>
        </svg>
        {phase === 'starting' && <span className="ha-starting">Starting camera…</span>}
      </div>
      <div className="ha-zoom">{HA_ZOOM}× {mode}</div>
      <div className="ha-read">
        <div><small>AZIMUTH</small><b>{reading.heading !== null ? `${reading.heading}°` : '—'}</b></div>
        <div><small>INCLINE</small><b>{reading.incline !== null ? `${reading.incline > 0 ? '+' : ''}${reading.incline}°` : '—'}</b></div>
      </div>
      {warnings.map((w) => <p key={w} className="ha-warn">{w}</p>)}
      <button className="ha-lock" disabled={phase !== 'live'} onClick={ha.lock}>Lock angle</button>
      <p className="ha-hint">Hold upright, aim the crosshair at the target, then tap Lock.</p>
    </>}
  </div>;
}

/**
 * Camera stadiametric rangefinder. The shooter brackets a target of known size between two lines on the
 * live (or frozen) camera picture and ODIN reads the range from the angle those lines span. The camera's
 * focal length is not available to a web page, so it is measured once per phone by bracketing a known
 * object at a known range ("Calibrate"). That constant belongs to the phone, not the rifle, so it is kept
 * in its own device-level record rather than in a rifle profile. Everything runs offline.
 */
const RF_KEY = 'odin:rangefinder';
const RF_ZOOMS = [2, 4, 8] as const;
type RfAxis = 'height' | 'width';
type RfCal = { fNorm: number; relErr: number; refIn: number; refYd: number; optical: number; at: number };
type RfPrefs = { cal: RfCal | null; target: string; customIn: number; axis: RfAxis; refIn: number; refDist: number; refUnit: 'yd' | 'ft' | 'm'; zoom: number };
const RF_DEFAULTS: RfPrefs = { cal: null, target: 'plate-18', customIn: 18, axis: 'height', refIn: 18, refDist: 100, refUnit: 'yd', zoom: 4 };
const RF_UNIT_YD = { yd: 1, ft: 1 / 3, m: 1 / 0.9144 } as const;
type RfPhase = 'idle' | 'intro' | 'starting' | 'live' | 'error';

// The saved record is read through useSyncExternalStore so the static page renders defaults and the
// device's own values appear after hydration without a setState-in-effect. rfMemory keeps working if
// storage is blocked (private browsing) until the page is closed.
let rfMemory: string | null = null;
const rfListeners = new Set<() => void>();
const subscribeRf = (listener: () => void) => { rfListeners.add(listener); window.addEventListener('storage', listener); return () => { rfListeners.delete(listener); window.removeEventListener('storage', listener); }; };
const readRfRaw = (): string => { if (rfMemory !== null) return rfMemory; try { return localStorage.getItem(RF_KEY) ?? ''; } catch { return ''; } };

function parseRfPrefs(raw: string): RfPrefs {
  try {
    if (!raw) return RF_DEFAULTS;
    const p = JSON.parse(raw) as Partial<RfPrefs>;
    const num = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : d);
    const c = p.cal as Partial<RfCal> | null | undefined;
    const cal: RfCal | null = c && typeof c.fNorm === 'number' && c.fNorm > 0.2 && c.fNorm < 6
      ? { fNorm: c.fNorm, relErr: num(c.relErr, 0, 1, 0.1), refIn: num(c.refIn, 0.1, 1000, 18), refYd: num(c.refYd, 1, 5000, 100), optical: num(c.optical, 0.1, 50, 1), at: num(c.at, 0, 1e15, 0) }
      : null;
    return {
      cal,
      target: RANGE_TARGETS.some((t) => t.id === p.target) ? (p.target as string) : RF_DEFAULTS.target,
      customIn: num(p.customIn, 0.5, 600, 18),
      axis: p.axis === 'width' ? 'width' : 'height',
      refIn: num(p.refIn, 0.5, 600, 18),
      refDist: num(p.refDist, 0.5, 5000, 100),
      refUnit: p.refUnit === 'ft' || p.refUnit === 'm' ? p.refUnit : 'yd',
      zoom: (RF_ZOOMS as readonly number[]).includes(p.zoom as number) ? (p.zoom as number) : RF_DEFAULTS.zoom,
    };
  } catch { return RF_DEFAULTS; }
}

function useRangefinder(onApplyRange: (rangeYd: number) => void) {
  const [phase, setPhase] = useState<RfPhase>('idle');
  const [note, setNote] = useState('');
  const [result, setResult] = useState('');
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [zoom, setZoom] = useState({ optical: 1, digital: RF_DEFAULTS.zoom });
  const rawPrefs = useSyncExternalStore(subscribeRf, readRfRaw, () => '');
  const prefs = useMemo(() => parseRfPrefs(rawPrefs), [rawPrefs]);
  const applyRef = useRef(onApplyRange);
  useEffect(() => { applyRef.current = onApplyRange; });
  const streamRef = useRef<MediaStream | null>(null);
  const runRef = useRef(0); // bumped on every start and close so a slow start can't outlive a close

  const updatePrefs = useCallback((patch: Partial<RfPrefs>) => {
    const next = JSON.stringify({ ...parseRfPrefs(readRfRaw()), ...patch });
    rfMemory = next; safeWrite(RF_KEY, next);
    rfListeners.forEach((listener) => listener());
  }, []);
  const saveCalibration = useCallback((cal: Omit<RfCal, 'at'>) => updatePrefs({ cal: { ...cal, at: Date.now() } }), [updatePrefs]);

  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    setStream(null);
  }, []);
  const shutdown = useCallback(() => { runRef.current += 1; stopCamera(); }, [stopCamera]);
  useEffect(() => shutdown, [shutdown]);

  const begin = useCallback(async () => {
    const run = ++runRef.current;
    const stale = () => run !== runRef.current;
    setNote(''); setPhase('starting');
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setPhase('error');
      setNote('The camera needs a secure (https) connection. Open ODIN from its https address, then try again.');
      return;
    }
    const prior = readPerms();
    let camera: PermState = 'unavailable';
    try {
      const media = await openRearCamera();
      if (stale()) { media.getTracks().forEach((track) => track.stop()); return; }
      streamRef.current = media; setStream(media);
      camera = 'granted';
      setZoom(await applyZoom(media.getVideoTracks()[0], parseRfPrefs(readRfRaw()).zoom));
    } catch (err) {
      const name = (err as DOMException | undefined)?.name;
      camera = name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : 'unavailable';
    }
    if (stale()) return;
    // Remember the camera answer in the shared record. Motion and location stay "unset" until Horizontal Angle asks.
    safeWrite(PERMS_KEY, JSON.stringify({ motion: prior?.motion ?? 'unset', camera, location: prior?.location ?? 'unset', at: Date.now() }));
    if (camera !== 'granted') {
      setPhase('error');
      setNote(camera === 'denied'
        ? 'Camera access is blocked. Allow the camera for ODIN in the iPhone Settings app (Safari, or ODIN if installed), then tap Try again.'
        : 'No usable camera was found on this device.');
      return;
    }
    setPhase('live');
  }, []);

  const open = useCallback(() => {
    if (phase !== 'idle' && phase !== 'error') return;
    const perms = readPerms();
    if (perms === null || perms.camera === 'unset') { setNote(''); setPhase('intro'); return; } // first use: explain once, then ask
    void begin();
  }, [phase, begin]);

  const close = useCallback(() => { shutdown(); setPhase('idle'); }, [shutdown]);

  const setZoomTarget = useCallback(async (target: number) => {
    updatePrefs({ zoom: target });
    setZoom(await applyZoom(streamRef.current?.getVideoTracks()[0], target));
  }, [updatePrefs]);

  const applyRange = useCallback((rangeYd: number, relErr: number, label: string) => {
    const measured = Math.round(rangeYd);
    const clamped = Math.min(MAX_RANGE_YD, Math.max(100, measured));
    applyRef.current(clamped);
    const held = clamped !== measured ? ` (measured ${measured} yd, held to ODIN’s ${clamped > measured ? '100 yd minimum' : 'maximum range'})` : '';
    setResult(`Camera range ${clamped} yd ±${Math.round(relErr * 100)}% on ${label}${held}`);
    shutdown(); setPhase('idle');
  }, [shutdown]);

  // iOS stops the camera when the app is backgrounded; bring it back instead of leaving a frozen picture.
  useEffect(() => {
    if (phase !== 'live') return;
    const onVisible = async () => {
      if (document.visibilityState !== 'visible') return;
      if (streamRef.current?.getVideoTracks()[0]?.readyState === 'live') return;
      const run = runRef.current;
      try {
        const media = await openRearCamera();
        if (run !== runRef.current) { media.getTracks().forEach((track) => track.stop()); return; }
        stopCamera(); streamRef.current = media; setStream(media);
        setZoom(await applyZoom(media.getVideoTracks()[0], parseRfPrefs(readRfRaw()).zoom));
      } catch { if (run === runRef.current) { shutdown(); setPhase('error'); setNote('The camera stopped. Tap Try again to restart it.'); } }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [phase, stopCamera, shutdown]);

  return { open, begin, close, phase, note, result, stream, zoom, prefs, updatePrefs, saveCalibration, setZoomTarget, applyRange };
}
type RangefinderApi = ReturnType<typeof useRangefinder>;

const rfYd = (v: number) => (v < 20 ? v.toFixed(1) : String(Math.round(v)));

/** Live camera with two draggable bracket lines. Owns its own picture and line state so the solver doesn't re-render while dragging. */
function RangefinderOverlay({ rf }: { rf: RangefinderApi }) {
  const { phase, stream, prefs, updatePrefs, saveCalibration, zoom } = rf;
  const active = phase === 'starting' || phase === 'live';
  const stageRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<'a' | 'b' | null>(null);
  const [lines, setLines] = useState({ a: 0.43, b: 0.57 }); // fractions along the measuring axis
  const [selected, setSelected] = useState<'a' | 'b'>('a');
  const [frozen, setFrozen] = useState(false);
  const [calMsg, setCalMsg] = useState('');
  const [modeSel, setModeSel] = useState<'calibrate' | 'measure'>('measure'); // forced to 'calibrate' until the phone is calibrated
  const [geom, setGeom] = useState({ w: 0, h: 0, vw: 0, vh: 0 });

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.srcObject = stream;
    if (stream) video.play().catch(() => { /* muted inline autoplay is allowed; ignore */ });
  }, [stream, phase]);
  useEffect(() => {
    if (!active) return;
    const read = () => {
      const stage = stageRef.current, video = videoRef.current;
      if (!stage || !video) return;
      const box = stage.getBoundingClientRect();
      setGeom((g) => (g.w === box.width && g.h === box.height && g.vw === video.videoWidth && g.vh === video.videoHeight ? g : { w: box.width, h: box.height, vw: video.videoWidth, vh: video.videoHeight }));
    };
    read();
    const timer = setInterval(read, 250);
    return () => { clearInterval(timer); setFrozen(false); setCalMsg(''); setModeSel('measure'); };
  }, [active]);

  if (phase === 'idle') return null;

  const target = RANGE_TARGETS.find((t) => t.id === prefs.target) ?? RANGE_TARGETS[0];
  const sizeIn = target.id === 'custom' ? prefs.customIn : target.sizeIn;
  const heightMode = prefs.axis === 'height'; // measuring height means the two lines are horizontal
  const axisLen = heightMode ? geom.h : geom.w;
  const S = drawnScale(geom.w, geom.h, geom.vw, geom.vh, zoom.digital);
  const fromCentre = (frac: number) => (frac * axisLen - axisLen / 2) / (S ?? 1); // source pixels off the image centre
  const p1 = fromCentre(lines.a), p2 = fromCentre(lines.b);
  const cal = prefs.cal;
  const mode = cal ? modeSel : 'calibrate';
  const calibrating = mode === 'calibrate';
  const focalPx = cal && geom.vw > 0 ? focalPxFromNormalized(cal.fNorm, geom.vw, geom.vh, zoom.optical) : null;
  const edge = S ? edgeErrPx(S) : 1;
  const fix = S && focalPx ? stadiametricFix({ p1Px: p1, p2Px: p2, focalPx, sizeIn: calibrating ? prefs.refIn : sizeIn, sizeTolFrac: calibrating ? 0.01 : target.tolFrac, calTolFrac: cal?.relErr ?? 0, edgeErr: edge }) : null;
  const pct = fix ? Math.round(fix.relErr * 100) : 0;
  const refLabel = prefs.refDist === 100 && prefs.refUnit === 'yd' ? '100 yd' : `${prefs.refDist} ${prefs.refUnit}`;

  const moveTo = (which: 'a' | 'b', clientX: number, clientY: number) => {
    const stage = stageRef.current;
    if (!stage) return;
    const box = stage.getBoundingClientRect();
    const frac = heightMode ? (clientY - box.top) / box.height : (clientX - box.left) / box.width;
    setLines((l) => ({ ...l, [which]: Math.min(1, Math.max(0, frac)) }));
  };
  const nudge = (dir: 1 | -1) => { if (axisLen > 0) setLines((l) => ({ ...l, [selected]: Math.min(1, Math.max(0, l[selected] + dir / axisLen)) })); };
  const toggleFreeze = () => {
    if (frozen) { setFrozen(false); return; }
    const video = videoRef.current, canvas = canvasRef.current;
    if (!video || !canvas || !video.videoWidth) return;
    canvas.width = video.videoWidth; canvas.height = video.videoHeight;
    canvas.getContext('2d')?.drawImage(video, 0, 0);
    setFrozen(true);
  };
  const calibrate = () => {
    if (!S || !geom.vw) { setCalMsg('The camera picture isn’t ready yet.'); return; }
    const refYd = prefs.refDist * RF_UNIT_YD[prefs.refUnit];
    const f = focalPxFromReference(p1, p2, prefs.refIn, refYd);
    const fNorm = f === null ? null : normalizeFocal(f, geom.vw, geom.vh, zoom.optical);
    if (f === null || fNorm === null || fNorm < 0.2 || fNorm > 6) {
      setCalMsg('That bracket doesn’t give a believable camera. Put the lines on the reference’s two edges and check its size and distance.');
      return;
    }
    const span = Math.abs(p2 - p1);
    const relErr = rangeUncertainty(span, edge, 0.01, 0.005) ?? 0.1;
    saveCalibration({ fNorm, relErr, refIn: prefs.refIn, refYd, optical: zoom.optical });
    setModeSel('calibrate');
    setCalMsg(`Calibrated: ${(f / 1000).toFixed(2)} px per mil, ±${Math.round(relErr * 100)}%. The big number should now read about ${rfYd(refYd)} yd. Next tap 2 · Measure.${relErr > 0.05 ? ' The reference spans only ' + Math.round(span) + ' px; a larger or closer reference calibrates tighter.' : ''}`);
  };

  const handle = (which: 'a' | 'b') => <button
    key={which}
    className={`rf-handle rf-handle-${which}${selected === which ? ' selected' : ''}`}
    aria-label={`Line ${which.toUpperCase()}: drag, or use the arrows`}
    onPointerDown={(event) => { dragRef.current = which; setSelected(which); event.currentTarget.setPointerCapture(event.pointerId); event.preventDefault(); }}
    onPointerMove={(event) => { if (dragRef.current === which) moveTo(which, event.clientX, event.clientY); }}
    onPointerUp={() => { dragRef.current = null; }}
    onPointerCancel={() => { dragRef.current = null; }}
  >{which.toUpperCase()}</button>;

  const edgesWord = heightMode ? 'top and bottom' : 'left and right';
  const hint = calibrating ? `Drag A and B to the ${edgesWord} edges of the ${prefs.refIn} in object at ${refLabel}` : `Drag A and B to the ${edgesWord} edges of the target`;
  const controls = <div className="rf-row">
    <div className="mini-buttons rf-axis" role="group" aria-label="Measure"><button className={heightMode ? 'selected' : ''} onClick={() => updatePrefs({ axis: 'height' })}>Height</button><button className={!heightMode ? 'selected' : ''} onClick={() => updatePrefs({ axis: 'width' })}>Width</button></div>
    <button className="secondary" onClick={toggleFreeze}>{frozen ? 'Resume' : 'Freeze'}</button>
    <button className="secondary rf-nudge" aria-label={`Move line ${selected.toUpperCase()} ${heightMode ? 'up' : 'left'} one pixel`} onClick={() => nudge(-1)}>{heightMode ? '▲' : '◀'}</button>
    <button className="secondary rf-nudge" aria-label={`Move line ${selected.toUpperCase()} ${heightMode ? 'down' : 'right'} one pixel`} onClick={() => nudge(1)}>{heightMode ? '▼' : '▶'}</button>
  </div>;

  return <div className="rf-overlay" role="dialog" aria-label="Rangefinder">
    <header className="ha-top"><b>Rangefinder</b>
      {active && <div className="rf-zooms" role="group" aria-label="Zoom">{RF_ZOOMS.map((z) => <button key={z} className={prefs.zoom === z ? 'selected' : ''} onClick={() => void rf.setZoomTarget(z)}>{z}×</button>)}</div>}
      <button className="ha-close" onClick={rf.close}>✕ Close</button>
    </header>
    {phase === 'intro' && <div className="ha-card">
      <h2>Allow the camera once</h2>
      <p>The rangefinder measures with the rear camera. iOS will ask now; ODIN remembers the answer and won’t explain this again. Nothing leaves your phone.</p>
      <button className="ha-lock" onClick={() => void rf.begin()}>Continue</button>
    </div>}
    {phase === 'error' && <div className="ha-card"><h2>Can’t open the camera</h2><p>{rf.note}</p><button className="ha-lock" onClick={rf.open}>Try again</button></div>}
    {active && <>
      <div className="rf-stage" ref={stageRef} style={{ ['--rf-zoom' as string]: zoom.digital }}>
        <video ref={videoRef} className="rf-media" playsInline muted autoPlay aria-label="Rear camera view"/>
        <canvas ref={canvasRef} className="rf-media" style={{ display: frozen ? 'block' : 'none' }} aria-hidden="true"/>
        <div className="rf-centre" aria-hidden="true"/>
        {(['a', 'b'] as const).map((which) => <div key={which} className={`rf-line ${heightMode ? 'rf-line-h' : 'rf-line-v'}${selected === which ? ' selected' : ''}`} style={heightMode ? { top: lines[which] * axisLen } : { left: lines[which] * axisLen }}>{handle(which)}</div>)}
        <div className="rf-hud" aria-live="polite">
          <b>{fix ? rfYd(fix.rangeYd) : '—'}<i> yd</i></b>
          <span>{fix ? `±${pct}% · ${rfYd(fix.lowYd)}–${rfYd(fix.highYd)} yd · ${Math.round(fix.rangeYd * 0.9144)} m` : calibrating ? 'Not calibrated yet' : 'Bracket the target'}</span>
        </div>
        <div className="rf-hint">{hint}</div>
        {phase === 'starting' && <span className="ha-starting">Starting camera…</span>}
        {frozen && <span className="rf-frozen-tag">FROZEN</span>}
      </div>
      <div className="rf-panel">
        <div className="rf-tabs" role="tablist" aria-label="Step">
          <button role="tab" aria-selected={calibrating} className={calibrating ? 'selected' : ''} onClick={() => { setModeSel('calibrate'); setCalMsg(''); }}>1 · Calibrate</button>
          <button role="tab" aria-selected={!calibrating} className={!calibrating ? 'selected' : ''} disabled={!cal} onClick={() => { setModeSel('measure'); setCalMsg(''); }}>2 · Measure</button>
        </div>
        {fix && fix.relErr > 0.15 && <p className="ha-warn">Low confidence (±{pct}%). Zoom in, steady the phone, or get closer.</p>}
        {calibrating ? <>
          <p className="rf-step">{cal ? 'Already calibrated. Redo only if the result looks off. ' : 'Do this once per phone. '}Put an object of known size at a measured distance, drag A and B onto its two edges, then tap the button.</p>
          <div className="mini-buttons rf-presets" role="group" aria-label="Reference object">
            <button className={prefs.refIn === 11 && prefs.refDist === 5 && prefs.refUnit === 'yd' ? 'selected' : ''} onClick={() => updatePrefs({ refIn: 11, refDist: 5, refUnit: 'yd' })}>Letter sheet · 5 yd</button>
            <button className={prefs.refIn === 18 && prefs.refDist === 100 && prefs.refUnit === 'yd' ? 'selected' : ''} onClick={() => updatePrefs({ refIn: 18, refDist: 100, refUnit: 'yd' })}>18 in target · 100 yd</button>
          </div>
          <div className="setting-pair">
            <NumberInput label="Object size" value={prefs.refIn} unit="in" step={0.5} min={0.5} max={600} onChange={(v) => updatePrefs({ refIn: v })}/>
            <NumberInput label="Distance to it" value={prefs.refDist} unit={prefs.refUnit} step={prefs.refUnit === 'yd' ? 1 : 0.5} min={0.5} max={5000} onChange={(v) => updatePrefs({ refDist: v })}/>
          </div>
          <div className="mini-buttons" role="group" aria-label="Distance unit">{(['yd', 'ft', 'm'] as const).map((u) => <button key={u} className={prefs.refUnit === u ? 'selected' : ''} onClick={() => updatePrefs({ refUnit: u })}>{u}</button>)}</div>
          {controls}
          <button className="ha-lock rf-cal" onClick={calibrate}>{cal ? '↻ Recalibrate' : 'Calibrate'} at {refLabel}</button>
          <p className="density-note rf-cal-note">{calMsg || (cal ? `Calibrated on ${cal.refIn} in at ${Math.round(cal.refYd)} yd · ±${Math.round(cal.relErr * 100)}%${cal.optical > 1.05 ? ` · at ${cal.optical.toFixed(1)}× optical` : ''}. Digital zoom doesn’t change it.` : 'Saved on this phone. A bigger or closer object calibrates tighter, so the Letter sheet beats an 18 in target at 100 yd. Measure the distance with a tape.')}</p>
        </> : <>
          <p className="rf-step">Pick the target, then drag A and B onto its two edges. The distance shows on the picture.</p>
          <label className="rf-field"><span>TARGET</span><select aria-label="Target size" value={target.id} onChange={(event) => updatePrefs({ target: event.target.value })}>{RANGE_TARGETS.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</select></label>
          {target.id === 'custom' && <NumberInput label="Target size" value={prefs.customIn} unit="in" step={0.5} min={0.5} max={600} onChange={(v) => updatePrefs({ customIn: v })}/>}
          {controls}
          <button className="ha-lock rf-apply" disabled={!fix || !cal} onClick={() => fix && rf.applyRange(fix.rangeYd, fix.relErr, target.label)}>Apply to range</button>
          <p className="density-note rf-cal-note">{fix ? `Lines span ${fix.mils.toFixed(2)} mil on a ${sizeIn} in target. ` : ''}{cal ? `Calibrated on ${cal.refIn} in at ${Math.round(cal.refYd)} yd · ±${Math.round(cal.relErr * 100)}%.` : ''}</p>
        </>}
      </div>
    </>}
  </div>;
}

function ShearAlert({ link }: { link: SensorLinkApi }) {
  if (!link.shear.shear) return null;
  return <section className="warning-panel" role="alert"><b>Wind shear</b><span>{fmt(link.shear.dropMph, 0)} mph collapse off a {fmt(link.shear.baselineMph, 0)} mph baseline with a {fmt(link.shear.pivotDeg, 0)}&deg; pivot in {fmt(link.shear.spanSec, 1)} s. Front boundary or microburst; hold your shot.</span></section>;
}

function SensorLink({ inputs, link }: { inputs: BallisticInputs; link: SensorLinkApi }) {
  const [paste, setPaste] = useState('');
  const { latest } = link;
  return <section className="panel">
    <div className="panel-label">SENSOR LINK <span className={link.live ? 'verified' : 'fresh'}>{link.live ? `LIVE · ${link.samples.length}` : 'OFFLINE'}</span></div>
    <ShearAlert link={link}/>
    <div className="setting-pair">
      <label className="number-field"><span>Endpoint</span><span className="number-control"><input aria-label="Sensor endpoint URL" value={link.endpointDraft} onChange={(event) => link.setEndpointDraft(event.target.value)} onBlur={() => link.setEndpoint(link.endpointDraft.trim())} onKeyDown={(event) => { if (event.key === 'Enter') link.setEndpoint(link.endpointDraft.trim()); }}/></span></label>
      <NumberInput label="Poll every" value={link.intervalSec} unit="sec" min={1} max={60} onChange={link.setIntervalSec}/>
    </div>
    <div className="setting-pair" style={{marginTop:10}}>
      <button className={link.live ? 'secondary danger' : 'primary'} onClick={() => link.setLive(!link.live)}>{link.live ? 'Stop' : 'Connect'}</button>
      <button className="secondary" onClick={() => link.setAutoApply(!link.autoApply)}>{link.autoApply ? 'Auto-apply: on' : 'Auto-apply: off'}</button>
    </div>
    <p className="density-note">{latest
      ? `${latest.windMph !== undefined ? `${fmt(latest.windMph, 1)} mph` : 'no wind'}${latest.gustMph !== undefined ? ` (gust ${fmt(latest.gustMph, 1)})` : ''}${latest.windFromDeg !== undefined ? ` from ${fmt(latest.windFromDeg, 0)}°` : ''}${latest.temperatureF !== undefined ? ` · ${fmt(latest.temperatureF, 1)}°F` : ''}${latest.pressureInHg !== undefined ? ` · ${fmt(latest.pressureInHg, 2)} inHg` : ''}${latest.powderTempF !== undefined ? ` · powder ${fmt(latest.powderTempF, 1)}°F` : ''}`
      : 'No reading yet. The probe should serve JSON with wind, air and ammo blocks; mph, m/s, knots, °C and hPa are all understood.'}</p>
    {link.status && <p className="density-note">{link.status}</p>}
    <details className="reticle-settings"><summary>Paste a reading</summary>
      <textarea aria-label="Paste sensor JSON" className="sensor-paste" rows={4} value={paste} placeholder={'{"wind":{"speedMph":8.4,"fromDeg":275},"ammo":{"temperatureF":68}}'} onChange={(event) => setPaste(event.target.value)}/>
      <button className="secondary" style={{width:'100%'}} onClick={() => { try { if (link.accept(parseSensorPayload(JSON.parse(paste)), 'Pasted')) setPaste(''); } catch { link.setStatus('Pasted: not valid JSON'); } }}>Read pasted JSON</button>
      <p className="density-note">Works with no probe at all: copy a reading off any meter&rsquo;s own app. Direction is a compass bearing the wind blows FROM; it is converted to a clock position using your {inputs.azimuthDeg}&deg; azimuth.</p>
    </details>
  </section>;
}

function BulletPicker({ inputs, bullets, onPick, onSaveCustom, onImport, onExport }: { inputs: BallisticInputs; bullets: Bullet[]; onPick: (bullet: Bullet) => void; onSaveCustom: (manufacturer: string, model: string) => void; onImport: (file: File) => void; onExport: () => void }) {
  const [onlyMyCaliber, setOnlyMyCaliber] = useState(true);
  const [maker, setMaker] = useState('');
  const [customMaker, setCustomMaker] = useState('');
  const [customModel, setCustomModel] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const inCaliber = onlyMyCaliber ? bullets.filter((bullet) => matchesCaliber(bullet, inputs.bulletDiameterIn)) : bullets;
  const makers = manufacturersOf(inCaliber);
  const activeMaker = makers.includes(maker) ? maker : (makers[0] ?? '');
  const choices = inCaliber.filter((bullet) => bullet.manufacturer === activeMaker);
  const selected = bullets.find((bullet) => bulletDisplayName(bullet) === inputs.bulletName);

  return <section className="panel">
    <div className="panel-label">BULLET LIBRARY <span className="fresh">{bullets.length} LOADED</span></div>
    <label className="optic-select"><span>MANUFACTURER</span>
      <select value={activeMaker} onChange={(event) => setMaker(event.target.value)} disabled={!makers.length}>
        {makers.length ? makers.map((name) => <option key={name} value={name}>{name}</option>) : <option>No bullets for this bore</option>}
      </select>
    </label>
    <label className="optic-select"><span>BULLET</span>
      <select value={choices.some((bullet) => bulletDisplayName(bullet) === inputs.bulletName) ? inputs.bulletName : ''} onChange={(event) => { const next = choices.find((bullet) => bulletDisplayName(bullet) === event.target.value); if (next) onPick(next); }} disabled={!choices.length}>
        <option value="">Select a bullet…</option>
        {choices.map((bullet) => <option key={bulletKey(bullet)} value={bulletDisplayName(bullet)}>{bulletLabel(bullet)}{bullet.custom ? ' · custom' : ''} — G7 {bullet.bcG7}</option>)}
      </select>
    </label>
    <div className="setting-row"><span>Match my bore ({inputs.bulletDiameterIn} in)</span><div className="mini-buttons"><button className={onlyMyCaliber ? 'selected' : ''} onClick={() => setOnlyMyCaliber(true)}>On</button><button className={!onlyMyCaliber ? 'selected' : ''} onClick={() => setOnlyMyCaliber(false)}>All</button></div></div>
    <p className="density-note">{selected
      ? `${inputs.bulletName} · G7 ${selected.bcG7}${selected.bcG1 ? ` · G1 ${selected.bcG1}` : ''} · ${selected.lengthIn.toFixed(3)} in · source: ${selected.source}. Confirm the BC against the current manufacturer datasheet before match use.`
      : 'No catalogue bullet selected; the projectile fields below are whatever you typed.'}</p>
    <details className="reticle-settings"><summary>Manage library</summary>
      <div className="setting-pair" style={{marginTop:12}}>
        <label className="number-field"><span>Manufacturer</span><span className="number-control"><input aria-label="Custom bullet manufacturer" value={customMaker} placeholder="e.g. Bart's" onChange={(event) => setCustomMaker(event.target.value)}/></span></label>
        <label className="number-field"><span>Model</span><span className="number-control"><input aria-label="Custom bullet model" value={customModel} placeholder="e.g. Ultra" onChange={(event) => setCustomModel(event.target.value)}/></span></label>
      </div>
      <button className="secondary" style={{marginTop:12,width:'100%'}} disabled={!customMaker.trim() || !customModel.trim()} onClick={() => { onSaveCustom(customMaker.trim(), customModel.trim()); setCustomMaker(''); setCustomModel(''); }}>Add current projectile as a bullet</button>
      <div className="setting-pair" style={{marginTop:10}}>
        <button className="secondary" onClick={() => fileRef.current?.click()}>Import JSON…</button>
        <button className="secondary" onClick={onExport}>Export JSON</button>
      </div>
      <input ref={fileRef} type="file" accept="application/json,.json" style={{display:'none'}} onChange={(event) => { const file = event.target.files?.[0]; if (file) onImport(file); event.target.value = ''; }}/>
      <p className="density-note">Import replaces your custom list; the shipped catalogue stays. Export writes everything currently loaded.</p>
    </details>
  </section>;
}

function Workspace({ view, inputs, setInputs, solution, onSave, opticId, setOpticId, bulletProps, link, locationWeather, compass, ha, rf, onMapOpen, mapNote, onProfilesOpen }: { view: View; inputs: BallisticInputs; setInputs: React.Dispatch<React.SetStateAction<BallisticInputs>>; solution: BallisticSolution; onSave: () => void; opticId: string; setOpticId: (id: string) => void; bulletProps: React.ComponentProps<typeof BulletPicker>; link: SensorLinkApi; locationWeather: LocationWeatherApi; compass: CompassApi; ha: HorizontalAngleApi; rf: RangefinderApi; onMapOpen: () => void; mapNote: string; onProfilesOpen: () => void }) {
  const optic = OPTIC_PRESETS.find((preset) => preset.id === opticId) ?? OPTIC_PRESETS[0];
  const cycleOptic = () => { const idx = OPTIC_PRESETS.findIndex((p) => p.id === opticId); const next = OPTIC_PRESETS[(idx + 1) % OPTIC_PRESETS.length]; setOpticId(next.id); setMagnification(Math.round((next.minMag + next.maxMag) / 2)); };
  const profilePressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleProfilePressStart = () => { profilePressTimer.current = setTimeout(() => onProfilesOpen(), 600); };
  const handleProfilePressEnd = () => { if (profilePressTimer.current) { clearTimeout(profilePressTimer.current); profilePressTimer.current = null; } };
  const [reticleMode, setReticleMode] = useState<ReticleMode>('hold');
  const [targetStyle, setTargetStyle] = useState<TargetStyle>('steel');
  const [magnification, setMagnification] = useState(12);
  const [targetSizeIn, setTargetSizeIn] = useState(18);
  const [dispersionMoa, setDispersionMoa] = useState(1);
  const [fullView, setFullView] = useState(false);
  useEffect(() => {
    if (!fullView) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setFullView(false); };
    const prev = document.body.style.overflow; document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKey);
    // Everything behind the dialog becomes inert so a screen reader or Tab key cannot wander into it,
    // and focus goes back to whatever opened the dialog when it closes.
    const opener = document.activeElement as HTMLElement | null;
    const background = [...document.querySelectorAll('main.app-shell > *')].filter((el) => !el.matches('.solution-full, .ha-overlay, .rf-overlay')) as HTMLElement[];
    background.forEach((el) => { el.inert = true; });
    document.querySelector<HTMLElement>('.sf-close')?.focus();
    return () => {
      document.body.style.overflow = prev; window.removeEventListener('keydown', onKey);
      background.forEach((el) => { el.inert = false; });
      opener?.focus();
    };
  }, [fullView]);
  // An optic restored from storage may not support the magnification left over from the previous
  // one, so the displayed value is always derived rather than trusted straight out of state.
  const activeMag = clampNum(magnification, optic.minMag, optic.maxMag);
  const currentDialRangeYd = clampNum(inputs.currentDialRangeYd ?? inputs.zeroRangeYd, 0, MAX_RANGE_YD);
  const { dialedElevationMil, remainingElevationMil } = elevationFromDial(solution, inputs.zeroRangeYd, currentDialRangeYd);
  const reticleSolution = useMemo(() => ({ ...solution, target: { ...solution.target, elevationMil: remainingElevationMil } }), [solution, remainingElevationMil]);
  const opticFactor = optic.unit === 'MOA' ? 3.43775 : 1;
  const opticElevation = Math.abs(remainingElevationMil * opticFactor);
  const opticWindage = Math.abs(solution.target.windageMil * opticFactor);
  const set = (key: keyof BallisticInputs, value: number) => setInputs((current) => ({ ...current, [key]: Number.isFinite(value) ? value : 0 }));
  const setFlag = (key: keyof BallisticInputs, value: boolean) => setInputs((current) => ({ ...current, [key]: value }));
  const [truingRangeYd, setTruingRangeYd] = useState(600);
  const [truingObservedMil, setTruingObservedMil] = useState(3.8);
  const [truingResult, setTruingResult] = useState<string>('');
  const runTruing = () => {
    const solved = trueMuzzleVelocity(inputs, truingRangeYd, truingObservedMil);
    if (solved === null) { setTruingResult('No velocity in 300–5,000 fps reproduces that correction. Check the BC, the zero or the range.'); return; }
    setTruingResult(`Solved ${solved} fps (${solved - Math.round(inputs.muzzleVelocityFps) >= 0 ? '+' : ''}${solved - Math.round(inputs.muzzleVelocityFps)} fps)`);
    set('muzzleVelocityFps', solved);
  };
  const totalElevationMil = solution.target.elevationMil;
  // Travel varies by model, rail cant and how the scope was mounted, so it is measured rather
  // than assumed. Until it is entered the app says nothing instead of guessing.
  const travelKnown = inputs.opticTravelMil > 0;
  const travelUsedMil = Math.abs(totalElevationMil);
  const overTravel = travelKnown && travelUsedMil > inputs.opticTravelMil;
  const exportCsv = () => {
    downloadBlob(new Blob([rangeCardCsv(solution, dialedElevationMil)], { type: 'text/csv' }), `odin-range-card-${inputs.rangeYd}yd.csv`);
  };
  if (view === 'setup') return <>
    <section className="workspace-heading">
      <div><p className="eyebrow">SETUP</p><h1>Enter once, then leave it alone.</h1><p className="subtle">Rifle, load, optic and the links that feed them. None of this changes shot to shot.</p></div>
      <div className="heading-actions"><button className="secondary" onClick={onSave}>Save session</button></div>
    </section>
    <div className="setup-new">
      <section className="panel setup-sol-strip">
        <div className="panel-label">FIRING SOLUTION PREVIEW <span className="fresh">{inputs.profileName} · {inputs.rangeYd} YD</span></div>
        <div className="setup-sol-row">
          <div className="setup-sol-val"><b>{fmt(solution.target.elevationMil, 1)}</b><small>MIL ELEV</small></div>
          <div className="setup-sol-val"><b>{fmt(Math.abs(solution.target.windageMil), 1)}</b><small>MIL WIND {solution.target.windageMil >= 0 ? 'R' : 'L'}</small></div>
          <div className="setup-sol-val"><b>{fmt(solution.target.velocityFps)}</b><small>FPS IMPACT</small></div>
          <div className="setup-sol-val"><b>{solution.confidence}%</b><small>CONFIDENCE</small></div>
          <div className="setup-chart-mini"><TrajectoryCanvas solution={solution} targetRange={inputs.rangeYd}/></div>
        </div>
      </section>
      <div className="setup-cols">
        <div className="setup-col-left">
          <BulletPicker {...bulletProps}/>
          <section className="panel">
            <div className="panel-label">PROJECTILE &amp; OPTIC</div>
            <p className="setup-section-label">BALLISTICS</p>
            <div className="field-grid environment-fields">
              <NumberInput label="Muzzle velocity" value={inputs.muzzleVelocityFps} unit="fps" min={300} max={5000} onChange={(v) => set('muzzleVelocityFps', v)}/>
              <NumberInput label="Ballistic coefficient (G7)" value={inputs.ballisticCoefficient} unit="G7" step={0.001} min={0.05} max={1.5} onChange={(v) => set('ballisticCoefficient', v)}/>
              <NumberInput label="Bullet weight" value={inputs.bulletWeightGr} unit="gr" min={10} max={1000} onChange={(v) => set('bulletWeightGr', v)}/>
              <NumberInput label="Bullet diameter" value={inputs.bulletDiameterIn} unit="in" step={0.001} min={0.1} max={1} onChange={(v) => set('bulletDiameterIn', v)}/>
              <NumberInput label="Bullet length" value={inputs.bulletLengthIn} unit="in" step={0.01} min={0.2} max={6} onChange={(v) => set('bulletLengthIn', v)}/>
              <NumberInput label="Twist rate" value={inputs.twistRateIn} unit="in/turn" step={0.5} min={-40} max={40} onChange={(v) => set('twistRateIn', v)}/>
            </div>
            <p className="setup-section-label" style={{marginTop:16}}>OPTIC &amp; ZERO</p>
            <div className="field-grid environment-fields">
              <NumberInput label="Confirmed zero distance" help="The distance your rifle is confirmed zeroed at. Separate from target distance." value={inputs.zeroRangeYd} unit="yd" min={25} max={MAX_RANGE_YD} onChange={(v) => set('zeroRangeYd', v)}/>
              <NumberInput label="Scope already set for" help="Your recorded elevation-knob setting, expressed as a distance. Editing this does not adjust the scope." value={currentDialRangeYd} unit="yd" min={0} max={MAX_RANGE_YD} onChange={(v) => set('currentDialRangeYd', v)}/>
              <NumberInput label="Sight height" value={inputs.sightHeightIn} unit="in" step={0.05} min={0} max={12} onChange={(v) => set('sightHeightIn', v)}/>
              <NumberInput label="Usable elevation" value={inputs.opticTravelMil} unit="MIL" step={0.5} min={0} max={40} onChange={(v) => set('opticTravelMil', v)}/>
            </div>
            <p className="density-note">Twist drives spin drift — use a negative value for a left-hand barrel. Sg {fmt(solution.stabilityFactor, 2)}. Usable elevation is the total dialable travel above zero with your rail and mount; leave at 0 to suppress the travel warning.</p>
            {optic.travelMil && inputs.opticTravelMil !== optic.travelMil && <p className="density-note">{optic.name}: {optic.travelMil} {optic.unit} total internal travel. Your usable travel is what is left after your mount and zero. <button className="secondary" style={{marginLeft:6}} onClick={() => set('opticTravelMil', optic.travelMil ?? 0)}>Use {optic.travelMil}</button></p>}
          </section>
        </div>
        <div className="setup-col-right">
          <section className="panel">
            <div className="panel-label">LOAD DATA <span className="fresh">{fmt(solution.muzzleVelocityFps)} FPS</span></div>
            <p className="setup-section-label">POWDER TEMPERATURE</p>
            <div className="setting-row"><span>Propellant temp</span><div className="mini-buttons"><button className={inputs.powderTempTracksAir ? 'selected' : ''} onClick={() => setFlag('powderTempTracksAir', true)}>Track air</button><button className={!inputs.powderTempTracksAir ? 'selected' : ''} onClick={() => setFlag('powderTempTracksAir', false)}>Measured</button></div></div>
            <div className="field-grid environment-fields">
              {!inputs.powderTempTracksAir && <NumberInput label="Powder temp" value={inputs.powderTempF} unit="°F" min={-60} max={160} onChange={(v) => set('powderTempF', v)}/>}
              <NumberInput label="Chrono temp" value={inputs.muzzleVelocityRefTempF} unit="°F" min={-60} max={140} onChange={(v) => set('muzzleVelocityRefTempF', v)}/>
              <NumberInput label="Sensitivity" value={inputs.powderSensitivityFpsPerF} unit="fps/°F" step={0.1} min={0} max={5} onChange={(v) => set('powderSensitivityFpsPerF', v)}/>
              <NumberInput label="Velocity SD" value={inputs.muzzleVelocitySdFps} unit="fps" step={0.5} min={0} max={200} onChange={(v) => set('muzzleVelocitySdFps', v)}/>
            </div>
            <p className="density-note">Solving at {fmt(solution.muzzleVelocityFps)} fps for {fmt(solution.powderTempF)}&deg;F powder. Sensitivity 1&ndash;2 fps/&deg;F is typical; leave at 0 until measured across a temp spread.</p>
            <p className="setup-section-label" style={{marginTop:16}}>ZERO CONDITIONS <span className="fresh">{inputs.zeroAtmosphereTracksCurrent ? 'ASSUMED' : 'RECORDED'}</span></p>
            <div className="setting-row"><span>Zeroed in</span><div className="mini-buttons"><button className={inputs.zeroAtmosphereTracksCurrent ? 'selected' : ''} onClick={() => setFlag('zeroAtmosphereTracksCurrent', true)}>Today&rsquo;s air</button><button className={!inputs.zeroAtmosphereTracksCurrent ? 'selected' : ''} onClick={() => setFlag('zeroAtmosphereTracksCurrent', false)}>Recorded</button></div></div>
            {!inputs.zeroAtmosphereTracksCurrent && <div className="field-grid environment-fields"><NumberInput label="Zero temp" value={inputs.zeroTemperatureF} unit="°F" min={-60} max={140} onChange={(v) => set('zeroTemperatureF', v)}/><NumberInput label="Zero pressure" value={inputs.zeroPressureInHg} unit="inHg" step={0.01} min={10} max={35} onChange={(v) => set('zeroPressureInHg', v)}/><NumberInput label="Zero humidity" value={inputs.zeroHumidityPct} unit="%" min={0} max={100} onChange={(v) => set('zeroHumidityPct', v)}/></div>}
            <p className="density-note">Bore angle is fixed to the air of the day you zeroed. Record once from an indoor 100 yd range for stable numbers.</p>
          </section>
          <section className="panel">
            <div className="panel-label">VELOCITY TRUING</div>
            <div className="field-grid">
              <NumberInput label="Observed at" value={truingRangeYd} unit="yd" min={100} max={MAX_RANGE_YD} onChange={setTruingRangeYd}/>
              <NumberInput label="Actual correction" value={truingObservedMil} unit="MIL" step={0.1} min={0} max={60} onChange={setTruingObservedMil}/>
            </div>
            <button className="secondary" onClick={runTruing} style={{marginTop:14,width:'100%'}}>Solve muzzle velocity</button>
            {truingResult && <p className="density-note">{truingResult}</p>}
          </section>
          <SensorLink inputs={inputs} link={link}/>
        </div>
      </div>
    </div>
  </>;

  if (view === 'card') return <>
    <section className="workspace-heading">
      <div><p className="eyebrow">RANGE CARD</p><h1>{inputs.profileName}</h1><p className="subtle">Total correction from ballistic zero · {inputs.bulletName || 'no catalogue bullet'} · {fmt(solution.muzzleVelocityFps)} fps</p></div>
    </section>
    <div className="card-view">
        <section className="panel data-table-panel"><div className="table-heading"><div><h2>Range card</h2><p>Total correction from ballistic zero · CSV includes additional correction from current dial</p></div><button className="secondary" onClick={exportCsv}>Export CSV</button></div><div className="data-table"><div className="tr th"><span>RANGE</span><span>ELEV</span><span>WIND</span><span>VELOCITY</span><span>ENERGY</span></div>{solution.table.map((row) => <div className={`tr ${row.rangeYd === solution.target.rangeYd ? 'target-row' : ''}`} key={row.rangeYd}><b>{row.rangeYd} <small>yd</small></b><span>{fmt(row.elevationMil, 1)}</span><span>{fmt(Math.abs(row.windageMil), 1)} {row.windageMil >= 0 ? 'R' : 'L'}</span><span>{fmt(row.velocityFps)}</span><span>{fmt(row.energyFtLb)}</span></div>)}</div></section>
        <section className="method-panel"><div><b>Transparent model</b><span>{solution.model}</span></div><p>This build is an engineering preview. Confirm inputs and independently validate outputs before any field use.</p></section>
    </div>
  </>;

  return <>
    <HorizontalAngleOverlay ha={ha}/>
    <RangefinderOverlay rf={rf}/>
    {fullView && (
      <div className="solution-full" role="dialog" aria-label="Firing solution">
        <header className="sf-top">
          <div><b>{inputs.profileName}</b><span>{inputs.bulletWeightGr} gr · G7 {inputs.ballisticCoefficient} · {fmt(solution.muzzleVelocityFps)} fps</span></div>
          <button className="sf-close" onClick={() => setFullView(false)}>✕ Close</button>
        </header>
        <div className="sf-scope">
          <div className="scope-stage"><ReticleCanvas solution={reticleSolution} mode={reticleMode} targetStyle={targetStyle} magnification={activeMag} targetSizeIn={targetSizeIn} dispersionMoa={dispersionMoa} optic={optic} onDoubleTap={cycleOptic}/><div className="scope-hud"><span>{activeMag}× · {optic.focalPlane}</span><span>{inputs.rangeYd} YD</span></div></div>
        </div>
        <div className="sf-hero">
          <div><small>{reticleMode === 'dial' ? 'DIAL ELEVATION' : 'HOLD ELEVATION'}</small><b>{fmt(opticElevation, 1)} {optic.unit} {remainingElevationMil >= 0 ? '↑' : '↓'}</b><em>{Math.round(opticElevation / optic.clickValue)} clicks</em></div>
          <div><small>{reticleMode === 'dial' ? 'DIAL WINDAGE' : 'HOLD WINDAGE'}</small><b>{fmt(opticWindage, 1)} {optic.unit} {solution.target.windageMil >= 0 ? '→' : '←'}</b><em>{Math.round(opticWindage / optic.clickValue)} clicks</em></div>
        </div>
        <div className="sf-grid">
          <div><small>RANGE</small><b>{inputs.rangeYd} yd</b></div>
          <div><small>WIND</small><b>{inputs.windSpeedMph === 0 ? 'Calm' : `${fmt(inputs.windSpeedMph, 1)} mph @ ${inputs.windClock}h`}</b></div>
          <div><small>INCLINE</small><b>{fmt(inputs.inclineDeg, 0)}°</b></div>
          <div><small>AZIMUTH</small><b>{fmt(inputs.azimuthDeg, 0)}°</b></div>
          <div><small>IMPACT</small><b>{fmt(solution.target.velocityFps)} fps</b></div>
          <div><small>TIME</small><b>{fmt(solution.target.timeSec, 2)} s</b></div>
          <div><small>TEMP</small><b>{fmt(inputs.temperatureF, 0)}°F</b></div>
          <div><small>PRESSURE</small><b>{fmt(solution.stationPressureInHg, 2)} inHg</b></div>
          <div><small>HUMIDITY</small><b>{fmt(inputs.humidityPct, 0)}%</b></div>
          <div><small>CONFIDENCE</small><b>{solution.confidence}%</b></div>
        </div>
        <div className="sf-actions">
          <DimControl/>
          <div className="segmented" aria-label="Reticle mode"><button className={reticleMode === 'hold' ? 'selected' : ''} onClick={() => setReticleMode('hold')}>Hold</button><button className={reticleMode === 'dial' ? 'selected' : ''} onClick={() => setReticleMode('dial')}>Dial</button></div>
          <button className="align-button" onClick={rf.open} disabled={rf.phase !== 'idle'} title="Measure range with the camera">Rangefinder</button><button className="align-button" onClick={onMapOpen}>Map range</button>{ha.phase === 'done' && ha.note && <span className="align-note" aria-live="polite">{ha.note}</span>}<button className="align-button" onClick={ha.open} disabled={ha.phase === 'starting' || ha.phase === 'live' || ha.phase === 'intro'}>{ha.phase === 'done' ? '✓ Horizontal Angle' : 'Horizontal Angle'}</button>
        </div>
      </div>
    )}
    <section className="workspace-heading">
      <div><p className="eyebrow">LIVE SOLUTION</p><h1>Long-range solution</h1><p className="subtle">{inputs.profileName} · {inputs.bulletWeightGr} gr · G7 {inputs.ballisticCoefficient} · {fmt(inputs.muzzleVelocityFps)} fps</p></div>
      <div className="heading-actions">
        <button
          className={`align-button${ha.phase === 'done' ? ' align-done' : ''}`}
          onClick={ha.open}
          disabled={ha.phase === 'starting' || ha.phase === 'live' || ha.phase === 'intro'}
          title="Open the 8× camera view, line up the target, then lock azimuth, incline, GPS and weather"
        >
          {ha.phase === 'done' ? '✓ Horizontal Angle' : 'Horizontal Angle'}
        </button>
        {ha.phase === 'done' && ha.note && <span className="align-note" aria-live="polite">{ha.note}</span>}
        <button className="secondary" onClick={onSave}>Save session</button>
        <button className="primary" onClick={() => setFullView(true)}>View solution</button>
      </div>
    </section>
    <div className="workspace">
      <aside className="input-column">
        <section className="panel"><div className="panel-label">TARGET <span className="fresh">MAX 1.1 MI</span></div><label className="range-label">Target distance <span><b>{inputs.rangeYd}</b> yd</span></label><input aria-label="Target range in yards" type="range" min="100" max={MAX_RANGE_YD} step="1" value={inputs.rangeYd} onChange={(event) => set('rangeYd', Number(event.target.value))}/><div className="range-conversion">{fmt(inputs.rangeYd / 1760, 2)} mi · {fmt(inputs.rangeYd * .9144)} m</div><button className="secondary rf-open" onClick={rf.open} disabled={rf.phase !== 'idle'} title="Bracket a target of known size on the camera picture to read its range">Measure range with camera</button>{rf.result && <p className="density-note" aria-live="polite">{rf.result}</p>}<button className="secondary rf-open" onClick={onMapOpen}>Estimate range from a map</button>{mapNote && <p className="density-note" aria-live="polite">{mapNote}</p>}<div className="field-grid"><NumberInput label="Target angle" value={inputs.inclineDeg} unit="deg" min={-60} max={60} onChange={(v) => set('inclineDeg', v)}/></div></section>
        <section className="panel"><div className="panel-label">ENVIRONMENT <span className={locationWeather.source ? 'verified' : 'fresh'}>{locationWeather.source === 'gps+weather' ? 'GPS + WEATHER' : locationWeather.source === 'gps-only' ? 'GPS' : 'MANUAL'}</span></div><button className="secondary" style={{width:'100%',marginBottom:10}} onClick={locationWeather.refresh} disabled={locationWeather.status === 'locating' || locationWeather.status === 'fetching'}>{locationWeather.status === 'locating' ? 'Locating…' : locationWeather.status === 'fetching' ? 'Fetching weather…' : '↓ Fill from GPS & weather'}</button><div className="field-grid environment-fields"><NumberInput label="Altitude" value={inputs.altitudeFt} unit="ft" min={-1400} max={30000} onChange={(v) => set('altitudeFt', v)}/><NumberInput label="Pressure" value={inputs.stationPressureInHg} unit="inHg" step={0.01} min={10} max={35} onChange={(v) => set('stationPressureInHg', v)}/><NumberInput label="Air temperature" value={inputs.temperatureF} unit="°F" min={-60} max={140} onChange={(v) => set('temperatureF', v)}/><NumberInput label="Humidity" value={inputs.humidityPct} unit="%" min={0} max={100} onChange={(v) => set('humidityPct', v)}/></div><div className="setting-row"><span>Pressure reading</span><div className="mini-buttons"><button className={inputs.pressureIsStation ? 'selected' : ''} onClick={() => setFlag('pressureIsStation', true)}>Station</button><button className={!inputs.pressureIsStation ? 'selected' : ''} onClick={() => setFlag('pressureIsStation', false)}>Sea-level</button></div></div><p className="density-note">Air density: {fmt(solution.densityRatio * 100, 1)}% of ICAO sea-level reference · station {fmt(solution.stationPressureInHg, 2)} inHg · Mach 1 at {fmt(solution.speedOfSoundFps)} fps{inputs.pressureIsStation ? '' : ' · derived from altitude'}</p>{locationWeather.note && <p className="density-note">{locationWeather.note}</p>}</section>
        <section className="panel"><div className="panel-label">POSITION <span className="fresh">CORIOLIS</span></div><div className="field-grid"><NumberInput label="Latitude" value={inputs.latitudeDeg} unit="deg N" min={-90} max={90} onChange={(v) => set('latitudeDeg', v)}/><NumberInput label="Direction (azimuth)" value={inputs.azimuthDeg} unit="deg from N" min={0} max={360} onChange={(v) => set('azimuthDeg', v)}/></div>
          {compass.status === 'active'
            ? <div className="compass-active"><span className="compass-heading">{compass.heading !== null ? `${compass.heading}°` : '—'}</span><span className="compass-hint">Lay phone flat · point top edge at target</span><div className="setting-pair" style={{marginTop:10}}><button className="primary" onClick={compass.lock} disabled={compass.heading === null}>Lock {compass.heading !== null ? `${compass.heading}°` : ''}as azimuth</button><button className="secondary" onClick={compass.cancel}>Cancel</button></div></div>
            : <button className="secondary" style={{width:'100%',marginTop:8}} onClick={compass.start}>Read direction from compass</button>}
          {compass.status === 'denied' && <p className="density-note">Motion permission denied. Go to Settings → Privacy → Motion &amp; Fitness and allow ODIN, then try again.</p>}
          {compass.status === 'unavailable' && <p className="density-note">Compass not available on this device — set azimuth manually.</p>}
          <p className="density-note">Latitude sets the horizontal Coriolis term; azimuth sets the vertical one. Both are negligible inside 800 yd.</p></section>
      </aside>
      <section className="solution-column">
        <section className="panel reticle-panel">
          <div className="reticle-copy">
            <p className="eyebrow">SIMULATED RETICLE · {reticleMode.toUpperCase()} MODE</p>
            <h2>{reticleMode === 'hold' ? 'Place the target on the illuminated cue.' : 'Dial the solution, then center the target.'}</h2>
            <p>{reticleMode === 'hold' ? 'The center crosshair stays fixed. The red cue moves with the calculated elevation and wind hold.' : 'The illuminated cue returns to center while the required turret corrections remain visible below.'}</p>
            <div className="segmented" aria-label="Reticle mode"><button className={reticleMode === 'hold' ? 'selected' : ''} onClick={() => setReticleMode('hold')}>Hold</button><button className={reticleMode === 'dial' ? 'selected' : ''} onClick={() => setReticleMode('dial')}>Dial</button></div>
            <div className="reticle-readout"><span><small>{reticleMode === 'dial' ? 'ELEVATION STILL NEEDED' : 'REMAINING HOLD · VERTICAL'}</small><b>{fmt(opticElevation, 1)} {optic.unit} {remainingElevationMil >= 0 ? '↑' : '↓'}</b>{reticleMode === 'dial' && <em>{Math.round(opticElevation / optic.clickValue)} clicks</em>}</span><span><small>{reticleMode === 'dial' ? 'DIAL WINDAGE' : 'WIND HOLD'}</small><b>{fmt(opticWindage, 1)} {optic.unit} {solution.target.windageMil >= 0 ? '→' : '←'}</b>{reticleMode === 'dial' && <em>{Math.round(opticWindage / optic.clickValue)} clicks</em>}</span></div><dl className="current-dial-note">
              <div><dt>Confirmed zero</dt><dd>{inputs.zeroRangeYd} yd</dd></div>
              <div><dt>Scope already set for</dt><dd>{currentDialRangeYd} yd</dd></div>
              <div><dt>Total elevation</dt><dd>{fmt(solution.target.elevationMil * opticFactor, 1)} {optic.unit}{optic.turnMil ? ` (${fmt(Math.abs(solution.target.elevationMil * opticFactor) / optic.turnMil, 1)} of ${optic.turnMil} ${optic.unit} turns)` : ''}</dd></div>
              <div><dt>Scope adjustment limit</dt><dd>{travelKnown ? `${fmt(travelUsedMil, 1)} of ${fmt(inputs.opticTravelMil, 1)} MIL used` : 'Not recorded'}</dd></div>
            </dl>
            <details className="readout-help"><summary>What do these values mean?</summary><p><b>Total elevation</b> is the complete calculated vertical correction. <b>Remaining hold</b> is the correction left after the scope setting recorded in Setup. <b>Turret</b> means the scope&rsquo;s adjustment knob. These controls record settings; they do not move the scope.</p></details>
            <div className="scope-target-controls">
              <div className="scope-target-row"><span className="scope-target-label">TARGET</span><div className="mini-buttons"><button className={targetStyle === 'steel' ? 'selected' : ''} onClick={() => { setTargetStyle('steel'); setTargetSizeIn(18); }}>Steel</button><button className={targetStyle === 'paper' ? 'selected' : ''} onClick={() => { setTargetStyle('paper'); setTargetSizeIn(12); }}>Paper</button><button className={targetStyle === 'game' ? 'selected' : ''} onClick={() => { setTargetStyle('game'); setTargetSizeIn(36); }}>Field</button><button className={targetStyle === 'comp' ? 'selected' : ''} onClick={() => { setTargetStyle('comp'); setTargetSizeIn(20); }}>Comp</button></div></div>
              <label className="scope-zoom-label">ZOOM <b>{optic.focalPlane === 'SFP' ? `${optic.maxMag}× ref` : `${activeMag}×`}</b><input type="range" min={optic.minMag} max={optic.maxMag} step="1" value={activeMag} disabled={optic.minMag === optic.maxMag || optic.focalPlane === 'SFP'} onChange={(event) => setMagnification(Number(event.target.value))}/></label>
            </div>
            <details className="reticle-settings"><summary>Advanced display</summary><div className="setting-pair"><NumberInput label="Target size" value={targetSizeIn} unit="in" min={4} max={60} onChange={setTargetSizeIn}/><NumberInput label="Group size" value={dispersionMoa} unit="MOA" min={0.1} max={5} step={0.1} onChange={setDispersionMoa}/></div></details>
          </div>
          <div className="scope-stage"><ReticleCanvas solution={reticleSolution} mode={reticleMode} targetStyle={targetStyle} magnification={activeMag} targetSizeIn={targetSizeIn} dispersionMoa={dispersionMoa} optic={optic} onDoubleTap={cycleOptic}/><div className="scope-hud"><span>{activeMag}× · {optic.focalPlane}</span><span>{targetSizeIn} IN {targetStyle.toUpperCase()}</span><span>{inputs.rangeYd} YD</span></div><div className="scope-data"><div className="scope-data-val"><span>{fmt(opticElevation, 1)} {optic.unit}</span><small>ELEV {remainingElevationMil >= 0 ? '↑' : '↓'}</small></div><div className="scope-data-val scope-data-center"><span>{inputs.rangeYd}</span><small>YARDS</small></div><div className="scope-data-val"><span>{fmt(opticWindage, 1)} {optic.unit}</span><small>WIND {solution.target.windageMil >= 0 ? '→' : '←'}</small></div></div><span className="scope-caption">{optic.name.toUpperCase()} · REPRESENTATIVE RETICLE</span></div>
        </section>
        <section className="panel wind-bar">
          <div className="wind-bar-compass">
            <div className="panel-label" style={{marginBottom:10}}>WIND</div>
            <WindRose windClock={inputs.windClock} windSpeedMph={inputs.windSpeedMph}/>
            <p className="wind-clock-label">{inputs.windSpeedMph === 0 ? 'CALM' : `FROM ${inputs.windClock} O'CLOCK`}</p>
          </div>
          <div className="wind-bar-inputs">
            <NumberInput label="Wind speed" value={inputs.windSpeedMph} unit="mph" min={0} max={100} onChange={(v) => set('windSpeedMph', v)}/>
            <NumberInput label="Wind from" value={inputs.windClock} unit="o'clock" min={0} max={12} step={0.5} onChange={(v) => setInputs((current) => ({ ...current, windClock: Number.isFinite(v) ? v : 0, windFromDeg: undefined }))}/>
          </div>
        </section>
        {overTravel && <section className="warning-panel" role="status"><b>Scope travel</b><span>This solution needs {fmt(travelUsedMil, 1)} MIL but you recorded {fmt(inputs.opticTravelMil, 1)} MIL of usable elevation. Hold the difference, or fit a canted rail.</span></section>}
        <ShearAlert link={link}/>
        {solution.warnings.length > 0 && <section className="warning-panel" role="status"><b>Review inputs</b>{solution.warnings.map((warning) => <span key={warning}>{warning}</span>)}</section>}
      </section>
    </div>
  </>;
}

function Profiles({ inputs, profiles, onApply, onSaveCurrent, onDelete }: { inputs: BallisticInputs; profiles: Profile[]; onApply: (patch: ProfilePatch) => void; onSaveCurrent: (name: string) => void; onDelete: (id: string) => void }) {
  const [draftName, setDraftName] = useState('');
  const trimmed = draftName.trim();
  const existing = profiles.find((profile) => profile.patch.profileName.toLowerCase() === trimmed.toLowerCase());
  const canSave = trimmed.length > 0 && !existing?.builtIn;
  const save = () => { if (!canSave) return; onSaveCurrent(trimmed); setDraftName(''); };
  return <section className="library-view">
    <div className="library-title">
      <div><p className="eyebrow">PROFILE LIBRARY</p><h1>Known equipment, clean inputs.</h1><p className="subtle">Profiles hold the rifle and load only. Environment, wind, range and turret state stay with your position.</p></div>
    </div>
    <div className="profile-new panel">
      <div className="panel-label">SAVE CURRENT SETUP AS A PROFILE</div>
      <p className="subtle">Captures {inputs.muzzleVelocityFps} fps · G7 {inputs.ballisticCoefficient} · {inputs.bulletWeightGr} gr · {inputs.bulletDiameterIn} in · {inputs.bulletLengthIn} in long · 1:{Math.abs(inputs.twistRateIn)} twist · {inputs.sightHeightIn} in sight · {inputs.zeroRangeYd} yd zero.</p>
      <div className="profile-new-row">
        <input aria-label="New profile name" placeholder="e.g. Match rifle / 6mm Dasher" value={draftName} maxLength={40} onChange={(event) => setDraftName(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') save(); }}/>
        <button className="primary" onClick={save} disabled={!canSave}>{existing && !existing.builtIn ? 'Overwrite' : 'Save profile'}</button>
      </div>
      {existing?.builtIn && <p className="density-note">That name belongs to a built-in profile. Choose another.</p>}
    </div>
    <div className="profile-library">{profiles.map((profile, index) => {
      const active = inputs.profileName === profile.patch.profileName;
      return <div key={profile.id} className={`library-card ${active ? 'selected' : ''}`}>
        <span className="profile-index">{String(index + 1).padStart(2, '0')}</span>
        <div><b>{profile.patch.profileName}</b><small>{profileDetail(profile.patch)}</small></div>
        <div className="profile-card-actions">
          <button className="secondary" onClick={() => onApply(profile.patch)}>{active ? 'Reload' : 'Use profile →'}</button>
          {!profile.builtIn && <button className="secondary danger" aria-label={`Delete ${profile.patch.profileName}`} onClick={() => { if (window.confirm(`Delete the profile "${profile.patch.profileName}"?`)) onDelete(profile.id); }}>Delete</button>}
        </div>
        {profile.builtIn && <span className="profile-badge">BUILT-IN</span>}
      </div>;
    })}</div>
    <div className="profile-detail panel"><div className="panel-label">CURRENT WORKING PROFILE <span className="verified">{inputs.profileName}</span></div><div className="field-grid"><div><small>VELOCITY</small><b>{inputs.muzzleVelocityFps} fps</b></div><div><small>BALLISTIC COEFFICIENT</small><b>{inputs.ballisticCoefficient} G7</b></div><div><small>ZERO</small><b>{inputs.zeroRangeYd} yd</b></div><div><small>SIGHT HEIGHT</small><b>{inputs.sightHeightIn} in</b></div></div></div>
  </section>;
}

function Sessions({ sessions, onLoad, onClear, current, onSave }: { sessions: Session[]; onLoad: (session: Session) => void; onClear: () => void; current: WorkspaceData; onSave: () => void }) {
  const confirmClear = () => { if (window.confirm(`Delete all ${sessions.length} saved sessions? This cannot be undone.`)) onClear(); };
  return <section className="library-view"><div className="library-title"><div><p className="eyebrow">SESSION LOG</p><h1>Review &amp; saved sessions</h1><p className="subtle">Compare settings, preserve snapshots, and reopen saved inputs.</p></div>{sessions.length > 0 && <button className="secondary danger" onClick={confirmClear}>Clear all</button>}</div><SessionReview current={current} sessions={sessions} opticName={(id) => OPTIC_PRESETS.find((optic) => optic.id === id)?.name ?? id} appVersion={BUILD_VERSION} onSave={onSave}/><h2 className="saved-sessions-heading">Saved snapshots</h2><div className="session-list">{sessions.length === 0 ? <div className="empty-state"><span>◎</span><h2>No saved sessions</h2><p>Save a solution to preserve its complete input state here.</p></div> : sessions.map((session) => <button className="session-row" key={session.id} onClick={() => onLoad(session)}><span>{new Date(session.createdAt).toLocaleDateString()}<small>{new Date(session.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</small></span><b>{session.inputs.rangeYd} yd</b><span>{fmt(session.elevation, 1)} MIL elev</span><span>{fmt(Math.abs(session.windage), 1)} MIL wind</span><i>Load →</i></button>)}</div></section>;
}

export default function Home() {
  const [view, setView] = useState<View>('solver');
  const [theme, setTheme] = useState<Theme>('default');
  const [stored, setInputs] = useState<BallisticInputs>(defaultInputs);
  // windFromDeg is the source of truth whenever it is set: the clock position is derived from it
  // and the current azimuth, so the two can never drift apart. Editing the clock by hand clears it.
  const inputs = useMemo(() => stored.windFromDeg == null ? stored : { ...stored, windClock: clockFromBearing(stored.windFromDeg, stored.azimuthDeg) }, [stored]);
  const [opticId, setOpticId] = useState(OPTIC_PRESETS[0].id);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [userProfiles, setUserProfiles] = useState<Profile[]>([]);
  const [catalogue, setCatalogue] = useState<Bullet[]>([]);
  const [customBullets, setCustomBullets] = useState<Bullet[]>([]);
  const [toast, setToast] = useState('');
  const [updateReady, setUpdateReady] = useState(false);
  const [storageReady, setStorageReady] = useState(false);
  const [storageIssue, setStorageIssue] = useState('');
  const [loadFailed, setLoadFailed] = useState(false);
  const [recovery, setRecovery] = useState<WorkspaceBackup | null>(null);
  const workspace = useMemo<WorkspaceData>(() => ({ currentInputs: inputs, currentOpticId: opticId, profiles: userProfiles, customBullets, sessions, theme }), [inputs, opticId, userProfiles, customBullets, sessions, theme]);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const solution = useMemo(() => calculateBallistics(inputs), [inputs]);
  const flash = (message: string) => { setToast(message); if (toastTimer.current) clearTimeout(toastTimer.current); toastTimer.current = setTimeout(() => setToast(''), 2400); };
  useEffect(() => { queueMicrotask(() => {
    try {
      const raw = localStorage.getItem(WORKSPACE_KEY);
      const legacy = (key: string, fallback: unknown) => { const value = localStorage.getItem(key); return value === null ? fallback : JSON.parse(value); };
      const payload = raw ? JSON.parse(raw) : {
        product: 'ODIN Ballistics Lab', schemaVersion: 3, exportedAt: new Date().toISOString(),
        currentInputs: legacy('odin:inputs', defaultInputs), currentOpticId: localStorage.getItem('odin:optic') ?? OPTIC_PRESETS[0].id,
        profiles: legacy('odin:profiles', []), customBullets: legacy('odin:bullets', []), sessions: legacy('odin:sessions', []), theme: localStorage.getItem('odin:theme') ?? 'default',
      };
      const { data } = parseWorkspaceBackup(payload, defaultInputs, OPTIC_PRESETS.map((optic) => optic.id));
      setInputs(data.currentInputs); setOpticId(data.currentOpticId); setUserProfiles(data.profiles);
      setCustomBullets(data.customBullets); setSessions(data.sessions); setTheme(data.theme);
      const previous = localStorage.getItem(RECOVERY_KEY);
      if (previous) { try { setRecovery(parseWorkspaceBackup(JSON.parse(previous), defaultInputs, OPTIC_PRESETS.map((optic) => optic.id)).data); } catch {} }
    } catch {
      setLoadFailed(true); setStorageIssue('Saved data could not be loaded. It has not been overwritten. Use Backup & restore to recover from a file.');
    } finally { setStorageReady(true); }
  }); }, []);
  useEffect(() => {
    if (!storageReady || loadFailed) return;
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      try { writeWorkspace(localStorage, createWorkspaceBackup(workspace, BUILD_VERSION)); setStorageIssue(''); }
      catch { setStorageIssue('Changes are held in memory only. Device storage is unavailable or full. Download a backup before closing Odin.'); }
    });
    return () => { active = false; };
  }, [workspace, storageReady, loadFailed]);
  const persistWorkspace = (patch: Partial<WorkspaceData>) => {
    if (loadFailed) return false;
    try { writeWorkspace(localStorage, createWorkspaceBackup({ ...workspace, ...patch }, BUILD_VERSION)); return true; }
    catch { setStorageIssue('Changes are held in memory only. Download a backup before closing Odin.'); return false; }
  };
  useEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current); }, []);
  // Switching views kept the previous scroll offset, so the solver opened part-way down the page.
  useEffect(() => { window.scrollTo({ top: 0 }); }, [view]);
  /**
   * Installed on a phone, the app runs from cache and will happily keep running an old build
   * forever. Register, re-check whenever the app is brought to the foreground, and say so out
   * loud when a newer build takes over rather than leaving the shooter guessing.
   */
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const hadController = Boolean(navigator.serviceWorker.controller);
    const announce = () => { if (hadController) setUpdateReady(true); };
    const recheck = () => { navigator.serviceWorker.getRegistration().then((reg) => reg?.update()).catch(() => undefined); };
    navigator.serviceWorker.register(`${process.env.NEXT_PUBLIC_BASE_PATH ?? ''}/sw.js`, { scope: `${process.env.NEXT_PUBLIC_BASE_PATH ?? ''}/` }).then((reg) => {
      // Check immediately after registration so the first load on a stale PWA detects updates.
      reg.update().catch(() => undefined);
      // Then poll every 2 minutes — iOS PWA doesn't reliably fire focus/visibilitychange.
      const interval = setInterval(() => reg.update().catch(() => undefined), 2 * 60 * 1000);
      return () => clearInterval(interval);
    }).catch(() => undefined);
    navigator.serviceWorker.addEventListener('controllerchange', announce);
    window.addEventListener('focus', recheck);
    document.addEventListener('visibilitychange', recheck);
    return () => {
      navigator.serviceWorker.removeEventListener('controllerchange', announce);
      window.removeEventListener('focus', recheck);
      document.removeEventListener('visibilitychange', recheck);
    };
  }, []);
  // The catalogue is a static file rather than a bundled module so it can be swapped without a
  // rebuild. A failed fetch is not fatal: the picker simply shows whatever the user has added.
  useEffect(() => {
    let cancelled = false;
    fetch(`${process.env.NEXT_PUBLIC_BASE_PATH ?? ''}/bullets.json`)
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error(String(response.status)))))
      .then((data) => { if (!cancelled) setCatalogue(parseBullets(data)); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, []);
  useEffect(() => {
    if (theme === 'default') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.dataset.theme = theme;
  }, [theme]);
  const persistSessions = (next: Session[]) => { setSessions(next); return persistWorkspace({ sessions: next }); };
  const allProfiles = useMemo(() => [...BUILTIN_PROFILES, ...userProfiles], [userProfiles]);
  const persistProfiles = (next: Profile[]) => { setUserProfiles(next); return persistWorkspace({ profiles: next }); };
  const saveCurrentProfile = (name: string) => {
    const patch = profilePatchFrom(inputs, name);
    const next = [...userProfiles.filter((profile) => profile.patch.profileName.toLowerCase() !== name.toLowerCase()), { id: newId(), builtIn: false, patch }];
    setInputs((current) => ({ ...current, profileName: name }));
    flash(persistProfiles(next) ? `Saved “${name}”` : 'Profile held in memory — device storage unavailable');
  };
  const bullets = useMemo(() => mergeBullets(catalogue, customBullets), [catalogue, customBullets]);
  const persistBullets = (next: Bullet[]) => { setCustomBullets(next); return persistWorkspace({ customBullets: next }); };
  const pickBullet = (bullet: Bullet) => setInputs((current) => ({
    ...current,
    bulletName: bulletDisplayName(bullet),
    bulletWeightGr: bullet.weightGr,
    bulletDiameterIn: bullet.diameterIn,
    bulletLengthIn: bullet.lengthIn,
    ballisticCoefficient: bullet.bcG7,
  }));
  const saveCustomBullet = (manufacturer: string, model: string) => {
    const bullet: Bullet = { manufacturer, model, weightGr: inputs.bulletWeightGr, diameterIn: inputs.bulletDiameterIn, lengthIn: inputs.bulletLengthIn, bcG7: inputs.ballisticCoefficient, source: 'user entered', custom: true };
    const next = [...customBullets.filter((entry) => bulletKey(entry) !== bulletKey(bullet)), bullet];
    setInputs((current) => ({ ...current, bulletName: bulletDisplayName(bullet) }));
    flash(persistBullets(next) ? `Added ${bulletDisplayName(bullet)}` : 'Bullet held in memory — device storage unavailable');
  };
  const importBullets = (file: File) => {
    file.text()
      .then((text) => {
        const parsed = parseBullets(JSON.parse(text)).map((bullet) => ({ ...bullet, custom: true }));
        if (!parsed.length) { flash('No usable bullets in that file'); return; }
        flash(persistBullets(parsed) ? `Imported ${parsed.length} bullets` : 'Imported, but device storage is unavailable');
      })
      .catch(() => flash('Could not read that file as JSON'));
  };
  const exportBullets = () => downloadBlob(new Blob([JSON.stringify({ schemaVersion: 1, updated: new Date().toISOString().slice(0, 10), note: 'Exported from ODIN Ballistics Lab.', bullets }, null, 2)], { type: 'application/json' }), 'odin-bullets.json');
  const applySensorReading = useCallback((reading: SensorReading) => setInputs((current) => {
    const next = { ...current };
    if (reading.windMph !== undefined) next.windSpeedMph = Math.round(reading.windMph * 10) / 10;
    // A compass bearing is only a clock position once you know which way the rifle points.
    if (reading.windFromDeg !== undefined) next.windFromDeg = reading.windFromDeg;
    if (reading.temperatureF !== undefined) next.temperatureF = Math.round(reading.temperatureF * 10) / 10;
    if (reading.pressureInHg !== undefined) next.pressureIsStation = true;
    if (reading.pressureInHg !== undefined) next.stationPressureInHg = Math.round(reading.pressureInHg * 100) / 100;
    if (reading.humidityPct !== undefined) next.humidityPct = Math.round(reading.humidityPct);
    if (reading.powderTempF !== undefined) { next.powderTempF = Math.round(reading.powderTempF * 10) / 10; next.powderTempTracksAir = false; }
    return next;
  }), []);
  const link = useSensorLink(applySensorReading);
  const locationWeather = useLocationWeather((patch) => setInputs((current) => ({ ...current, ...patch })));
  const compass = useCompass((heading) => setInputs((current) => ({ ...current, azimuthDeg: heading })));
  const ha = useHorizontalAngle((patch) => setInputs((current) => ({ ...current, ...patch })));
  const rf = useRangefinder((rangeYd) => setInputs((current) => ({ ...current, rangeYd })));
  const [mapOpen, setMapOpen] = useState(false);
  const [mapApplied, setMapApplied] = useState({ note: '', rangeYd: 0 });
  // The note goes away once the distance is changed by any other means.
  const mapNote = mapApplied.rangeYd === inputs.rangeYd ? mapApplied.note : '';
  const deleteProfile = (id: string) => { persistProfiles(userProfiles.filter((profile) => profile.id !== id)); flash('Profile deleted'); };
  const applyProfile = (patch: ProfilePatch) => { setInputs((current) => ({ ...current, ...patch })); setView('solver'); flash(`Loaded “${patch.profileName}”`); };
  const saveSession = () => {
    if (sessions.length >= 10000) { flash('Snapshot limit reached. Download a backup before clearing old sessions.'); return; }
    const next = [{ id: newId(), createdAt: new Date().toISOString(), inputs, opticId, appVersion: BUILD_VERSION, elevation: solution.target.elevationMil, windage: solution.target.windageMil }, ...sessions];
    flash(persistSessions(next) ? 'Session saved on this device' : 'Session held in memory — device storage unavailable');
  };
  const loadSession = (session: Session) => { link.pause(); locationWeather.cancel(); compass.cancel(); setInputs({ ...defaultInputs, ...session.inputs }); if (session.opticId) setOpticId(session.opticId); setView('solver'); flash('Saved inputs restored'); };
  const downloadBackup = (saved?: WorkspaceBackup) => {
    const payload = saved ?? createWorkspaceBackup(workspace, BUILD_VERSION);
    downloadBlob(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }), `odin-${saved ? 'recovery' : 'backup'}-${new Date().toISOString().slice(0, 10)}.json`);
  };
  const restoreBackup = (data: WorkspaceBackup) => {
    const previous = createWorkspaceBackup(workspace, BUILD_VERSION);
    try {
      replaceWorkspace(localStorage, data, previous);
    } catch { throw new Error('Restore could not be saved. Your current workspace was kept. Free device storage and try again.'); }
    link.pause(); locationWeather.cancel(); compass.cancel();
    setRecovery(previous); setInputs(data.currentInputs); setOpticId(data.currentOpticId); setUserProfiles(data.profiles);
    setCustomBullets(data.customBullets); setSessions(data.sessions); setTheme(data.theme); setStorageIssue(''); setLoadFailed(false);
  };
  const cycleTheme = () => setTheme((t) => t === 'default' ? 'night' : t === 'night' ? 'day' : 'default');
  const themeLabel = theme === 'night' ? 'NIGHT' : theme === 'day' ? 'DAY' : 'SCOPE';
  return <main className="app-shell">
    <NightLayer night={theme === 'night'}/>
    <header className="topbar"><button className="brand" onClick={() => setView('solver')} aria-label="Open Odin solver"><OdinMark size={34}/><span>ODIN</span><small>Ballistics Lab</small></button><nav aria-label="Primary navigation">{(['solver','setup','card','profiles','sessions'] as View[]).map((item) => <button key={item} className={view === item ? 'nav-active' : ''} onClick={() => setView(item)}>{item[0].toUpperCase() + item.slice(1)}</button>)}</nav><DimControl/><button className="backup-button theme-toggle" onClick={cycleTheme} title="Cycle display theme">{themeLabel}</button><button className="backup-button data-toggle" onClick={() => setView('backup')}>Backup &amp; restore</button><div className="top-actions"><span className="sync-dot"/> Offline ready <span className="unit-chip">IMPERIAL</span></div></header>
    {storageIssue && <div className="storage-notice" role="alert">{storageIssue}<button className="secondary" onClick={() => setView('backup')}>Backup &amp; restore</button></div>}
    {!storageReady ? <p className="storage-loading" role="status">Loading your saved workspace…</p> : <>
    {(view === 'solver' || view === 'setup' || view === 'card') && <Workspace view={view} inputs={inputs} setInputs={setInputs} solution={solution} onSave={saveSession} opticId={opticId} setOpticId={setOpticId} bulletProps={{ inputs, bullets, onPick: pickBullet, onSaveCustom: saveCustomBullet, onImport: importBullets, onExport: exportBullets }} link={link} locationWeather={locationWeather} compass={compass} ha={ha} rf={rf} onMapOpen={() => setMapOpen(true)} mapNote={mapNote} onProfilesOpen={() => setView('profiles')}/>}
    {view === 'profiles' && <Profiles inputs={inputs} profiles={allProfiles} onApply={applyProfile} onSaveCurrent={saveCurrentProfile} onDelete={deleteProfile}/>}
    {view === 'sessions' && <Sessions sessions={sessions} onLoad={loadSession} onClear={() => persistSessions([])} current={workspace} onSave={saveSession}/>}
    {view === 'backup' && <BackupManager current={workspace} defaults={defaultInputs} opticIds={OPTIC_PRESETS.map((optic) => optic.id)} recovery={recovery} onDownload={downloadBackup} onRestore={restoreBackup}/>}
    </>}
    {mapOpen && <MapRange onClose={() => setMapOpen(false)} onApply={(patch, note, aim) => { setInputs((current) => ({ ...current, ...patch })); setMapApplied({ note, rangeYd: patch.rangeYd }); setMapOpen(false); if (aim) ha.openAngle(); else flash(note); }}/>}
    <footer><span>ODIN Engine · build {process.env.NEXT_PUBLIC_BUILD_STAMP ?? 'dev'}{link.live ? ' · sensor link live' : ''}</span><span>Model and inputs are always visible. No hidden corrections.</span></footer>
    {updateReady && <div className="toast update-toast" role="status">A newer build is installed. <button onClick={() => window.location.reload()}>Reload</button></div>}{toast && <div className="toast" role="status">✓ {toast}</div>}
  </main>;
}
