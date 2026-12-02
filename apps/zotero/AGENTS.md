# @zotlit/zotero

Companion plugin for Zotero 9 and 10 (Firefox 140 ESR). `package.json` under `zotero` owns the supported version range. Changes target that range; Zotero 8 is outside it.

## Commands

Run `build` / `test` / `lint` via turbo (see root AGENTS.md → Commands). Package-specific:

- `pnpm --filter @zotlit/zotero dev` — watch build + Zotero reload.
- `node apps/zotero/scripts/debug/capture-server.ts <port>` — logs each `POST /notify` body that reaches `<port>`, which proves a notification left Zotero. The notify prefs and their default URL are in `addon/prefs.js`.

Debug live runtime state (notifiers, `Zotero.*` returns, pref reads, HTTP notify dispatch) by evaluating JS in Zotero's parent process over the dev server's RDP port — use the `/zotero-rdp-debug` skill.

## UI text (Derived Fluent Files)

Author Companion copy under the `zotero` object in `messages/{locale}.json`; the build derives `addon/locale/{locale}/zotlit.ftl` from it and regenerates `src/types/fluent.ts`, which is committed. A build outside watch mode fails when that file is stale — rerun it and commit. Format in TS through `formatValue` / `requireMessage` / `l10nArgs` from `#lib/l10n.ts`, typed over `FluentMessages`; reference XUL through `data-l10n-id`, checked at build.

Run `/inlang-i18n` for wording style (menu labels are the Title Case exception) and JSON format. The generator in `scripts/vite-fluent-plugin.ts` owns ID mapping and attributes.

## Logging

`src/lib/logger.ts` owns logging setup.
