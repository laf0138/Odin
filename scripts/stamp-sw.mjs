/**
 * Replaces the CACHE version in dist/sw.js with a build-specific stamp so the
 * browser always detects a changed service worker file after each build and
 * installs the update automatically. Without this, sw.js is byte-for-byte
 * identical across builds and the phone keeps serving the stale cached version.
 */
import { readFileSync, writeFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ') + 'Z';

// Stamp the source copy (public/sw.js) so it ships into dist on next build.
// We also patch the dist copy so the current build is immediately correct.
for (const rel of ['public/sw.js', 'dist/sw.js', 'dist/client/sw.js']) {
  const path = join(root, rel);
  try {
    const src = readFileSync(path, 'utf8');
    // Replace the cache name: 'odin-shell-vN' (where N is any version string)
    const patched = src.replace(/const CACHE = 'odin-shell-[^']*'/, `const CACHE = 'odin-shell-${stamp}'`);
    if (patched !== src) {
      writeFileSync(path, patched, 'utf8');
      console.log(`  stamp-sw: ${rel} → odin-shell-${stamp}`);
    }
  } catch {
    // dist/sw.js won't exist during a clean build; that is fine.
  }
}
