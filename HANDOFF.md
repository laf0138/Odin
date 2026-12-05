# ODIN — Handoff

Ballistics PWA. Next.js 16 static export. Runs on iPhone, iPad and iMac, offline after install.

## Where it lives
- Repo: github.com/laf0138/Odin (git root = this folder). Branch `main`.
- Live site: https://laf0138.github.io/Odin/
- Hosting: GitHub Pages via `.github/workflows/deploy.yml`. A push to `main` auto-deploys in ~1–2 min.
- Vercel is abandoned (deployments were BLOCKED). `vercel.json` is deleted.
- The repo was public at last check (Danger Zone screenshot). Pages on private repos needs a paid plan.

## Build and deploy
- `npm run build` runs `next build && node scripts/stamp-sw.mjs`. Output goes to `out/`.
- CI sets `BASE_PATH=/Odin`. Local/root builds leave it unset.
- `NEXT_PUBLIC_BASE_PATH` is used for the manifest, icons, bullets fetch and SW registration.
- `public/sw.js` derives its base from `self.registration.scope`. `stamp-sw.mjs` only touches `out/sw.js`.
- The workflow uses `cancel-in-progress: true`. A fast second push cancels the first deploy, so wait for a deploy before pushing again.
- Footer build stamp is set at build start. The SW stamp is set at build end, so they differ by about a minute.
- `dev` and `start` use vinext. The local preview server failed with EPERM, so serve `out/` with `python3 -m http.server`.

## Key code
- `app/page.tsx`: main UI and logic.
  - `useAlign`: 3 s countdown, samples compass and tilt the whole time, circular mean of the last 15 headings, mean of the last 15 beta values for incline. Then GPS and weather, then applies the solution.
  - `useLocationWeather` and `applySensorReading` store `windFromDeg` with `windClock`.
  - `Home` effect on `inputs.azimuthDeg` re-derives `windClock` from `windFromDeg`.
  - Workspace: "View solution" opens the full-screen `.solution-full` overlay (reticle, hold values, grid, Hold/Dial toggle, ALIGN). Esc closes it. Double-tap the reticle to cycle optics.
- `app/lib/ballistics.ts`: solver. `BallisticInputs.windFromDeg` is the meteorological wind bearing. `clockFromBearing(windFromDeg, azimuthDeg)` gives the clock position.
- `app/globals.css`: themes (Day/Night/Scope via `[data-theme]`), ALIGN styles, `.align-note`, full-screen solution styles.
- `public/`: `sw.js`, `manifest.webmanifest` (relative paths), `bullets.json` (network-first in the SW).

## Platform gotchas
- iOS motion/compass permission must be requested from a user gesture (the ALIGN tap does this).
- iOS compass heading is `webkitCompassHeading`. Non-iOS fallback is `deviceorientationabsolute` with `(360 - alpha) % 360`.
- Geolocation needs HTTPS or localhost.
- An installed PWA picks up a new build when opened online. The "Reload" banner only appears if a new SW installs while the app is open.
- macOS BSD `sed -i` fails without a backup suffix. Use python for edits.

## Status at handoff
- Latest commit: `19dae7d` (single-file build script + this file). Pushed; Pages deploy succeeded.
- `b5a3d8a` (ALIGN azimuth fix: samples compass through the countdown) deployed successfully.
- **Not yet verified on a phone:** user reported ALIGN showing azimuth 0° when a compass read 70°. To verify, open ODIN online, close and reopen it, run ALIGN at a known heading. A note shows for 4 s: `Azimuth N°` or `No compass heading — azimuth unchanged`. If it says no heading, investigate the permission flow and `webkitCompassHeading` availability.
- Single-file build is done: `npm run build && node scripts/make-single-html.mjs` writes `out/ODIN.html` (self-contained, ~1.8 MB). Tested when served over http from an empty folder; not tested from `file://` or on iPhone. It has no service worker or manifest, so no offline install. GPS/compass may be blocked from a local file. Do not build it with `BASE_PATH` set.

## Known issues / loose ends
- 2 pre-existing ESLint errors in `app/page.tsx`: `capture` used before declaration in `useAlign`, and setState inside an effect. The build still passes.
- Console shows harmless 404s for chunk files when running `ODIN.html`.

## User preferences
- Keep replies brief: no preamble or postamble, dense bullets.
- Verify before claiming; say "unknown" when unsure.
- Work out geometry and layout constraints up front rather than iterating visually.
- Check the UI at desktop and 390 px phone width before shipping.
