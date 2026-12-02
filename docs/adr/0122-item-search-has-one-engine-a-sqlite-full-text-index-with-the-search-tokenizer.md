# Item search has one engine: a SQLite full-text index with the Search Tokenizer on every host

The ZoteroReads worker answers `SearchItems` ([ADR 0124](0124-item-search-runs-in-the-zoteroreads-worker-through-search-items.md)) from a SQLite full-text index for every library source: the Web Library Replica holds its index in the replica database, and the Zotero database file has a search index of its own for each vault on the device. The Search Tokenizer splits the words for indexing and for queries. On desktop it is the SQLite extension of the Resource Pack ([ADR 0132](0132-managed-binaries-ship-in-the-resource-pack-verified-by-accepted-hashes.md)); on Mobile it is a part of the SQLite engine. The same tokenizer gives the same words, the same results and the same highlighted title parts on each host and for each source, Chinese, Japanese and Korean text included.

## Why

The in-memory MiniSearch index with the Chinese Segmenter gave other results than the full-text index of the online library, held the whole index in worker memory for each session, and was built again at each start. Two engines meant two rankings to keep equal, and a Chinese Segmenter of 4 MB in the pack for one of them. One index on disk is built once, kept current from the change feed, and answers at once at the next start.

## Consequences

- **Search needs the Resource Pack on every source.** With no usable Search Tokenizer, search lists no items and shows one sentence for the state: pack not installed, pack too old or too new, pack damaged, a load that the system refuses, or a platform with no entry. An index that ZotLit could not complete shows its own sentence and names the **Search index** row. No second engine answers in its place.
- **The Chinese Segmenter leaves the pack.** ZotLit still removes the folder that versions before the Resource Pack downloaded it into (one-time cleanup; see [ADR 0132](0132-managed-binaries-ship-in-the-resource-pack-verified-by-accepted-hashes.md)).
- **A change of the tokenizer version builds the index again** on the first start after the update.
