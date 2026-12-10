# @zotlit/reader

The app is a thin host: it composes feature values and holds no feature code. The reader lives in `@zotlit/reader-feature`, the engine and the view in `@zotlit/pdf-reader`.

## Navigation

- `src/services/settings/` — the settings definition composed from the features (`schema.ts`), with the type check that it equals the Reader's `SettingsRegistry`, and the settings options (`layer.ts`). The plugin has no `data.json` history, so it has no migration.

## Build

- The build resolves with browser conditions.
- The build targets the Mobile floor of `package.json` (`obsidian.mobileFloor`). `READER_FLOOR` (`src/floor.ts`) gives the APIs that `shellEntry` fills before it loads the body (`src/body.ts`). The pdf.js worker carries its own fills, `WORKER_FLOOR` in `packages/pdf-reader/build/worker-floor.ts`.
- The Messages come from `@zotlit/reader-messages`, the Reader's subset, which `packages/reader-messages/scripts/language-pack-options.ts` names. The build compiles that folder at build start, and both the build and Vitest resolve `@zotlit/plugin-messages/*` to it. A Message outside the subset fails the build with `IMPORT_IS_UNDEFINED`: add its prefix or bundle ID to that file.
