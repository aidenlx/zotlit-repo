# @zotlit/zotero

Companion plugin for Zotero 9 and 10 (Firefox 140 ESR).

Debug live runtime state (notifiers, `Zotero.*` returns, pref reads, HTTP notify dispatch) by evaluating JS in Zotero's parent process over the dev server's RDP port — use the `/zotero-rdp-debug` skill.

## UI text (Derived Fluent Files)

Author Companion copy under the `zotero` object in `messages/{locale}.json`. Format in TS through `formatValue` / `requireMessage` / `l10nArgs` from `#lib/l10n.ts`; reference XUL through `data-l10n-id`.

## Host types

Maintain the host APIs that the Companion uses in `@zotlit/zotero-types/host`. For a host API addition or Zotero upgrade, check the implementation sources and record version credits as described in `packages/zotero-types/src/typings/README.md`.
