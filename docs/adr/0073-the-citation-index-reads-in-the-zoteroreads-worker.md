# The Citation Index reads in the ZoteroReads worker

The Citation Index shares the ZoteroReads worker ([ADR 0068](0068-the-zotero-database-runs-in-a-web-worker-behind-zoteroreads.md)) with item search ([ADR 0124](0124-item-search-runs-in-the-zoteroreads-worker-through-search-items.md)). Complete citation maps stay in the worker, the renderer holds requested answers, views own query-core observations, and Document Citation Text retains its captured answer while its document is open in a workspace leaf ([ADR 0125](0125-citation-index-maps-stay-in-the-worker-and-publish-requested-answers.md)).

## Why

Each worker prepared its own read copy at every refresh. Every Read Mode makes an owned copy, including Immutable Source. Without reflink support, two workers write two full byte copies. One source needs one copy per refresh.

The earlier two-worker isolation experiment removed the production page bound. The production query plan itself caused the long sparse-Library page: it scanned every `itemData` row between two itemIDs across all Libraries and fields, then filtered the rows. A small Library with Items at both ends of the range could block one statement for 64 ms.

The [#1439 probe](https://github.com/aidenlx/zotlit/issues/1439) used 100,000 Items:

| Layout                                                    | Production-bound `getCitekeyPage` | One walk across every Library, 2,000-itemID windows |
| --------------------------------------------------------- | --------------------------------- | --------------------------------------------------- |
| Four interleaved Libraries, all Items keyed               | 420 ms total; 4.4 ms maximum page | 60 ms total; 1.9 ms maximum page                    |
| Small Library with Items at both ends of the itemID range | 64 ms maximum page                | 1.7 ms maximum page                                 |
| One Item in 1,000 keyed                                   | —                                 | 8 ms total; 0.2 ms maximum page                     |

[#1440](https://github.com/aidenlx/zotlit/issues/1440) measured three full walks per window size, with 15 fields per Item after adding 11 shared-value fields. The sparse layout kept Library 4's ten lowest and ten highest itemIDs. Total is the mean per walk; p50 and maximum cover all three walks, without a warm-up walk.

| Layout | Window | Windows/run | Total ms | p50 ms | Maximum ms |
| ------ | -----: | ----------: | -------: | -----: | ---------: |
| Dense  |    500 |         202 |   116.29 |   0.52 |       3.65 |
| Dense  |  1,000 |         101 |   119.30 |   1.08 |       3.56 |
| Dense  |  2,000 |          51 |   116.55 |   2.07 |       6.89 |
| Dense  |  5,000 |          21 |   108.13 |   5.22 |       7.22 |
| Sparse |    500 |         202 |   113.52 |   0.51 |       5.61 |
| Sparse |  1,000 |         101 |   111.02 |   1.04 |       3.08 |
| Sparse |  2,000 |          51 |   126.60 |   2.15 |      13.10 |
| Sparse |  5,000 |          21 |   112.84 |   5.41 |       9.46 |

The selected window is 1,000 itemIDs: the largest tested size with a maximum below 8 ms in both layouts. These measurements included other validation jobs. The smaller window preserves margin under that load.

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

## Measurements

Each design had three desktop runs. Each run covered three refresh rounds over 100,000 Items.

All six Citation Index measurements passed the renderer limits of p99 ≤ 16 ms and maximum ≤ 32 ms. Item search still has a refresh spike; resolving it remains separate work.

CDP sampled used JavaScript heap every 25 ms. The one-worker design reduced the median sum of sampled worker peaks; before and after values vary with garbage collection. These runs do not measure native SQLite memory or disk-copy throughput.

## Snapshot ownership and resolution

The worker scope owns the shared citation build and its connection borrow. A lookup caller owns only its wait, so interrupting the first caller does not discard a build other callers still need. Publish complete snapshots without mutating them after publication. Forward resolution follows Library Scope and orders candidates by canonical Library order then item id. Narrowing the scope can make an ambiguous key unique. Reverse resolution takes an exact Indexed Key and covers all local Libraries.

Construction and comparison share a 4 ms cooperative work budget. The loops check the deadline every 128 steps so they can yield without creating an Effect per row. A rebuild on the same database that answers both lookup directions identically retains the previous snapshot and revision.

Read native citation keys in ascending Item ID order so duplicate keys resolve consistently across rebuilds. For a bounded read, apply the citation-key field predicate outside the indexes with unary plus so SQLite uses the Item ID range and avoids a page sort.
