# Chrome injection

`oxlint.config.ts` refuses hand-built nodes (`createXULElement`, `createElement` and the like) outside the modules that it allows, and its message names the Zotero registries. Allow a module there only for a surface that no registry covers, and give the reason beside it. In an allowed module:

- Own every hand-injected node: remove it from each still-open window on disposal, and look up rather than touch closed ones (`src/status/index.ts` holds the pattern).
- Append outside any container Zotero rebuilds or enumerates — a node inside one is wiped on rebuild, or silently occupies a slot in its index.
- Rationale and the rejected registry route: [ADR 0023](../../../docs/adr/0023-companion-hand-injects-chrome-only-where-zotero-offers-no-registry.md).
