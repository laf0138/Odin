'use client';

import { useRef, useState } from 'react';
import type { BallisticInputs } from './lib/ballistics';
import { changedSettings, MAX_BACKUP_BYTES, parseWorkspaceBackup, settingLabel, settingValue } from './lib/workspace-data';
import type { Session, WorkspaceBackup, WorkspaceData } from './lib/workspace-data';

export function SessionReview({ current, sessions, opticName, appVersion, onSave }: { current: WorkspaceData; sessions: Session[]; opticName: (id: string) => string; appVersion: string; onSave: () => void }) {
  const [selectedId, setSelectedId] = useState('');
  const saved = sessions.find((session) => session.id === selectedId) ?? sessions[0];
  const changes = saved ? changedSettings(current.currentInputs, saved.inputs) : [];
  const scopeChanged = saved && saved.opticId !== current.currentOpticId;
  const entries = Object.entries(current.currentInputs) as [keyof BallisticInputs, unknown][];
  return <section className="panel session-review" aria-labelledby="session-review-heading">
    <div className="data-section-heading"><div><p className="eyebrow">CURRENT WORKSPACE</p><h2 id="session-review-heading">Session Review</h2></div><button className="primary" onClick={onSave}>Save snapshot</button></div>
    <p className="data-intro">Review your current settings and see what changed from a saved snapshot.</p>
    <dl className="data-summary"><div><dt>Profile name</dt><dd>{current.currentInputs.profileName}</dd></div><div><dt>Scope preset</dt><dd>{opticName(current.currentOpticId)}</dd></div><div><dt>App build</dt><dd>{appVersion}</dd></div><div><dt>Input sources</dt><dd>Not recorded per field</dd></div></dl>
    <p className="data-note">Values may be defaults, manually entered, or updated by connected services. Earlier sessions did not record their source or age; they are not labeled as verified measurements.</p>
    {saved ? <>
      <label className="data-select">Compare with saved snapshot<select value={saved.id} onChange={(event) => setSelectedId(event.target.value)}>{sessions.map((session) => <option key={session.id} value={session.id}>{new Date(session.createdAt).toLocaleString()} · {session.inputs.profileName}</option>)}</select></label>
      <p className="data-note">Saved app build: {saved.appVersion ?? 'Not recorded'} · {changes.length + (scopeChanged ? 1 : 0)} changed {changes.length + (scopeChanged ? 1 : 0) === 1 ? 'setting' : 'settings'}</p>
      {changes.length || scopeChanged ? <div className="review-table" role="region" aria-label="Changes from saved snapshot" tabIndex={0}><table><thead><tr><th>Setting</th><th>Saved</th><th>Current</th></tr></thead><tbody>{changes.map((key) => <tr key={key}><th scope="row">{settingLabel(key)}</th><td>{settingValue(saved.inputs[key])}</td><td>{settingValue(current.currentInputs[key])}</td></tr>)}{scopeChanged && <tr><th scope="row">Scope preset</th><td>{saved.opticId ? opticName(saved.opticId) : 'Not recorded'}</td><td>{opticName(current.currentOpticId)}</td></tr>}</tbody></table></div> : <p className="data-success" role="status">Current settings match this snapshot.</p>}
    </> : <p className="data-note">No saved snapshot to compare yet. Save one to establish a reference.</p>}
    <details className="data-details"><summary>All current settings ({entries.length})</summary><dl className="data-summary">{entries.map(([key, value]) => <div key={key}><dt>{settingLabel(key)}</dt><dd>{settingValue(value)}</dd></div>)}</dl></details>
  </section>;
}

