# @zotlit/zotero

Companion plugin for Zotero 9 and 10 (Firefox 140 ESR) and Zotero 11 (Firefox 153).

Debug live runtime state (notifiers, `Zotero.*` returns, pref reads, HTTP notify dispatch) by evaluating JS in Zotero's parent process over the dev server's RDP port — use the `/zotero-rdp-debug` skill.

- UI text: the `zotero` object of `messages/{locale}.json`, which `#lib/l10n.ts` reads.
- **Settings pane:** read [`DESIGN.md`](DESIGN.md) before you change its UI, and take its components from [`registry.json`](registry.json).
- Host types: `@zotlit/zotero-types/host` ([guide](../../packages/zotero-types/src/typings/README.md)).
