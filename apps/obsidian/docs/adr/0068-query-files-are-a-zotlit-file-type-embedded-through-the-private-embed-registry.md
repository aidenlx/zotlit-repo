# Query Files are a ZotLit file type, embedded through Obsidian's private embed registry

A Query File is a `.zotquery` vault file that keeps the shape of an Obsidian `.base` file, opens in a ZotLit tab, and embeds in a note with `![[file.zotquery]]`; ZotLit Query answers it. Obsidian's public API registers a file type, but only the private `app.embedRegistry` renders `![[x.ext]]` for that type, as it does for Bases, so ZotLit calls the registry only from the guarded modules that the lint rule `zotlit-private/guarded-member` lists, and leaves Obsidian's own file card when the registry is missing. For the same reason a Query Block saves a toolbar change through the private `ctx.replaceCode`, so its Live Preview widget stays mounted, and falls back to public API when `replaceCode` is missing.

## Considered Options

- **A view type inside Obsidian Bases** (`registerBasesView`, rejected): each row is a `BasesEntry` with a vault `TFile`. Zotero Items, Attachments, Annotations and notes are not vault files, and a Bases view cannot add its own data source, fields or functions.
- **A Markdown note that holds a Query Block** (rejected): public API only, but the file is an ordinary note in search, the graph and the file list, not a separate object a researcher names and reuses.

## Consequences

- An Obsidian update can change or remove `embedRegistry` or `replaceCode`. Then embeds show Obsidian's file card, and Query Blocks still save through public API.
- `.base` key names are kept where the meaning is the same, so a researcher who knows Bases can read a Query File.
- Keep saved Manual group entries that have no matching row at the end of an edited order. They can become visible again when the query returns matching rows.
- A pending edit of a Formula applies only while the Formula still exists, so it cannot restore a deleted Formula or its settings.
- A view keeps the words of its search in the key `search`, which Bases does not have, and each condition of the search as a row of its `filters` ([root ADR 0138](../../../../docs/adr/0138-the-search-string-is-the-short-way-to-write-a-zotlit-query.md)). The view sends the text as the file writes it, also for a plain YAML value such as `2020`. With a word in the search and no sort, the rows come best match first, and the columns `matches` and `matchCount` are shown only while the search has a word; a list shows no `matchCount`. A file with no `search` sends the same request as before.
