/**
 * Stamps a build-specific cache name into out/sw.js so browsers see a changed
 * worker after every build. Never touches the tracked public/sw.js.
 */
import { readFileSync, writeFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ') + 'Z';
const path = join(root, 'out', 'sw.js');
const src = readFileSync(path, 'utf8');
const patched = src.replace(/const CACHE = '[^']*'/, `const CACHE = 'odin-shell-${stamp}'`);
if (patched === src) throw new Error('stamp-sw: CACHE constant not found in out/sw.js');
writeFileSync(path, patched, 'utf8');
console.log(`stamp-sw: out/sw.js -> odin-shell-${stamp}`);
writeFileSync(join(root, 'out', '.nojekyll'), '');
