# @zotlit/obsidian

ZotLit's desktop and Mobile Obsidian host. Feature code lives in packages; this app composes it and owns Worker entries, settings migrations, build configuration, and integration tests across features.

## Host wiring

- `src/services/citations/`, `notes/`, and `template-workbench/` hold tests across feature packages. Change production behavior in the owning package.
- `src/obsidian/` holds the app code that loads on Mobile.

Read [Services](policies/services.md) for services/features; use `/obsidian-settings` for settings pages.

## UI and runtime

For UI changes, run `/obsidian-css`; for rendered behavior, use `/obsidian-debug`.

The PDF Annotation Marks and Creation Toolbar use vanilla DOM; the Mark Popup has one Preact root on Obsidian's popover ([ADR 0085](docs/adr/0085-pdf-annotation-marks-and-creation-toolbar-are-vanilla-dom.md), [ADR 0065](docs/adr/0065-the-mark-popup-is-one-preact-root-on-obsidians-popover.md)).

## Commands

- Development versions have no Resource Release, so non-English development needs the Language Pack server of `pnpm --filter @zotlit/obsidian dev:i18n`; otherwise the bundled English pack remains active.

## CLI

For a `zotlit:*` command, read `packages/obsidian-kit/src/cli-command.ts` and `worker/cli-params.ts`; `packages/query-views/src/worker/item-query/decode.ts` shows parameter decoding. CLI guide sources live beside their handlers.

For a CLI schema or downloadable resource, read `packages/template-workbench/src/core/cli/schema.ts`, [ADR 0019](../../docs/adr/0019-runtime-assets-ship-on-a-parallel-resource-release.md), and `packages/scripts/lib/shell/templates/.github/workflows/plugin-release.yml` for the pinned Resource Release contract.

## Tests and private APIs

Private Obsidian API declarations live in `packages/obsidian-kit/src/typings/obsidian-ex.d.ts`; update the mock separately. Obsidian's global `sleep` is absent in Node; use `delay` from `@zotlit/shared/async` for a timed wait, or `yieldToMain` from `@zotlit/plugin-kernel/yield-to-main.ts` for a macrotask yield without timer clamping.
