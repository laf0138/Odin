import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseBullets, mergeBullets, manufacturersOf, matchesCaliber, bulletKey, bulletDisplayName } from '../app/lib/bullets.ts';

let checks = 0;
const ok = (condition, message) => { assert.ok(condition, message); checks++; };

/* The shipped catalogue must itself survive the parser. */
const raw = JSON.parse(readFileSync(new URL('../public/bullets.json', import.meta.url), 'utf8'));
const shipped = parseBullets(raw);
ok(shipped.length === raw.bullets.length, `every shipped bullet parses (${shipped.length} of ${raw.bullets.length})`);
ok(shipped.length >= 20, 'catalogue is not empty');
ok(new Set(shipped.map(bulletKey)).size === shipped.length, 'no duplicate bullets in the catalogue');
ok(shipped.every((b) => b.bcG7 > 0.05 && b.bcG7 < 1.5), 'every G7 BC is in a sane band');
ok(shipped.every((b) => b.lengthIn / b.diameterIn > 2 && b.lengthIn / b.diameterIn < 8), 'every bullet is between 2 and 8 calibres long');
ok(shipped.every((b) => b.source && b.source !== 'unspecified'), 'every shipped bullet cites a source');
ok(manufacturersOf(shipped).length >= 4, 'several manufacturers represented');

/* Junk must be dropped, not clamped into the solver. */
const junk = parseBullets({ bullets: [
  { manufacturer: 'Good', model: 'Fine', weightGr: 140, diameterIn: 0.264, lengthIn: 1.35, bcG7: 0.326, source: 'test' },
  { manufacturer: '', model: 'No maker', weightGr: 140, diameterIn: 0.264, bcG7: 0.3 },
  { manufacturer: 'X', model: '', weightGr: 140, diameterIn: 0.264, bcG7: 0.3 },
  { manufacturer: 'X', model: 'No BC', weightGr: 140, diameterIn: 0.264 },
  { manufacturer: 'X', model: 'NaN BC', weightGr: 140, diameterIn: 0.264, bcG7: NaN },
  { manufacturer: 'X', model: 'Zero BC', weightGr: 140, diameterIn: 0.264, bcG7: 0 },
  { manufacturer: 'X', model: 'Absurd BC', weightGr: 140, diameterIn: 0.264, bcG7: 99 },
  { manufacturer: 'X', model: 'String BC', weightGr: 140, diameterIn: 0.264, bcG7: '0.3' },
  { manufacturer: 'X', model: 'No bore', weightGr: 140, bcG7: 0.3 },
  { manufacturer: 'X', model: 'Silly weight', weightGr: 99999, diameterIn: 0.264, bcG7: 0.3 },
  null, 'nonsense', 42,
] });
assert.equal(junk.length, 1, 'only the one valid entry survives'); checks++;
assert.equal(junk[0].manufacturer, 'Good', 'and it is the right one'); checks++;

/* A missing length is filled, never rejected, since most makers do not publish it. */
const noLength = parseBullets({ bullets: [{ manufacturer: 'X', model: 'Y', weightGr: 140, diameterIn: 0.264, bcG7: 0.326, source: 't' }] });
ok(noLength[0].lengthIn > 0 && Number.isFinite(noLength[0].lengthIn), 'missing length is substituted');
assert.equal(parseBullets({ bullets: [{ manufacturer: 'X', model: 'Y', weightGr: 140, diameterIn: 0.264, bcG7: 0.326 }] })[0].source, 'unspecified', 'missing source is labelled'); checks++;

/* Shapes the file could plausibly take. */
assert.equal(parseBullets(null).length, 0, 'null is empty'); checks++;
assert.equal(parseBullets({}).length, 0, 'object without bullets is empty'); checks++;
assert.equal(parseBullets([{ manufacturer: 'X', model: 'Y', weightGr: 140, diameterIn: 0.264, bcG7: 0.3 }]).length, 1, 'a bare array is accepted'); checks++;

/* Duplicates within one file collapse. */
const dupe = { manufacturer: 'X', model: 'Y', weightGr: 140, diameterIn: 0.264, bcG7: 0.3 };
assert.equal(parseBullets({ bullets: [dupe, { ...dupe }] }).length, 1, 'duplicate identities collapse'); checks++;

/* Custom entries override the catalogue rather than sitting beside it. */
const custom = [{ manufacturer: 'Hornady', model: 'ELD Match', weightGr: 140, diameterIn: 0.264, lengthIn: 1.35, bcG7: 0.318, source: 'my chrono', custom: true }];
const merged = mergeBullets(shipped, custom);
const hit = merged.filter((b) => b.manufacturer === 'Hornady' && b.weightGr === 140 && Math.abs(b.diameterIn - 0.264) < 1e-9);
assert.equal(hit.length, 1, 'the overridden bullet appears once'); checks++;
assert.equal(hit[0].bcG7, 0.318, 'and carries the user value'); checks++;
ok(merged.length === shipped.length, 'an override does not grow the list');
ok(mergeBullets(shipped, []).length === shipped.length, 'no customs leaves the catalogue intact');

/* Bore filtering keeps a 6.5 rifle from being offered .308 bullets. */
const sixFive = shipped.filter((b) => matchesCaliber(b, 0.264));
ok(sixFive.length >= 3, 'several 6.5mm bullets are offered');
ok(sixFive.every((b) => Math.abs(b.diameterIn - 0.264) < 0.005), 'bore filter admits only 6.5mm');
ok(!sixFive.some((b) => b.diameterIn === 0.308), 'and excludes .308');

/* Display names must be unique, since selection is keyed on them. */
ok(new Set(shipped.map(bulletDisplayName)).size === shipped.length, 'display names uniquely identify a bullet');

console.log(`Bullet library checks passed (${checks} assertions, ${shipped.length} bullets, ${manufacturersOf(shipped).length} manufacturers).`);
