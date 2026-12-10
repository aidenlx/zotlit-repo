# Item search runs in the ZoteroReads worker through `SearchItems`

Item search behind the Citation Suggester, the quick switcher, and every Item picker runs in the ZoteroReads Web Worker behind one operation, `SearchItems`, backed by the SQLite full-text index and Search Tokenizer of [ADR 0122](0122-item-search-has-one-engine-a-sqlite-full-text-index-with-the-search-tokenizer.md).

The renderer sends the local IDs of the Libraries in Library Scope, the query, and a limit, and receives the shown part of each `Item` with title highlight ranges in rank order. No score crosses the wire, and `IndexItems` and `IndexSignature` stay out of the ZoteroReads contract. The worker owns the search lifecycle, index identity, and hydration against the same read copy so results always describe one state.

## Considered Options

- **Worker-side MiniSearch index with the `jieba-wasm` Chinese Segmenter**: we ran MiniSearch inside the worker with a `jieba-wasm` Managed Binary in the Resource Pack (and `Intl.Segmenter` fallback), and dropped it in [ADR 0122](0122-item-search-has-one-engine-a-sqlite-full-text-index-with-the-search-tokenizer.md) because one SQLite FTS5 index with the Search Tokenizer handles every library source and CJK segmentation without maintaining a second in-memory index or `jieba-wasm` realm state.
- **Renderer-side index streaming `IndexItems` slices**: kept index heap (~100 MB at 100,000 items), build CPU, and worst-case queries on the main thread, causing GC pauses during large operations. Dropped in favor of worker ownership.
- **Borrowing `cm-chs-patch`'s `cut` function**: a third-party runtime function cannot cross into a worker and should not govern search quality.
- **Lean hits with renderer-side hydration**: adds a second round trip per keystroke with no caller that wants unhydrated hits.
- **Explicit index handles (`OpenIndex`, `Search`, `Reindex`)**: adds four operations when all pickers share one facade.
- **Timer-based yields (`setTimeout(0)`) between slices**: nested-timer clamping added 38–40 % build time compared to `Effect.yieldNow`.

## Consequences

- Where the database has no `clientVersion` columns, the change mark falls back to second-precision `clientDateModified` and scans the boundary second again, accepting the rare missed change around a refresh or a `skipAll` Zotero write.
