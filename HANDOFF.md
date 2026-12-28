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
  - `useHorizontalAngle` + `HorizontalAngleOverlay`: replaces ALIGN. The button opens a round, 8× rear-camera view with a crosshair and live azimuth/incline. Tapping Lock averages the steady ~1 s before the tap (compass circular mean, tilt mean), applies azimuth and incline at once, then GPS and Open-Meteo weather follow. No countdown. Pure math lives in `app/lib/sensors.ts` (`circularMeanDeg`, `inclineFromTilt`, `headingFromOrientation`, `digitalZoomNeeded`) and is covered by `check-sensors.mjs`.
  - `useLocationWeather` and `applySensorReading` store `windFromDeg` with `windClock`.
  - `Home` effect on `inputs.azimuthDeg` re-derives `windClock` from `windFromDeg`.
  - Workspace: "View solution" opens the full-screen `.solution-full` overlay (reticle, hold values, grid, Hold/Dial toggle, Horizontal Angle). Esc closes it. Double-tap the reticle to cycle optics.
- `app/lib/ballistics.ts`: solver. `BallisticInputs.windFromDeg` is the meteorological wind bearing. `clockFromBearing(windFromDeg, azimuthDeg)` gives the clock position.
- `app/globals.css`: themes (Day/Night/Scope via `[data-theme]`), Horizontal Angle styles (`.align-button`, `.ha-*`, `.align-note`), full-screen solution styles.
- Camera rangefinder: `app/lib/rangefinder.ts` (pure math, tested by `npm run check:rangefinder`), `useRangefinder` + `RangefinderOverlay` in `app/page.tsx`, `.rf-*` styles. Opened from the Target panel ("Measure range with camera") or the full view ("Rangefinder"). Two steps: "1 · Calibrate" (reference object presets/size/distance, one Calibrate button) and "2 · Measure" (target picker, Apply; disabled until calibrated). The range is pinned on the camera picture (`.rf-hud`) with a step hint (`.rf-hint`). Two draggable lines bracket a target of known size; range = size x 1000 / (36 x mils). Freeze holds a still. Apply writes `rangeYd` (held to 100 yd..max).
  - Calibration: the camera's focal length is not exposed to a web page, so one tap of "Calibrate at <reference>" (default 18 in at 100 yd; presets for a Letter sheet at 5 yd and 18 in at 100 yd, size/distance editable, ft/m allowed) solves it and stores `fNorm` = focal px / video long side / optical zoom in `localStorage` key `odin:rangefinder` with the reference and its uncertainty. It is per phone, not per rifle, so it is deliberately not part of a rifle profile (ODIN has no barrel-length field either). Digital zoom does not enter it; only hardware zoom does. Apply stays disabled until calibrated.
  - Accuracy is limited by source pixels, not screen pixels: roughly 3 px per mil at 1x on a 4K stream. The readout always shows the ±% from edge placement, the target-size tolerance (game sizes ±12-15%) and the calibration. 18 in at 100 yd is only 5 mil, so a larger or closer reference calibrates tighter.
  - Permissions share `odin:permissions`; the rangefinder records camera only and leaves motion/location as `unset`, so Horizontal Angle still shows its explainer on first use.
- `public/`: `sw.js`, `manifest.webmanifest` (relative paths), `bullets.json` (network-first in the SW).

## Platform gotchas
- iOS motion/compass permission must be requested from a user gesture. The Horizontal Angle tap does this first, before the camera and GPS prompts.
- Camera, motion and GPS are asked for once, from an explainer on first use. The result is saved in `localStorage` key `odin:permissions` (`{motion,camera,location,at}`); later opens skip the explainer. iOS can still show its own system prompt again, especially in a Home Screen app, and the page cannot suppress that.
- Camera and GPS need a secure context (https or localhost). Over plain http the view shows a clear message instead of opening.
- Safari on iOS does not expose camera hardware zoom to web pages, so 8× there is a digital crop (labelled "8× DIGITAL"). Chrome on Android uses hardware zoom where the camera reports it. No telephoto lens switch yet: re-opening the camera could trigger a second iOS prompt.
- iOS compass heading is `webkitCompassHeading`. Non-iOS fallback is `deviceorientationabsolute` with `(360 - alpha) % 360`.
- Geolocation needs HTTPS or localhost.
- Not verified on a real iPhone yet: rangefinder focal calibration, real-lens distortion, whether iOS Safari serves 4K to `getUserMedia` (the math is resolution-independent, but accuracy is not).
- An installed PWA picks up a new build when opened online. The "Reload" banner only appears if a new SW installs while the app is open.
- macOS BSD `sed -i` fails without a backup suffix. Use python for edits.

## Status at handoff
- Latest commit: `19dae7d` (single-file build script + this file). Pushed; Pages deploy succeeded.
- `b5a3d8a` (ALIGN azimuth fix: samples compass through the countdown) deployed successfully. ALIGN and its countdown have since been replaced by Horizontal Angle.
- **Not yet verified on a phone:** user reported ALIGN showing azimuth 0° when a compass read 70°. To verify, open ODIN online, close and reopen it, run Horizontal Angle at a known heading. A note shows for 4 s: `Azimuth N°` or `No compass heading — azimuth unchanged`. If it says no heading, investigate the permission flow and `webkitCompassHeading` availability.
- Single-file build is done: `npm run build && node scripts/make-single-html.mjs` writes `out/ODIN.html` (self-contained, ~1.8 MB). Tested when served over http from an empty folder; not tested from `file://` or on iPhone. It has no service worker or manifest, so no offline install. GPS/compass may be blocked from a local file. Do not build it with `BASE_PATH` set.

## Known issues / loose ends
- 2 pre-existing ESLint errors in `app/page.tsx`: `capture` used before declaration in `useAlign`, and setState inside an effect. The build still passes.
- Console shows harmless 404s for chunk files when running `ODIN.html`.

## User preferences
- Keep replies brief: no preamble or postamble, dense bullets.
- Verify before claiming; say "unknown" when unsure.
- Work out geometry and layout constraints up front rather than iterating visually.
- Check the UI at desktop and 390 px phone width before shipping.
