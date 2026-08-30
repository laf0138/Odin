# ODIN Ballistics Lab

ODIN is a local-first exterior-ballistics workspace with interactive trajectory, reticle, profile, session, and export views.

## Run locally

Requirements: Node.js 22.13 or newer.

```bash
npm install
npm run dev
```

Open the local address printed by the development command. The app stores working inputs and saved sessions in the browser on that device.

## Review and verify

```bash
npm run check:ballistics
npm run lint
npm run build
```

The calculation engine is in `app/lib/ballistics.ts`, the product interface is in `app/page.tsx`, and visual styling is in `app/globals.css`.

## Important limitation

The current solver is an engineering preview using a documented point-mass proxy. Reticle drawings are representative generic patterns, not manufacturer-certified replicas or optic calibration data. Independently validate all outputs against trusted reference data before field use.
