# @zotlit/obsidian

ZotLit's desktop and Mobile Obsidian host. Feature code lives in packages; this app composes it and owns Worker entries, settings migrations, build configuration, and integration tests across features. The root package map identifies feature owners.

## Host wiring

- `src/zt-main.ts` uses `shellEntry` to start once the layout is ready. Keep the static entry free of Effect and feature code.
- `src/services/citations/`, `notes/`, and `template-workbench/` hold tests across feature packages. Change production behavior in the owning package.
- `src/obsidian/` holds the app code that loads on Mobile. `mobile/` is the Mobile host; its `stand-ins.ts` gives each missing desktop service as a typed Layer: inert, an Obsidian adapter, or a desktop-only notice. Add one for each new desktop service a feature needs.

Read [Services](policies/services.md) for services/features; use `/obsidian-settings` for settings pages.

## UI and runtime

For UI changes, run `/obsidian-css`; for rendered behavior, use `/obsidian-debug`.

## Commands

- `I18N_DEV_SERVER=true pnpm --filter @zotlit/obsidian dev` serves Language Packs locally on port 9092 (or set a port number). Development versions have no Resource Release, so non-English development needs this server; otherwise the bundled English pack remains active.

## Tests and private APIs

Obsidian's global `sleep` is absent in Node; use `delay` from `@zotlit/shared/async` for a timed wait, or `yieldToMain` from `@zotlit/plugin-kernel/yield-to-main.ts` for a macrotask yield without timer clamping.
