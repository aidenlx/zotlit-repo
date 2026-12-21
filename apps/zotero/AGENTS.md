# @zotlit/zotero

Companion plugin for Zotero 9 and 10 (Firefox 140 ESR).

Debug live runtime state (notifiers, `Zotero.*` returns, pref reads, HTTP notify dispatch) by evaluating JS in Zotero's parent process over the dev server's RDP port — use the `/zotero-rdp-debug` skill.

## UI text (Derived Fluent Files)

Author Companion copy under the `zotero` object in `messages/{locale}.json`. Format in TS through `formatValue` / `requireMessage` / `l10nArgs` from `#lib/l10n.ts`; reference XUL through `data-l10n-id`.

## Host types

For a host API addition or Zotero upgrade, read `packages/zotero-types/src/typings/README.md` for implementation sources and version credits.

| Rule                                 | Enforcement                                                                                                                            |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| Use the owned host capability subset | `packages/scripts/lib/host-types-policy.test.ts` in the standard test run rejects the former sandbox and PDF.js declaration workaround |
