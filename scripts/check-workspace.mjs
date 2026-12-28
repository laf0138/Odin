import assert from 'node:assert/strict';
import { defaultInputs } from '../app/lib/ballistics.ts';
import { changedSettings, createWorkspaceBackup, parseWorkspaceBackup, PROFILE_FIELDS, RECOVERY_KEY, replaceWorkspace, WORKSPACE_KEY } from '../app/lib/workspace-data.ts';

let checks = 0;
const check = (fn) => { fn(); checks++; };
const ids = ['precision-tree', 'precision-cross'];
const profile = { id: 'profile-1', builtIn: false, patch: Object.fromEntries(PROFILE_FIELDS.map((key) => [key, defaultInputs[key]])) };
const custom = { manufacturer: 'Saved', model: 'Custom entry', weightGr: 140, diameterIn: .264, lengthIn: 1.35, bcG7: .326, bcG1: .64, source: 'My imported record', custom: true };
const currentInputs = { ...defaultInputs, profileName: 'Restored workspace', windFromDeg: 90 };
const data = { currentInputs, currentOpticId: ids[1], profiles: [profile], customBullets: [custom], sessions: [{ id: 'session-1', createdAt: '2026-10-30T17:00:00Z', inputs: { ...defaultInputs }, opticId: ids[0], elevation: 1.2345, windage: -.1234, appVersion: 'older-build' }], theme: 'day' };
const backup = createWorkspaceBackup(data, 'current-build');
const parse = (value) => parseWorkspaceBackup(value, defaultInputs, ids);
const roundtrip = parse(JSON.parse(JSON.stringify(backup)));
check(() => assert.deepEqual(roundtrip.data, backup, 'all workspace data survives export, JSON and import'));
check(() => assert.deepEqual(roundtrip.notices, []));
check(() => assert.equal(roundtrip.data.currentInputs.windFromDeg, 90));
check(() => assert.equal(roundtrip.data.sessions[0].elevation, 1.2345, 'saved values are not recomputed or rounded'));
check(() => assert.equal(roundtrip.data.customBullets[0].source, custom.source));
const legacy = structuredClone(backup); legacy.schemaVersion = 2; delete legacy.theme; delete legacy.appVersion; delete legacy.sessions[0].appVersion;
const migrated = parseWorkspaceBackup(legacy, defaultInputs, ids, 'night');
check(() => assert.equal(migrated.data.theme, 'night', 'v2 retains current theme'));
check(() => assert.deepEqual(migrated.data.currentInputs, currentInputs));
check(() => assert.equal(migrated.data.sessions[0].appVersion, undefined, 'unknown old build stays unknown'));
check(() => assert.equal(migrated.notices.length, 1));
const missing = structuredClone(backup); delete missing.currentInputs.sightHeightIn; delete missing.profiles[0].patch.zeroRangeYd;
const filled = parse(missing);
check(() => assert.equal(filled.data.currentInputs.sightHeightIn, defaultInputs.sightHeightIn));
check(() => assert.equal(filled.notices.length, 2, 'each default substitution is disclosed'));
for (const mutate of [
  (x) => { x.product = 'Another app'; },
  (x) => { x.schemaVersion = 99; },
  (x) => { x.currentInputs.rangeYd = '700'; },
  (x) => { x.currentInputs.temperatureF = Infinity; },
  (x) => { x.currentInputs.powderTempTracksAir = 'yes'; },
  (x) => { x.currentOpticId = 'unknown'; },
  (x) => { x.theme = 'unknown'; },
  (x) => { x.exportedAt = 'not-a-date'; },
  (x) => { x.sessions[0].createdAt = 'invalid'; },
  (x) => { x.sessions[0].windage = null; },
  (x) => { x.sessions.push(x.sessions[0]); },
  (x) => { x.profiles.push(x.profiles[0]); },
  (x) => { x.profiles[0].patch.profileName = ''; },
  (x) => { x.customBullets[0].bcG7 = 'bad'; },
  (x) => { x.customBullets[0].weightGr = -1; },
  (x) => { x.sessions = {}; },
]) {
  const bad = structuredClone(backup); mutate(bad);
  check(() => assert.throws(() => parse(bad), 'damaged backups fail as a whole instead of dropping entries'));
}
const untrusted = JSON.parse(JSON.stringify(backup)); untrusted.currentInputs.__proto__ = { compromised: true }; untrusted.currentInputs.unexpected = 'ignored';
check(() => assert.equal(parse(untrusted).data.currentInputs.unexpected, undefined));
check(() => assert.equal({}.compromised, undefined));
const previous = createWorkspaceBackup({ ...data, currentInputs: { ...defaultInputs, profileName: 'Before restore' } });
const memory = new Map([[WORKSPACE_KEY, JSON.stringify(previous)]]);
replaceWorkspace({ setItem: (key, value) => memory.set(key, value) }, backup, previous);
check(() => assert.deepEqual(JSON.parse(memory.get(WORKSPACE_KEY)), backup));
check(() => assert.deepEqual(JSON.parse(memory.get(RECOVERY_KEY)), previous));
for (const failureAt of [1, 2]) {
  const original = JSON.stringify(previous); const store = new Map([[WORKSPACE_KEY, original]]); let writes = 0;
  check(() => assert.throws(() => replaceWorkspace({ setItem: (key, value) => { if (++writes === failureAt) throw new Error('Quota exceeded'); store.set(key, value); } }, backup, previous)));
  check(() => assert.equal(store.get(WORKSPACE_KEY), original, 'failed restore keeps the original workspace'));
}
check(() => assert.deepEqual(changedSettings(defaultInputs, { ...defaultInputs }), []));
check(() => assert.deepEqual(changedSettings({ ...defaultInputs, profileName: 'Edited' }, defaultInputs), ['profileName']));
check(() => assert.deepEqual(changedSettings({ ...defaultInputs, windFromDeg: 120 }, defaultInputs), ['windFromDeg'], 'optional fields participate in comparison'));
const many = structuredClone(backup); many.sessions = Array.from({length: 31}, (_, i) => ({...many.sessions[0], id: `s-${i}`}));
check(() => assert.equal(parse(many).data.sessions.length, 31, 'restoration never silently truncates saved sessions'));
console.log(`Workspace checks passed (${checks} assertions).`);
