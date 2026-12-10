# The Citation Index reads in the ZoteroReads worker

The Citation Index shares the ZoteroReads worker ([ADR 0068](0068-the-zotero-database-runs-in-a-web-worker-behind-zoteroreads.md)) with item search ([ADR 0124](0124-item-search-runs-in-the-zoteroreads-worker-through-search-items.md)). Complete citation maps stay in the worker, the renderer holds requested answers, views own query-core observations, and Document Citation Text retains its captured answer while its document is open in a workspace leaf ([ADR 0125](0125-citation-index-maps-stay-in-the-worker-and-publish-requested-answers.md)).

## Why

Each worker prepared its own read copy at every refresh. Every Read Mode makes an owned copy, including Immutable Source. Without reflink support, two workers write two full byte copies. One source needs one copy per refresh.

The earlier two-worker isolation experiment removed the production page bound. The production query plan itself caused the long sparse-Library page: it scanned every `itemData` row between two itemIDs across all Libraries and fields, then filtered the rows. A small Library with Items at both ends of the range could block one statement for 64 ms.

The selected window is 1,000 itemIDs: the largest size tested in [#1440](https://github.com/aidenlx/zotlit/issues/1440) with a maximum below 8 ms in both layouts. These measurements included other validation jobs. The smaller window preserves margin under that load.

## Decision

- **One worker, one connection, one read copy per refresh.** The Citation Index borrows the ZoteroReads connection. An older connection can remain alive while an existing Snapshot holds it.
- **Bound each statement by itemID.** `getCitekeyWindow` walks 1,000-itemID windows across every Library. Unary `+` on `fieldID` pins the itemID range plan. The regression test checks `sqlite_autoindex_itemData_1` and the absence of a temporary B-tree; removing `+` selects `itemData_fieldID` and fails the test.
- **Use the borrowed client as the freshness token.** An answer is current when `published.client === client`. A read after a connection change waits for the current rebuild. Equal rebuilds keep the published revision.
- **Return one requested answer.** `CitationLookup({ scope, citekeys, indexedKeys })` returns one revision and the requested resolutions, or `DbUnavailable`. Unavailable remains distinct from a successfully missing key.
- **Keep source ownership in ZoteroReads.** Its connection change feed drives reads. `CitationRefresh`, the citation worker role, and the renderer generation relay are removed.

## Considered Options

- **Keep a dedicated worker and share one read copy across workers.** Rejected. This adds cross-worker copy lifetime management. The bounded query removes the measured reason for a separate citation thread.
- **Keep a dedicated worker with two read copies.** Rejected. Each refresh duplicates disk use and copy I/O.

## Consequences

A ZoteroReads worker failure also stops citation answers. That failure already stops every other database read. Refresh recovers the worker and both indexes.

The citation maps share the worker heap with the Item Index. Citation answers and Item search use one database state again. The renderer continues to retain only the answers its consumers request.
