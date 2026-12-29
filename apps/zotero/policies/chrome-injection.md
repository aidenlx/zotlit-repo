# Chrome injection

`oxlint.config.ts` refuses hand-built nodes (`createXULElement`, `createElement` and the like) outside the modules that it allows, and its message names the Zotero registries. Allow a module there only for a surface that no registry covers, and give the reason beside it. In an allowed module:

- Own every hand-injected node: acquire it in the scope that `MainWindows` gives for its window or library, which closes when the window or tab goes and on disposal (`src/status/index.ts` holds the pattern).
- Append outside any container Zotero rebuilds or enumerates — a node inside one is wiped on rebuild, or silently occupies a slot in its index.
