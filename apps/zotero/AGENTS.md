# @zotlit/zotero

Companion plugin for Zotero 9 and 10 (Firefox 140 ESR). `package.json` under `zotero` owns the supported version range. Changes target that range; Zotero 8 is outside it.

## Commands

- `node apps/zotero/scripts/debug/capture-server.ts <port>` — logs each `POST /notify` body that reaches `<port>`, which proves a notification left Zotero. The notify prefs and their default URL are in `addon/prefs.js`.

Debug live runtime state (notifiers, `Zotero.*` returns, pref reads, HTTP notify dispatch) by evaluating JS in Zotero's parent process over the dev server's RDP port — use the `/zotero-rdp-debug` skill.

## UI text (Derived Fluent Files)

Author Companion copy under the `zotero` object in `messages/{locale}.json`; the build derives `addon/locale/{locale}/zotlit.ftl` from it and regenerates `src/types/fluent.ts`, which is committed. Format in TS through `formatValue` / `requireMessage` / `l10nArgs` from `#lib/l10n.ts`, typed over `FluentMessages`; reference XUL through `data-l10n-id`, checked at build.

Run `/inlang-i18n` for wording style (menu labels are the Title Case exception) and JSON format.
