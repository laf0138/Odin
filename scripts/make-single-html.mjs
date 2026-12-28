// Builds out/ODIN.html: the whole app (JS, CSS, fonts, icons, bullet catalogue) in one file.
// Run after a root-hosted build:  npm run build && node scripts/make-single-html.mjs
// Do not build with BASE_PATH set; asset URLs must be root-relative.
import { readFileSync, writeFileSync } from 'fs';
import { join, posix } from 'path';

const out = join(process.cwd(), 'out');
const read = (p) => readFileSync(join(out, p.replace(/^\/+/, '')));
const dataUri = (p, mime) => `data:${mime};base64,${read(p).toString('base64')}`;
let html = read('index.html').toString('utf8');

// Preloads and the manifest do nothing from a single file.
html = html.replace(/<link rel="preload"[^>]*>/g, '');
html = html.replace(/<link rel="manifest"[^>]*>/g, '');

// Stylesheets, with fonts inlined. Font URLs are relative to the stylesheet's own folder.
html = html.replace(/<link rel="stylesheet" href="([^"]+)"[^>]*>/g, (_, href) => {
  const dir = posix.dirname(href.replace(/^\/+/, ''));
  const css = read(href).toString('utf8').replace(/url\(\s*["']?([^)"']+?\.woff2)["']?\s*\)/g, (m, u) => {
    try { return `url(${dataUri(posix.normalize(posix.join(dir, u)), 'font/woff2')})`; } catch { return m; }
  });
  return `<style>${css}</style>`;
});

// Icons
html = html.replace(/(<link rel="(?:icon|apple-touch-icon)" href=")(\/[^"]+)(")/g, (_, a, p, c) => a + dataUri(p, 'image/png') + c);
html = html.replace(/src="(\/odin-mark\.png)"/g, (_, p) => `src="${dataUri(p, 'image/png')}"`);

// The app fetches /bullets.json at start-up; serve it from memory. No service worker on a local file.
const bullets = JSON.stringify(JSON.parse(read('bullets.json').toString('utf8')));
const shim = `<script>(function(){var B=${bullets.replace(/<\/script/gi, '<\\/script')};var f=window.fetch;window.fetch=function(u){if(typeof u==='string'&&/bullets\\.json$/.test(u))return Promise.resolve(new Response(JSON.stringify(B),{status:200,headers:{'content-type':'application/json'}}));return f.apply(this,arguments)}})();</script>`;
// Turbopack's runtime reads document.currentScript.src to name each chunk. Inline scripts have no
// src, so each one is preceded by a call that points currentScript at a detached <script src=...>.
const csShim = `<script>(function(){var cur=null;Object.defineProperty(document,'currentScript',{configurable:true,get:function(){return cur}});window.__cs=function(s){var e=document.createElement('script');e.setAttribute('src',s);cur=e}})();</script>`;
html = html.replace('<head>', '<head>' + csShim + shim);

// Scripts, in document order. Inline scripts ignore async/defer, which is fine for a static page.
html = html.replace(/<script src="([^"]+)"([^>]*)><\/script>/g, (_, src) =>
  `<script>__cs(${JSON.stringify(src)})</script><script>${read(src.replace(/\?.*$/, '')).toString('utf8').replace(/<\/script/gi, '<\\/script')}</script>`);

const left = (html.match(/(?:src|href)="\/[^"]*"/g) || []).filter((s) => !/^(?:href)="\/(?:_next)?"$/.test(s));
if (left.length) console.warn('Remaining root-absolute refs:', [...new Set(left)].join(', '));
writeFileSync(join(out, 'ODIN.html'), html);
console.log('out/ODIN.html', (html.length / 1024).toFixed(0) + ' KB');
