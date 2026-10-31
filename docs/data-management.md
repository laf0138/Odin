# Session Review and backup restoration

## Review

Open **Sessions** to inspect the current workspace and compare it with a saved snapshot. The comparison lists changed input values and the scope preset. **All current settings** shows the complete input record. The app build is recorded for newly saved snapshots; older snapshots show “Not recorded.” Loading a snapshot uses the current app version, so this does not promise that an older solver executable is replayed.

Input provenance is not tracked per field in existing data. Review explicitly labels that information as unavailable rather than treating defaults or imported data as verified measurements.

## Backup and restore

**Backup & restore** is accessible in the header on desktop and phone. Download saves a JSON file containing current inputs, scope preset, theme, custom profiles, custom library entries and saved sessions. Built-in profiles and the shipped library remain part of the app. Live connections, temporary view controls and device permissions are not exported.

Choose a backup to validate it locally and preview the replacement. Nothing changes until the replacement checkbox is selected and **Restore this backup** is pressed. Lists are replaced rather than merged. Invalid entries reject the entire backup; unsupported versions and scope presets produce an error. Missing older input fields receive app defaults, listed in compatibility notes before confirmation. Files larger than 10 MB are rejected.

The app accepts version 2 backups from the previous export and version 3 backups. Version 2 did not include the theme or app version: the current theme is retained and unknown versions stay labeled as unknown.

## Recovery and storage

Restoration first writes a recovery copy of the current workspace, then atomically replaces the workspace under one browser-storage key. A failed write does not replace the current workspace or change in-memory settings. **Download pre-restore backup** makes the most recently replaced workspace available after reopening the app. Only the latest recovery copy is retained; keep external backups for longer history.

Live sensor auto-apply, pending location/weather requests and active compass reads are stopped when loading a snapshot or restoring a backup. These connections must be re-enabled manually. Stored snapshot inputs are preserved without reinterpreting their recorded direction at load time.

Existing separate browser-storage records are migrated on first load and kept in place. Invalid stored data is not automatically overwritten. Storage failures show a persistent message; in-memory changes still need an external backup before closing. Restoring and saving sessions does not silently trim the saved-session list.

## Validation

`npm run check:workspace` covers JSON round trips, v2 compatibility, corrupt and unsupported data, explicit default-substitution notes, optional fields, snapshot comparisons, preservation of more than 30 sessions, and failure of each restore write. It runs as part of `npm run check`.

The browser file picker and download need a manual device smoke check when automation file permissions are unavailable: download a backup, change a harmless profile name, choose the file, inspect and cancel once, choose again and restore, reload, then verify the name and saved-list counts. Download the recovery copy and check that it contains the pre-restore name.
