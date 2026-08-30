'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { BallisticInputs, BallisticSolution, calculateBallistics, defaultInputs } from './lib/ballistics';

type View = 'solver' | 'profiles' | 'sessions';
type ReticleMode = 'hold' | 'dial';
type TargetStyle = 'steel' | 'paper';
type Session = { id: string; createdAt: string; inputs: BallisticInputs; elevation: number; windage: number };

const fmt = (value: number, digits = 0) => value.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits });

function NumberInput({ label, value, unit, step = 1, min, max, onChange }: { label: string; value: number; unit: string; step?: number; min?: number; max?: number; onChange: (value: number) => void }) {
  return <label className="number-field"><span>{label}</span><span className="number-control"><input aria-label={`${label} in ${unit}`} type="number" value={value} step={step} min={min} max={max} onChange={(event) => onChange(Number(event.target.value))}/><small>{unit}</small></span></label>;
}

function TrajectoryCanvas({ solution, targetRange }: { solution: BallisticSolution; targetRange: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const box = canvas.getBoundingClientRect();
    const ratio = window.devicePixelRatio || 1;
    canvas.width = box.width * ratio; canvas.height = box.height * ratio;
    const ctx = canvas.getContext('2d'); if (!ctx) return;
    ctx.scale(ratio, ratio);
    const w = box.width, h = box.height, pad = 18;
    const points = solution.trajectory.filter((point) => point.rangeYd <= Math.max(targetRange, 1000));
    const paths = points.map((point) => point.pathIn);
    const min = Math.min(...paths), max = Math.max(...paths, 1);
    ctx.strokeStyle = 'rgba(106, 141, 128, .18)'; ctx.lineWidth = 1;
    for (let x = pad; x <= w - pad; x += (w - pad * 2) / 5) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h - pad); ctx.stroke(); }
    for (let y = 12; y <= h - pad; y += (h - pad) / 4) { ctx.beginPath(); ctx.moveTo(pad, y); ctx.lineTo(w - pad, y); ctx.stroke(); }
    const gradient = ctx.createLinearGradient(0, 0, w, 0); gradient.addColorStop(0, '#9df5b7'); gradient.addColorStop(1, '#ffad66');
    ctx.strokeStyle = gradient; ctx.lineWidth = 2.5; ctx.shadowColor = 'rgba(157,245,183,.35)'; ctx.shadowBlur = 8; ctx.beginPath();
    points.forEach((point, index) => { const x = pad + point.rangeYd / Math.max(targetRange, 1000) * (w - pad * 2); const y = 12 + (max - point.pathIn) / Math.max(1, max - min) * (h - pad - 16); if (index) ctx.lineTo(x, y); else ctx.moveTo(x, y); }); ctx.stroke();
    const target = solution.target; const tx = pad + target.rangeYd / Math.max(targetRange, 1000) * (w - pad * 2); const ty = 12 + (max - target.pathIn) / Math.max(1, max - min) * (h - pad - 16);
    ctx.shadowBlur = 0; ctx.fillStyle = '#ffad66'; ctx.beginPath(); ctx.arc(tx, ty, 4.5, 0, Math.PI * 2); ctx.fill();
  }, [solution, targetRange]);
  return <canvas className="trajectory-canvas" ref={ref} aria-label="Calculated trajectory plot"/>;
}

