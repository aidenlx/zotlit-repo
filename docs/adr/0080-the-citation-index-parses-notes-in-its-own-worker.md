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

- **Trimmed `@lezer/markdown`,** already a dependency of `packages/citations`.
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

Index delimiter runs per paragraph to avoid rescanning a suffix for repeated unmatched openers of the same width. Consume runs of plain characters together and skip the parse for simple prose with no possible references or export ranges. When display math in a container has no closer, restore the original block structure so later code still masks its citations. Inline code and links keep ownership of their dollar signs.

Decode Markdown link punctuation and character references in one pass so an escaped ampersand cannot start a new reference. Leave invalid percent encoding literal. Treat a no-break space before a quoted title as a separator. Give the shared Annotation classifier the destination after the caller parses the Markdown syntax. Keep a link label masked while recording any nested images or wikilinks.

Return unresolved occurrences with half-open UTF-16 positions. Retain raw links before Citation eligibility and complete Pandoc groups for author-in-text rendering. Export-only ranges are transient. Preserve container prefixes when export adds a blank line before a fence. Mask code before pairing `%%` markers across quote and list boundaries, and merge overlapping ranges before copying the text so each span appears once.

### Who owns what

- **The worker parses notes and keeps the store.** It is a new embedded worker, separate from ZoteroReads, and long-lived from layout-ready. On failure it restarts with backoff, and there is no main-thread fallback. An `Index` request carries `{path, generation, text}` with the file's modification time and size. The worker scans the note, compares it with the stored record, writes a changed record, and answers the key changes and a digest of the note's key set. When only positions moved, the answer also says whether the citations changed (`citationsChanged`) and, when only positions moved, carries shift runs ([#735](https://github.com/aidenlx/zotlit-repo/pull/735), [#744](https://github.com/aidenlx/zotlit-repo/pull/744)): a held answer whose anchors match the run moves by it and reads nothing, and any other held answer reads the note once ([answer](../../packages/citations/src/worker/citation-parse/rpc.ts) · [follower](../../packages/citations/src/obsidian/citation-text/service.ts)).
- **The renderer owns everything else:**
  - intake: `changed` text, `deleted`, `rename`, and the backfill walk through `cachedRead`
  - generations: a later `changed` makes an in-flight result for that path stale
  - the stat fields and key maps of each note, restored from the worker's store after each worker start; a reader that needs positions reads the records of the paths that the key maps name
  - The backfill keeps a bounded number of requests in flight.

### The store

- **Record shape.** One record per file: `{path, mtime, size, scannerRevision, citekeys, wikilinks, malformedWikilinks, annotations, malformedAnnotationCitations, citations, citationDigest}`.
- **Versioning.** A `SCHEMA_VERSION` bump discards the old records once. After that, a grammar fix bumps `scannerRevision` instead. Stale records keep serving until the backfill rescans them, the same way an mtime or size mismatch is handled.
- **Clearing.** Reset Citation Index clears the store.

Use one IndexedDB database per Obsidian app ID and update one path record at a time. Record the file's modification time and size at scan time. The store is derived, so a missing record costs a rescan. A schema upgrade recreates the store, and the backfill reconstructs it. Register both schema and scanner versions for the release check. [Citation store](../../packages/citations/src/worker/citation-index/store.ts) · [Format version registry](../../packages/scripts/lib/format-versions.ts)

### Resolution and membership

- **Lookup on demand.** `CitationLookupRequest` gains `annotationKeys`. ZoteroReads answers them against the published revision as `{parent Item Indexed Key, citekey}` or missing. Occurrences stay raw.
- **New choice.** **Annotation Citations** joins Pandoc Citations and Wikilink Citations as a Document Citation Set choice. The current setting defaults to off.
- **Export.** Pandoc export reads the worker's parse and cites exactly the worker's citations. A Pandoc `Cite` the worker did not report renders as its source text. Export drops each worker-reported `%%` comment, preserving a blank line for whole-line block comments and joining the surrounding text for inline comments. What export emits for an Annotation Citation is left to a follow-up issue linked to [#1678](https://github.com/aidenlx/zotlit/issues/1678). Until then export leaves the link untouched.

### Evidence

- **Performance gate.** A committed benchmark (10k, 100k and 1M characters; dense and sparse; with and without links) must show:
  - linear parse time
  - under about 100 ms in the worker for a 1M-character note
  - fixture backfill main-thread CPU time worker/legacy ≤ 1.0, and wall time worker/legacy ≤ 1.6. A researcher feels work on the main thread; the backfill runs once in the background, so its wall time only guards against a regression. On unchanged code, a whole run reaches a wall ratio of 1.40 to 1.45 when the worker thread is slow; an edit that parses on the main thread gives 1.79 to 1.95, so 1.6 lies between them. Each ratio is the median of five in-process comparisons; each comparison divides the worker median by the legacy median, with three warm-ups and 15 measured samples per path. On the reference machine of [ADR 0116](0116-e2e-timing-limits-use-a-reference-machine.md), ten runs at a load from 2.0 to 2.5 gave a CPU ratio of 0.932 (0.900 to 0.948) and a wall ratio of 1.199 (1.155 to 1.224) on 96 notes. Twenty later runs at a load from 2.4 to 3.7 gave a CPU ratio from 0.877 to 0.963; 17 gave a wall ratio from 1.120 to 1.234, and 3, with a slow worker thread, gave 1.399 to 1.446.
  - under 2 ms of renderer work (post plus apply) per `changed` at 100k characters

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

The worker serves the same stateless RPC parse handler as the in-process path. Keep the service span and skip transport spans because the latter add work during backfill. Launch the server at the worker lifetime boundary.

Encode the scanner's record once as JSON. RPC carries the string in its success envelope, and the plain client decodes it once. Citation Index requests collect and return citekeys, Wikilink Citations, Annotation Occurrences, and malformed Citations. Full parse requests also collect links, source ranges, and Pandoc citation details.

Each connection owns one worker and one RPC client. RPC owns request IDs, replies, and interruption. Parse requests transfer no owned buffers. The platform layer only sends a port close message, so the connection Scope revokes the object URL and terminates the dedicated worker itself. A worker can die while no parse waits, so worker errors and message errors end the connection at any time. Buffer early messages until the RPC listener is attached.

Each connection carries the availability wait of its replacement, so a request that fails on a dead connection retries on the replacement. The attempt and its deadline run in the client lifetime Scope, so a caller that abandons a note cannot prevent recovery from a stalled worker. Instrument codec encoding in the send fiber for benchmarks. Leave the unobserved codec on the production path.

Run the host benchmark on an idle machine with `mise exec -- pnpm --filter @zotlit/obsidian bench src/services/citation-parse/scan-pipeline.bench.ts`. `pnpm e2e:performance` runs it after the desktop journeys, when their Run Container is gone and the 1-minute load is under 6. It gives no verdict (exit 75) when the machine does not settle in 5 minutes. A 10x increase in note size permits a 15x increase in median parse time.

The backfill comparison runs the production path. The renderer's parse client sends `Index` to the parse worker, and the worker scans, compares and writes. Node has no IndexedDB, so the benchmark worker keeps the store in memory behind the same `CitekeyStore` port. The benchmark builds with `__DEV__` off, as a release does. The main-thread CPU time is the CPU time of the benchmark thread (`process.threadCpuUsage`). It does not count the time that the OS gives to other threads, so it varies less with load than the event-loop active time, which the benchmark also reports.
