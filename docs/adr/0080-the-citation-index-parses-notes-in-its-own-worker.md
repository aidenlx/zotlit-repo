# The Citation Index parses notes in its own worker

The Citation Index also indexes every Durable Annotation Link in the vault, so "where is this Annotation used" and its backlinks can be answered. Obsidian's metadata cache cannot carry these links. Its worker drops every link whose URL contains `:` and does not start with `./` or `../` (`worker.js:7770` in 1.14.4). That happens in every form (`[p. 42](…)`, `[](…)`, `![](…)`) and in every place, and no API lists external links per file. ZotLit therefore parses notes itself. One parse finds Pandoc citations, Wikilink Citations and Annotation Occurrences. It runs in a dedicated worker over a trimmed `@lezer/markdown` grammar. The worker keeps the stored records, and the renderer keeps the key maps of each note.

[ADR 0073](0073-the-citation-index-reads-in-the-zoteroreads-worker.md) owns citation reads. The parse worker yields through bounded in-flight requests, not the 20-file chunks that follow [ADR 0050](0050-chunked-work-yields-via-messagechannel.md).

The layer starts the parse worker at workspace layout-ready and owns it through its Scope. Keep requests untraced because the index sends one per note. Fork the parse request as a child so a caller can cancel its own request while the worker continues serving other callers. [Parse service](../../packages/citations/src/obsidian/citation-parse/service.ts)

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
- **Not recorded:** bare `zotero://` text, reference-style links, HTML `<a>`, and Attachment File Links with an Annotation Anchor (`file://…#zt-annotation=…`).
- **Malformed citation-form links.** An empty-text `zotero://open/` link that `parseAnnotationOpenUri` rejects is recorded as a malformed Annotation Citation and shown as a Reference Error, mirroring malformed Citation Fragments. An attachment-only link is one case. Other forms that fail to parse are ordinary links to Zotero and are dropped.
- **Classifier.** One worker-safe classifier decides the form. The scanner and the Reading view and Live Preview renderers of [#1678](https://github.com/aidenlx/zotlit/issues/1678) import the same module.
- **Identity.** Occurrences are keyed by the Annotation's Indexed Key, which also covers group Libraries.
- **Wikilink Citations come from this parse too.** They are stored like the other sources, not derived from the metadata cache.

### What a parse excludes

Code (fenced, indented, inline), math (`$…$`, `$$…$$`), `%%` comments and frontmatter are excluded for every source. **The index records what the rendered and exported document references.** Obsidian's backlinks include links inside `%%`. We treat that as Obsidian's flaw and do not copy it. Frontmatter properties are metadata, so their links are not recorded.

### The parser

- **Trimmed `@lezer/markdown`,** a dependency of `packages/citations`.
  - Remove only the inline presentation parsers `Emphasis`, `HardBreak`, and `Entity`. Keep every block parser so headings, rules, and reference definitions preserve the boundary before indented code.
  - Keep `HTMLBlock` so a wikilink in raw HTML stays unindexed, as in the remark-obsidian parity corpus. Keep `HTMLTag` to parse `<url>` autolinks.
  - GFM stays off, so bare URLs are not links.
- **Obsidian-specific extensions only where they change extraction:**
  - wikilinks and embeds (one line, `\` does not escape)
  - `$`/`$$` math (`$` does not open before a digit or a space; `\$` escapes)
  - frontmatter, which opens on a first line of exactly `---` and does not count if never closed
  - `%%` comments, a post-pass outside code nodes, because a comment pairs its markers across container boundaries
- **Reference for Obsidian's behaviour:** `quartz-community/remark-obsidian`, which is tested against Obsidian 1.14.
- **Lezer quirk:** `[@key]` parses as a `Link` with no `URL` child. The scanner treats such a link as text, and the Pandoc grammar reads the text ranges.
- **Retired:** `scanDocumentCitations`, `maskExclusions` and `maskWikilinks` leave the index and export paths. The editor's single-line lookup (`editor-lookup.ts`) stays synchronous on the main thread.

### Who owns what

- **The worker parses notes and keeps the store.** It is a new embedded worker, separate from ZoteroReads, and long-lived from layout-ready. On failure it restarts with backoff, and there is no main-thread fallback.
- **The renderer owns everything else:**
  - intake: `changed` text, `deleted`, `rename`, and the backfill walk through `cachedRead`
  - generations: a later `changed` makes an in-flight result for that path stale
  - the stat fields and key maps of each note, restored from the worker's store after each worker start; a reader that needs positions reads the records of the paths that the key maps name
  - The backfill keeps a bounded number of requests in flight.

### The store

- **Versioning.** A `SCHEMA_VERSION` bump discards the old records once. After that, a grammar fix bumps `scannerRevision` instead. Stale records keep serving until the backfill rescans them, the same way an mtime or size mismatch is handled.
- **Clearing.** Reset Citation Index clears the store.

Use one IndexedDB database per Obsidian app ID and update one path record at a time. Record the file's modification time and size at scan time. The store is derived, so a missing record costs a rescan. A schema upgrade recreates the store, and the backfill reconstructs it. Register both schema and scanner versions for the release check. [Citation store](../../packages/citations/src/worker/citation-index/store.ts) · [Format version registry](../../packages/scripts/lib/format-versions.ts)

### Resolution and membership

- **Lookup on demand.** `CitationLookupRequest` gains `annotationKeys`. ZoteroReads answers them against the published revision as `{parent Item Indexed Key, citekey}` or missing. Occurrences stay raw.
- **New choice.** **Annotation Citations** joins Pandoc Citations and Wikilink Citations as a Document Citation Set choice. The current setting defaults to off.
- **Export.** Pandoc export reads the worker's parse and cites exactly the worker's citations. A Pandoc `Cite` the worker did not report renders as its source text. Export drops each worker-reported `%%` comment, preserving a blank line for whole-line block comments and joining the surrounding text for inline comments. What export emits for an Annotation Citation is left to a follow-up issue linked to [#1678](https://github.com/aidenlx/zotlit/issues/1678). Until then export leaves the link untouched.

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

## Worker build and measurement

Keep the service span and skip transport spans because the latter add work during backfill.

Run the host benchmark on an idle machine with `mise exec -- pnpm --filter @zotlit/obsidian bench src/services/citation-parse/scan-pipeline.bench.ts`.
