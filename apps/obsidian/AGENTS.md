# @zotlit/obsidian

ZotLit's desktop and Mobile Obsidian host. Feature code lives in packages; this app composes it and owns Worker entries, settings migrations, build configuration, and integration tests across features. The root package map identifies feature owners.

## Host wiring

- `src/zt-main.ts` uses `shellEntry` to start once the layout is ready. Keep the static entry free of Effect and feature code.
- `src/zt-body.ts` starts the host through `shellStart`, with the Electron preflight and installer notice. The preflight reads `process.versions.electron` before any service exists, in the desktop-only plugin, so the file is exempt from the Node-globals lint rule.
- `src/worker/zotero-reads-web-root.ts` is the Web Worker root of ZoteroReads (the Worker zone): it composes `serveZoteroReadsWeb` with the Query Job runner of `@zotlit/query-views`, a Node-free meter and no file writer. `scripts/web-worker.ts` gives its build, for the Mobile floor (`chrome133`, `safari18.6`) with the Web Worker row of the runtime table, and the build of the floor piece from `ZOTLIT_FLOOR` (`@zotlit/plugin-kernel/worker/zotlit-floor.ts`). With `fill`, the build starts the root through `src/worker/start-after-fill.ts`. `vite.config.ts` embeds both in `main.js` as functions that return the text deflated (raw deflate, level 9) in base64 (`form: "deflated"` of `@zotlit/scripts/shell/embedded-worker`), so start-up scans about 40 % of the bytes of the text and nothing evaluates them. `startAfterFill` rethrows a failed start (as a failed load of the floor piece) outside the promise, so the host gets an error event, and then closes the Worker.
- `src/services/citations/`, `notes/`, and `template-workbench/` hold tests across feature packages. Change production behavior in the owning package.
- `src/obsidian/` holds the app code that loads on Mobile. `mobile/` is the Mobile host; its `stand-ins.ts` gives each missing desktop service as a typed Layer: inert, an Obsidian adapter, or a desktop-only notice. Add one for each new desktop service a feature needs.

Read [Services](policies/services.md) for services/features; use `/obsidian-settings` for settings pages.

## UI and runtime

For UI changes, run `/obsidian-css`; for rendered behavior, use `/obsidian-debug`.

The PDF Annotation Marks and Creation Toolbar use vanilla DOM; the Mark Popup has one Preact root on Obsidian's popover ([ADR 0085](docs/adr/0085-pdf-annotation-marks-and-creation-toolbar-are-vanilla-dom.md), [ADR 0065](docs/adr/0065-the-mark-popup-is-one-preact-root-on-obsidians-popover.md)).

## Commands

- `I18N_DEV_SERVER=true pnpm --filter @zotlit/obsidian dev` serves Language Packs locally on port 9092 (or set a port number). Development versions have no Resource Release, so non-English development needs this server; otherwise the bundled English pack remains active.

## Messages and CLI

Messages come from `@zotlit/plugin-messages/messages.ts`. Turbo generates the facade and Language Packs; use `pnpm --filter @zotlit/plugin-messages generate:language-packs` when bypassing Turbo. Run `/inlang-i18n` for wording and format/runtime mechanics.

For a `zotlit:*` command, read `packages/obsidian-kit/src/cli-command.ts` and `cli-params.ts`; `packages/query-views/src/obsidian/item-query/decode.ts` shows parameter decoding. CLI guide sources live beside their handlers.

For a CLI schema or downloadable resource, read `packages/template-workbench/src/core/cli/schema.ts`, [ADR 0019](../../docs/adr/0019-runtime-assets-ship-on-a-parallel-resource-release.md), and `packages/scripts/lib/shell/templates/.github/workflows/plugin-release.yml` for the pinned Resource Release contract.

## Tests and private APIs

`vitest.config.ts` resolves `obsidian` to the mock in `packages/obsidian-kit/src/__mocks__/obsidian.ts` and `@effect/vitest` through the plugin's Effect wrapper. The wrapper supplies the browser scheduler and plugin logger as well as TestClock/TestConsole. Capture plugin logs with `captureLogRecords` or `forwardLogRecords` from `packages/plugin-kernel/src/__fixtures__/log-capture.ts`; a local `Logger.layer` only sees the Effect it is supplied to.

Private Obsidian API declarations live in `packages/obsidian-kit/src/typings/obsidian-ex.d.ts`; update the mock separately. A mock used by message calls needs `getLanguage()` returning the fixture locale. Obsidian's global `sleep` is absent in Node; use `delay` from `@zotlit/shared/async` for a timed wait, or `yieldToMain` from `@zotlit/plugin-kernel/yield-to-main.ts` for a macrotask yield without timer clamping.