function ReticleCanvas({ solution, mode, targetStyle, magnification, targetSizeIn, dispersionMoa }: { solution: BallisticSolution; mode: ReticleMode; targetStyle: TargetStyle; magnification: number; targetSizeIn: number; dispersionMoa: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current; if (!canvas) return;
    const box = canvas.getBoundingClientRect(); const ratio = window.devicePixelRatio || 1;
    canvas.width = box.width * ratio; canvas.height = box.height * ratio;
    const ctx = canvas.getContext('2d'); if (!ctx) return; ctx.scale(ratio, ratio);
    const w = box.width, h = box.height, cx = w / 2, cy = h / 2, radius = Math.min(w, h) * .475;
    ctx.fillStyle = '#030806'; ctx.fillRect(0, 0, w, h); ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, radius, 0, Math.PI * 2); ctx.clip();
    const sky = ctx.createLinearGradient(0, 0, 0, h); sky.addColorStop(0, '#47655d'); sky.addColorStop(.48, '#a2a28d'); sky.addColorStop(1, '#26372d'); ctx.fillStyle = sky; ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#33463c'; ctx.beginPath(); ctx.moveTo(0, h * .56); ctx.lineTo(w * .18, h * .37); ctx.lineTo(w * .38, h * .53); ctx.lineTo(w * .62, h * .31); ctx.lineTo(w, h * .57); ctx.lineTo(w, h); ctx.lineTo(0, h); ctx.fill();
    ctx.fillStyle = '#1b2c24'; ctx.fillRect(0, h * .66, w, h * .34);
    const visibleMilRadius = 10 * (12 / magnification); const milPx = radius / visibleMilRadius;
    const cueElevation = mode === 'hold' ? solution.target.elevationMil : 0; const cueWindage = mode === 'hold' ? solution.target.windageMil : 0;
    const rawX = cx + cueWindage * milPx; const rawY = cy + cueElevation * milPx; const rawDistance = Math.hypot(rawX - cx, rawY - cy); const cueLimited = rawDistance > radius - 28; const angle = Math.atan2(rawY - cy, rawX - cx); const distance = Math.min(rawDistance, radius - 28); const tx = cx + Math.cos(angle) * distance; const ty = cy + Math.sin(angle) * distance;
    const targetMil = targetSizeIn / Math.max(1, solution.target.rangeYd * 36) * 1000; const targetRadius = Math.max(7, targetMil * milPx / 2);
    if (targetStyle === 'steel') {
      ctx.strokeStyle = '#101915'; ctx.lineWidth = 4; ctx.beginPath(); ctx.moveTo(tx, ty + targetRadius); ctx.lineTo(tx, Math.min(h, ty + targetRadius + 58)); ctx.stroke(); ctx.fillStyle = '#d8d1b8'; ctx.strokeStyle = '#282d27'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(tx, ty, targetRadius, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    } else {
      const side = targetRadius * 2.3; ctx.fillStyle = '#d8d1b8'; ctx.strokeStyle = '#282d27'; ctx.lineWidth = 2; ctx.fillRect(tx - side / 2, ty - side / 2, side, side); ctx.strokeRect(tx - side / 2, ty - side / 2, side, side); ctx.beginPath(); ctx.arc(tx, ty, targetRadius * .7, 0, Math.PI * 2); ctx.stroke(); ctx.beginPath(); ctx.arc(tx, ty, targetRadius * .32, 0, Math.PI * 2); ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(5,10,8,.82)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(cx - radius, cy); ctx.lineTo(cx - 12, cy); ctx.moveTo(cx + 12, cy); ctx.lineTo(cx + radius, cy); ctx.moveTo(cx, cy - radius); ctx.lineTo(cx, cy - 12); ctx.moveTo(cx, cy + 12); ctx.lineTo(cx, cy + radius); ctx.stroke();
    const tickLimit = Math.ceil(visibleMilRadius); for (let i = -tickLimit; i <= tickLimit; i++) { if (!i) continue; const size = i % 5 === 0 ? 9 : 5; ctx.beginPath(); ctx.moveTo(cx + i * milPx, cy - size); ctx.lineTo(cx + i * milPx, cy + size); ctx.moveTo(cx - size, cy + i * milPx); ctx.lineTo(cx + size, cy + i * milPx); ctx.stroke(); }
    const dispersionPx = Math.max(8, dispersionMoa * .2909 * milPx); ctx.fillStyle = 'rgba(255,75,54,.08)'; ctx.strokeStyle = 'rgba(255,115,90,.45)'; ctx.setLineDash([3, 4]); ctx.beginPath(); ctx.arc(tx, ty, dispersionPx, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(255,64,50,.98)'; ctx.shadowColor = '#ff493b'; ctx.shadowBlur = 15; ctx.beginPath(); ctx.arc(tx, ty, 5, 0, Math.PI * 2); ctx.fill(); ctx.shadowBlur = 0; ctx.strokeStyle = 'rgba(255,100,82,.6)'; ctx.beginPath(); ctx.arc(tx, ty, 11, 0, Math.PI * 2); ctx.stroke();
    if (cueLimited) { ctx.fillStyle = '#ffbd78'; ctx.font = '700 9px Arial'; ctx.textAlign = 'center'; ctx.fillText('HOLD OUTSIDE VIEW', tx, Math.max(18, ty - 20)); }
    ctx.restore();
    const vignette = ctx.createRadialGradient(cx, cy, radius * .72, cx, cy, radius); vignette.addColorStop(0, 'rgba(0,0,0,0)'); vignette.addColorStop(1, 'rgba(0,0,0,.95)'); ctx.fillStyle = vignette; ctx.beginPath(); ctx.arc(cx, cy, radius, 0, Math.PI * 2); ctx.fill(); ctx.strokeStyle = '#315047'; ctx.lineWidth = 2; ctx.stroke();
  }, [solution, mode, targetStyle, magnification, targetSizeIn, dispersionMoa]);
  return <canvas ref={ref} className="reticle-canvas" aria-label="Simulated scope reticle showing calculated target placement"/>;
}

function Solver({ inputs, setInputs, solution, onSave }: { inputs: BallisticInputs; setInputs: React.Dispatch<React.SetStateAction<BallisticInputs>>; solution: BallisticSolution; onSave: () => void }) {
  const [reticleMode, setReticleMode] = useState<ReticleMode>('hold');
  const [targetStyle, setTargetStyle] = useState<TargetStyle>('steel');
  const [magnification, setMagnification] = useState(12);
  const [targetSizeIn, setTargetSizeIn] = useState(18);
  const [dispersionMoa, setDispersionMoa] = useState(1);
  const set = (key: keyof BallisticInputs, value: number) => setInputs((current) => ({ ...current, [key]: Number.isFinite(value) ? value : 0 }));
  const exportCsv = () => {
    const header = 'range_yd,elevation_mil,windage_mil,velocity_fps,energy_ft_lb,time_sec,path_in';
    const lines = solution.table.map((p) => [p.rangeYd, p.elevationMil.toFixed(2), p.windageMil.toFixed(2), p.velocityFps.toFixed(0), p.energyFtLb.toFixed(0), p.timeSec.toFixed(3), p.pathIn.toFixed(1)].join(','));
    const url = URL.createObjectURL(new Blob([[header, ...lines].join('\n')], { type: 'text/csv' }));
    const link = document.createElement('a'); link.href = url; link.download = `odin-range-card-${inputs.rangeYd}yd.csv`; link.click(); URL.revokeObjectURL(url);
  };
  return <>
    <section className="workspace-heading">
      <div><p className="eyebrow">LIVE SOLUTION</p><h1>Long-range solution</h1><p className="subtle">Atlas · 6.5 Creedmoor · 140 gr · G7 profile</p></div>
      <div className="heading-actions"><button className="secondary" onClick={onSave}>Save session</button><button className="primary" onClick={() => document.querySelector('.solution-values')?.scrollIntoView({ behavior: 'smooth' })}>View solution</button></div>
    </section>
    <div className="workspace">
      <aside className="input-column">
        <section className="panel profile-card"><div className="panel-label">ACTIVE PROFILE <span className="verified">INPUT CHECK</span></div><h2>Atlas / 6.5 CM</h2><div className="profile-meta"><span>{inputs.bulletWeightGr} gr Hybrid</span><span>{fmt(inputs.muzzleVelocityFps)} fps</span><span>{inputs.sightHeightIn.toFixed(2)} in sight</span></div></section>
        <section className="panel"><div className="panel-label">TARGET</div><label className="range-label">Range <span><b>{inputs.rangeYd}</b> yd</span></label><input aria-label="Target range in yards" type="range" min="100" max="1500" step="25" value={inputs.rangeYd} onChange={(event) => set('rangeYd', Number(event.target.value))}/><div className="field-grid"><NumberInput label="Incline" value={inputs.inclineDeg} unit="deg" min={-60} max={60} onChange={(v) => set('inclineDeg', v)}/><NumberInput label="Wind clock" value={inputs.windClock} unit="o’clock" min={0} max={12} step={0.5} onChange={(v) => set('windClock', v)}/></div></section>
        <section className="panel"><div className="panel-label">ENVIRONMENT <span className="fresh">MANUAL</span></div><div className="field-grid environment-fields"><NumberInput label="Altitude" value={inputs.altitudeFt} unit="ft" onChange={(v) => set('altitudeFt', v)}/><NumberInput label="Pressure" value={inputs.stationPressureInHg} unit="inHg" step={0.01} onChange={(v) => set('stationPressureInHg', v)}/><NumberInput label="Temperature" value={inputs.temperatureF} unit="°F" onChange={(v) => set('temperatureF', v)}/><NumberInput label="Humidity" value={inputs.humidityPct} unit="%" min={0} max={100} onChange={(v) => set('humidityPct', v)}/></div><p className="density-note">Air density: {fmt(solution.densityRatio * 100, 1)}% of ICAO sea-level reference</p></section>
        <section className="panel"><div className="panel-label">WIND</div><div className="wind-editor"><div className="wind-arrow" style={{transform:`rotate(${inputs.windClock * 30 - 90}deg)`}}>→</div><NumberInput label="Speed" value={inputs.windSpeedMph} unit="mph" min={0} onChange={(v) => set('windSpeedMph', v)}/></div></section>
        <section className="panel"><div className="panel-label">PROJECTILE & OPTIC</div><div className="field-grid environment-fields"><NumberInput label="Muzzle velocity" value={inputs.muzzleVelocityFps} unit="fps" onChange={(v) => set('muzzleVelocityFps', v)}/><NumberInput label="G7 BC" value={inputs.ballisticCoefficient} unit="G7" step={0.001} onChange={(v) => set('ballisticCoefficient', v)}/><NumberInput label="Bullet weight" value={inputs.bulletWeightGr} unit="gr" onChange={(v) => set('bulletWeightGr', v)}/><NumberInput label="Zero range" value={inputs.zeroRangeYd} unit="yd" onChange={(v) => set('zeroRangeYd', v)}/><NumberInput label="Sight height" value={inputs.sightHeightIn} unit="in" step={0.05} onChange={(v) => set('sightHeightIn', v)}/></div></section>
      </aside>
      <section className="solution-column">
        <section className="panel reticle-panel"><div className="reticle-copy"><p className="eyebrow">SIMULATED RETICLE · {reticleMode.toUpperCase()} MODE</p><h2>{reticleMode === 'hold' ? 'Place the target on the illuminated cue.' : 'Dial the solution, then center the target.'}</h2><p>{reticleMode === 'hold' ? 'The center crosshair stays fixed. The red cue moves with the calculated elevation and wind hold.' : 'The illuminated cue returns to center while the required turret corrections remain visible below.'}</p><div className="segmented" aria-label="Reticle mode"><button className={reticleMode === 'hold' ? 'selected' : ''} onClick={() => setReticleMode('hold')}>Hold</button><button className={reticleMode === 'dial' ? 'selected' : ''} onClick={() => setReticleMode('dial')}>Dial</button></div><div className="reticle-readout"><span><small>{reticleMode === 'dial' ? 'DIAL ELEVATION' : 'VERTICAL HOLD'}</small><b>{fmt(solution.target.elevationMil, 1)} MIL ↑</b></span><span><small>{reticleMode === 'dial' ? 'DIAL WINDAGE' : 'WIND HOLD'}</small><b>{fmt(Math.abs(solution.target.windageMil), 1)} MIL {solution.target.windageMil >= 0 ? '→' : '←'}</b></span></div><details className="reticle-settings"><summary>Display setup</summary><div className="setting-row"><span>Target</span><div className="mini-buttons"><button className={targetStyle === 'steel' ? 'selected' : ''} onClick={() => setTargetStyle('steel')}>Steel</button><button className={targetStyle === 'paper' ? 'selected' : ''} onClick={() => setTargetStyle('paper')}>Paper</button></div></div><label>Magnification <b>{magnification}×</b><input type="range" min="4" max="24" step="1" value={magnification} onChange={(event) => setMagnification(Number(event.target.value))}/></label><div className="setting-pair"><NumberInput label="Target size" value={targetSizeIn} unit="in" min={4} max={48} onChange={setTargetSizeIn}/><NumberInput label="Precision ring" value={dispersionMoa} unit="MOA" min={0.1} max={5} step={0.1} onChange={setDispersionMoa}/></div></details></div><div className="scope-stage"><ReticleCanvas solution={solution} mode={reticleMode} targetStyle={targetStyle} magnification={magnification} targetSizeIn={targetSizeIn} dispersionMoa={dispersionMoa}/><div className="scope-hud"><span>{magnification}× · FFP</span><span>{targetSizeIn} IN {targetStyle.toUpperCase()}</span><span>{inputs.rangeYd} YD</span></div><span className="scope-caption">SIMULATION · NOT OPTIC-CALIBRATED</span></div></section>
        <div className="hero-solution panel">
          <div className="hero-top"><div><p className="eyebrow">FIRING SOLUTION · {inputs.rangeYd} YD</p><div className="solution-values"><div><strong>{fmt(solution.target.elevationMil, 1)}</strong><span>MIL<br/><small>ELEVATION</small></span></div><div className="divider"/><div><strong>{fmt(Math.abs(solution.target.windageMil), 1)}</strong><span>MIL <i>{solution.target.windageMil >= 0 ? 'R' : 'L'}</i><br/><small>WINDAGE</small></span></div></div></div><div className="confidence"><span>{solution.confidence}%</span><small>INPUT SCORE</small></div></div>
          <div className="chart"><TrajectoryCanvas solution={solution} targetRange={inputs.rangeYd}/><div className="chart-labels"><span>0</span><span>{Math.round(Math.max(inputs.rangeYd, 1000) * .25)}</span><span>{Math.round(Math.max(inputs.rangeYd, 1000) * .5)}</span><span>{Math.round(Math.max(inputs.rangeYd, 1000) * .75)}</span><span>{Math.max(inputs.rangeYd, 1000)} yd</span></div></div>
          <div className="impact-strip"><div><small>IMPACT VELOCITY</small><b>{fmt(solution.target.velocityFps)} <span>fps</span></b></div><div><small>IMPACT ENERGY</small><b>{fmt(solution.target.energyFtLb)} <span>ft-lb</span></b></div><div><small>TIME OF FLIGHT</small><b>{fmt(solution.target.timeSec, 2)} <span>sec</span></b></div><div><small>MAX ORDINATE</small><b>{fmt(solution.maxOrdinateFt, 2)} <span>ft</span></b></div></div>
        </div>
        {solution.warnings.length > 0 && <section className="warning-panel" role="status"><b>Review inputs</b>{solution.warnings.map((warning) => <span key={warning}>{warning}</span>)}</section>}
        <section className="panel data-table-panel"><div className="table-heading"><div><h2>Range card</h2><p>Computed from current inputs · MIL</p></div><button className="secondary" onClick={exportCsv}>Export CSV</button></div><div className="data-table"><div className="tr th"><span>RANGE</span><span>ELEV</span><span>WIND</span><span>VELOCITY</span><span>ENERGY</span></div>{solution.table.map((row) => <div className={`tr ${row.rangeYd === inputs.rangeYd ? 'target-row' : ''}`} key={row.rangeYd}><b>{row.rangeYd} <small>yd</small></b><span>{fmt(row.elevationMil, 1)}</span><span>{fmt(Math.abs(row.windageMil), 1)} {row.windageMil >= 0 ? 'R' : 'L'}</span><span>{fmt(row.velocityFps)}</span><span>{fmt(row.energyFtLb)}</span></div>)}</div></section>
        <section className="method-panel"><div><b>Transparent model</b><span>{solution.model}</span></div><p>This build is an engineering preview. Confirm inputs and independently validate outputs before any field use.</p></section>
      </section>
    </div>
  </>;
}

function Profiles({ inputs, setInputs, goSolver }: { inputs: BallisticInputs; setInputs: React.Dispatch<React.SetStateAction<BallisticInputs>>; goSolver: () => void }) {
  const presets = [
    { name: 'Atlas / 6.5 CM', detail: '140 gr · G7 0.326 · 2,720 fps', patch: defaultInputs },
    { name: 'Ridge / .308', detail: '175 gr · G7 0.243 · 2,600 fps', patch: { ...defaultInputs, muzzleVelocityFps: 2600, ballisticCoefficient: .243, bulletWeightGr: 175 } },
    { name: 'Valkyrie / .300 PRC', detail: '225 gr · G7 0.391 · 2,850 fps', patch: { ...defaultInputs, muzzleVelocityFps: 2850, ballisticCoefficient: .391, bulletWeightGr: 225 } },
  ];
  return <section className="library-view"><p className="eyebrow">PROFILE LIBRARY</p><h1>Known equipment, clean inputs.</h1><p className="subtle">Profiles are stored only on this device in this initial release.</p><div className="profile-library">{presets.map((profile, index) => <button key={profile.name} className="library-card" onClick={() => { setInputs(profile.patch); goSolver(); }}><span className="profile-index">0{index + 1}</span><div><b>{profile.name}</b><small>{profile.detail}</small></div><span>Use profile →</span></button>)}</div><div className="profile-detail panel"><div className="panel-label">CURRENT WORKING PROFILE</div><div className="field-grid"><div><small>VELOCITY</small><b>{inputs.muzzleVelocityFps} fps</b></div><div><small>BALLISTIC COEFFICIENT</small><b>{inputs.ballisticCoefficient} G7</b></div><div><small>ZERO</small><b>{inputs.zeroRangeYd} yd</b></div><div><small>SIGHT HEIGHT</small><b>{inputs.sightHeightIn} in</b></div></div></div></section>;
}

function Sessions({ sessions, onLoad, onClear }: { sessions: Session[]; onLoad: (session: Session) => void; onClear: () => void }) {
  return <section className="library-view"><div className="library-title"><div><p className="eyebrow">SESSION LOG</p><h1>Reproducible by design.</h1><p className="subtle">Each saved result preserves the exact inputs used to calculate it.</p></div>{sessions.length > 0 && <button className="secondary danger" onClick={onClear}>Clear all</button>}</div><div className="session-list">{sessions.length === 0 ? <div className="empty-state"><span>◎</span><h2>No saved sessions</h2><p>Save a solution to preserve its complete input state here.</p></div> : sessions.map((session) => <button className="session-row" key={session.id} onClick={() => onLoad(session)}><span>{new Date(session.createdAt).toLocaleDateString()}<small>{new Date(session.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</small></span><b>{session.inputs.rangeYd} yd</b><span>{fmt(session.elevation, 1)} MIL elev</span><span>{fmt(Math.abs(session.windage), 1)} MIL wind</span><i>Load →</i></button>)}</div></section>;
}

export default function Home() {
  const [view, setView] = useState<View>('solver');
  const [inputs, setInputs] = useState<BallisticInputs>(defaultInputs);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [toast, setToast] = useState('');
  const storageReady = useRef(false);
  const solution = useMemo(() => calculateBallistics(inputs), [inputs]);
  useEffect(() => { queueMicrotask(() => { try { const stored = localStorage.getItem('odin:sessions'); if (stored) setSessions(JSON.parse(stored)); const savedInputs = localStorage.getItem('odin:inputs'); if (savedInputs) setInputs(JSON.parse(savedInputs)); } catch {} finally { storageReady.current = true; } }); }, []);
  useEffect(() => { if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => undefined); }, []);
  useEffect(() => { if (storageReady.current) localStorage.setItem('odin:inputs', JSON.stringify(inputs)); }, [inputs]);
  const persistSessions = (next: Session[]) => { setSessions(next); localStorage.setItem('odin:sessions', JSON.stringify(next)); };
  const saveSession = () => { const next = [{ id: crypto.randomUUID(), createdAt: new Date().toISOString(), inputs, elevation: solution.target.elevationMil, windage: solution.target.windageMil }, ...sessions].slice(0, 30); persistSessions(next); setToast('Session saved on this device'); setTimeout(() => setToast(''), 2400); };
  const loadSession = (session: Session) => { setInputs(session.inputs); setView('solver'); setToast('Saved inputs restored'); setTimeout(() => setToast(''), 2400); };
  return <main className="app-shell">
    <header className="topbar"><button className="brand" onClick={() => setView('solver')} aria-label="Open Odin solver"><span className="brand-mark">O</span><span>ODIN</span><small>Ballistics Lab</small></button><nav aria-label="Primary navigation">{(['solver','profiles','sessions'] as View[]).map((item) => <button key={item} className={view === item ? 'nav-active' : ''} onClick={() => setView(item)}>{item[0].toUpperCase() + item.slice(1)}</button>)}</nav><div className="top-actions"><span className="sync-dot"/> Offline ready <span className="unit-chip">IMPERIAL</span></div></header>
    {view === 'solver' && <Solver inputs={inputs} setInputs={setInputs} solution={solution} onSave={saveSession}/>} {view === 'profiles' && <Profiles inputs={inputs} setInputs={setInputs} goSolver={() => setView('solver')}/>} {view === 'sessions' && <Sessions sessions={sessions} onLoad={loadSession} onClear={() => persistSessions([])}/>} 
    <footer><span>ODIN Engine v0.1 · Local-first preview</span><span>Model and inputs are always visible. No hidden corrections.</span></footer>{toast && <div className="toast" role="status">✓ {toast}</div>}
  </main>;
}