export function BackupManager({ current, defaults, opticIds, recovery, onDownload, onRestore }: { current: WorkspaceData; defaults: BallisticInputs; opticIds: string[]; recovery: WorkspaceBackup | null; onDownload: (data?: WorkspaceBackup) => void; onRestore: (data: WorkspaceBackup) => void }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const requestId = useRef(0);
  const [preview, setPreview] = useState<ReturnType<typeof parseWorkspaceBackup> | null>(null);
  const [fileName, setFileName] = useState('');
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [restored, setRestored] = useState(false);
  const readFile = async (file: File) => {
    const id = ++requestId.current;
    setPreview(null); setConfirmed(false); setRestored(false); setError(''); setFileName(file.name); setReading(true);
    try {
      if (file.size > MAX_BACKUP_BYTES) throw new Error('This file exceeds the 10 MB backup limit.');
      const raw: unknown = JSON.parse(await file.text());
      if (id !== requestId.current) return;
      setPreview(parseWorkspaceBackup(raw, defaults, opticIds, current.theme));
    } catch (cause) {
      if (id === requestId.current) setError(cause instanceof SyntaxError ? 'This file is not valid JSON. Choose an Odin backup file.' : cause instanceof Error ? cause.message : 'Could not read this backup.');
    } finally { if (id === requestId.current) setReading(false); }
  };
  const restore = () => {
    if (!preview || !confirmed) return;
    try { onRestore(preview.data); setPreview(null); setConfirmed(false); setError(''); setRestored(true); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Restore failed. Your current workspace was kept.'); }
  };
  return <section className="library-view backup-view"><div className="library-title"><div><p className="eyebrow">YOUR DATA</p><h1>Backup &amp; restore</h1><p className="subtle">Move your workspace between devices or recover it from a saved file.</p></div></div>
    <section className="panel"><h2>Download a complete backup</h2><p className="data-intro">Includes current settings, scope preset, display theme, {current.profiles.length} custom profiles, {current.customBullets.length} custom library entries, and {current.sessions.length} saved sessions. The built-in catalogue and profiles come with Odin.</p><button className="primary" onClick={() => onDownload()}>Download backup</button></section>
    <section className="panel"><h2>Restore from a file</h2><p className="data-intro">The file is checked on this device before anything changes. Restoration replaces the current workspace; it does not merge lists. Live sensor updates will be paused.</p><button className="secondary" onClick={() => fileRef.current?.click()} disabled={reading}>{reading ? 'Checking file…' : 'Choose Odin backup…'}</button><input className="file-input" ref={fileRef} type="file" accept="application/json,.json" aria-label="Choose Odin backup file" onChange={(event) => { const file = event.target.files?.[0]; if (file) void readFile(file); event.target.value = ''; }}/>
      {error && <p className="data-error" role="alert">{error}</p>}
      {restored && <p className="data-success" role="status">Backup restored and saved on this device. Your previous workspace is available below.</p>}
      {preview && <div className="restore-preview" aria-label="Backup preview"><h3>Preview: {fileName}</h3><p className="data-note">Exported {new Date(preview.data.exportedAt).toLocaleString()} · App build: {preview.data.appVersion ?? 'Not recorded'}</p><table><caption>Workspace replacement</caption><thead><tr><th>Included data</th><th>On this device</th><th>In backup</th></tr></thead><tbody><tr><th scope="row">Profile name</th><td>{current.currentInputs.profileName}</td><td>{preview.data.currentInputs.profileName}</td></tr><tr><th scope="row">Custom profiles</th><td>{current.profiles.length}</td><td>{preview.data.profiles.length}</td></tr><tr><th scope="row">Custom library entries</th><td>{current.customBullets.length}</td><td>{preview.data.customBullets.length}</td></tr><tr><th scope="row">Saved sessions</th><td>{current.sessions.length}</td><td>{preview.data.sessions.length}</td></tr><tr><th scope="row">Display theme</th><td>{current.theme}</td><td>{preview.data.theme}</td></tr></tbody></table>
        {preview.notices.length > 0 && <details className="data-details"><summary>Compatibility notes ({preview.notices.length})</summary><ul>{preview.notices.slice(0, 30).map((notice, i) => <li key={i}>{notice}</li>)}</ul>{preview.notices.length > 30 && <p>Additional notes omitted.</p>}</details>}
        <label className="restore-confirm"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)}/>I understand that this replaces my current settings and saved lists.</label><p className="data-note">Odin saves a recovery copy of your previous workspace before replacing it. Downloading your own backup first is also recommended.</p><div className="data-actions"><button className="primary" disabled={!confirmed} onClick={restore}>Restore this backup</button><button className="secondary" onClick={() => { requestId.current++; setPreview(null); setConfirmed(false); }}>Cancel</button></div>
      </div>}
    </section>
    {recovery && <section className="panel"><h2>Previous workspace</h2><p className="data-intro">The most recent workspace replaced by a restore. Download this recovery file and choose it above to restore that workspace.</p><button className="secondary" onClick={() => onDownload(recovery)}>Download pre-restore backup</button></section>}
  </section>;
}
