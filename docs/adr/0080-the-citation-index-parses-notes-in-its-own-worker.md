# The Citation Index parses notes in its own worker

The Citation Index also indexes every Durable Annotation Link in the vault, so "where is this Annotation used" and its backlinks can be answered. Obsidian's metadata cache cannot carry these links. Its worker drops every link whose URL contains `:` and does not start with `./` or `../` (`worker.js:7770` in 1.14.4). That happens in every form (`[p. 42](…)`, `[](…)`, `![](…)`) and in every place, and no API lists external links per file. ZotLit therefore parses notes itself. One parse finds Pandoc citations, Wikilink Citations and Annotation Occurrences. It runs in a dedicated worker over a trimmed `@lezer/markdown` grammar. The worker keeps the stored records, and the renderer keeps the key maps of each note.

[ADR 0073](0073-the-citation-index-reads-in-the-zoteroreads-worker.md) owns citation reads. The parse worker yields through bounded in-flight requests, not the 20-file chunks that follow [ADR 0050](0050-chunked-work-yields-via-messagechannel.md).

## Why

- **One parse, one exclusion rule set.** Today citekeys come from `maskExclusions` plus `maskWikilinks` plus the Pandoc grammar, and wikilinks come from the metadata cache. The two sources disagree about `%%` comments, because Obsidian records links inside comments. Pandoc export has a third copy of the rules. The masks also approximate CommonMark. They miss code nested in quotes, callouts and lists. They mask `$5 [@k] x$`, ignore `\$`, honour `\` inside wikilinks, and read code spans on one line only.
- **The main thread should not parse Markdown.** Obsidian already parses every note in its own worker. It keeps a main-thread parser only for canvas text under 5,000 characters (`app.js:177815`). ZotLit's backfill and every `changed` event parse on the renderer today.
- **The superlinear citekey scan is a grammar bug, not a reason for the worker.** `scanNormalCitations` (`packages/templates/src/pandoc-citation.ts:426-440`) scans every key in the document for every `[`. That makes it O(brackets × keys), whatever the note's length: 12 ms at 1,000 citations, 120 ms at 4,000, 470 ms at 8,000. The `keys.filter` at `:646` and the key-against-exclusion check at `:413-418` add smaller quadratic terms. The fix is local and still needed, because export and the editor read the same grammar. With it fixed, the linear masks still cost about 17 ms per million characters. The backfill pays that for every note.

## Decision

### What a parse records

- **Annotation Citation.** A Durable Annotation Link whose text is exactly empty (`[](zotero://…?annotation=…)`, also `[](<zotero://…>)`) is a Citation of the Annotation's parent Item, with the page label as its locator.
- **Annotation Occurrence.** Every Durable Annotation Link is an Annotation Occurrence, in one of three forms:
  - citation: `[]`
  - labelled: any other text, including whitespace-only text, and `<zotero://…>`
  - embed: `![…](…)`
- **Classifier.** One worker-safe classifier decides the form. The scanner and the Reading view and Live Preview renderers of [#1678](https://github.com/aidenlx/zotlit/issues/1678) import the same module.
- **Wikilink Citations come from this parse too.** They are stored like the other sources, not derived from the metadata cache.

### What a parse excludes

Code (fenced, indented, inline), math (`$…$`, `$$…$$`), `%%` comments and frontmatter are excluded for every source. **The index records what the rendered and exported document references.** Obsidian's backlinks include links inside `%%`. We treat that as Obsidian's flaw and do not copy it. Frontmatter properties are metadata, so their links are not recorded.

### The parser

- **Trimmed `@lezer/markdown`,** already a dependency of `apps/obsidian`.
- **Obsidian-specific extensions only where they change extraction.**
- **Reference for Obsidian's behaviour:** `quartz-community/remark-obsidian`, which is tested against Obsidian 1.14.

### Who owns what

- **The worker parses notes and keeps the store.** It is a new embedded worker, separate from ZoteroReads, and long-lived from layout-ready. On failure it restarts with backoff, and there is no main-thread fallback.
- **The renderer owns everything else:**
  - intake: `changed` text, `deleted`, `rename`, and the backfill walk through `cachedRead`
  - generations: a later `changed` makes an in-flight result for that path stale
  - the stat fields and key maps of each note, restored from the worker's store after each worker start; a reader that needs positions reads the records of the paths that the key maps name

### The store

- **Versioning.** A `SCHEMA_VERSION` bump discards the old records once. After that, a grammar fix bumps `scannerRevision` instead. Stale records keep serving until the backfill rescans them, the same way an mtime or size mismatch is handled.

The store is derived, so a missing record costs a rescan.

### Resolution and membership

- **Lookup on demand.** `CitationLookupRequest` gains `annotationKeys`. ZoteroReads answers them against the published revision as `{parent Item Indexed Key, citekey}` or missing. Occurrences stay raw.
- **Export.** Pandoc export reads the worker's parse and cites exactly the worker's citations.

## Considered Options

- **Reuse the metadata cache.** Impossible: it drops every `zotero:` link. Its `referenceLinks` keep only reference-style definitions, which ZotLit never writes.
- **Hand-rolled single pass:** today's masks fused with link extraction. Cheapest, but CommonMark nesting would still be approximate and patched one edge case at a time.
- **Trimmed micromark/mdast,** the family Obsidian uses. Closest to Obsidian's output, but a new and heavier dependency.
- **Parse in the ZoteroReads worker.** A backfill would queue behind SQLite statements and Item search, which ADR 0073 holds to p99 ≤ 16 ms and max ≤ 32 ms, and it would fail with them.
- **Worker owns the backfill and store, reading files through Node `fs`.** This bypasses the vault adapter and `cachedRead`, and makes the store two-writer or a mirror. The renderer cost it saves is one read and one post per file.
- **Include `%%` with a context flag.** Rejected with the principle above: a comment removes text from the document.
- **Preload every Annotation-to-parent mapping into the snapshot.** Publish time and worker memory would grow with the annotation count, mostly for annotations no note cites.
- **Store the parent Item at scan time.** A moved Annotation would stay stale until the note is touched.

## Consequences

- **The citation sidebars become async on first open.** References, Cited By and In-text Citation Rendering wait for the parse result of a document that has just changed. Persisted records cover cold start and worker restarts.
- **Memory and bundle.** An extra worker costs about 18 MiB of baseline heap, the cost measured for a separate citation read worker in [ADR 0125](0125-citation-index-maps-stay-in-the-worker-and-publish-requested-answers.md). The worker bundle carries lezer.
- **Wikilink Citations change behavior.** A wikilink inside `%%` no longer counts as a citation.
- **Annotation embeds are indexed before they render.** `![](…)` is indexed now. How it renders stays with [#1678](https://github.com/aidenlx/zotlit/issues/1678).
