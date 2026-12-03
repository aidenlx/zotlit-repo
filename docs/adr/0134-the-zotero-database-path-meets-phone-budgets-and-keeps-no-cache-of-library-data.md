# The Zotero database path meets phone budgets and keeps no cache of library data

Decided in issue #501.

## Context

A researcher opens ZotLit on a phone with a library of 1,000 to 100,000 Items. Earlier optimization rounds improved one cost at a time: PR #445 bounded the memory of the online library's Worker, and its first sync became 28 % to 37 % slower. Some code kept library data to hide a cost: Annotation lists kept for five minutes after their last surface, a statement LRU in each connection, and memos in JavaScript. Each kept copy needs its own invalidation.

## Decision

- **Phone budgets.** A change to the database path (sync, refresh, query, search, index) is judged on a phone at 1,000, 10,000 and 100,000 Items: each interface block lasts at most 50 ms, each stop of a Worker lasts at most 100 ms, a Citation Suggester answer takes at most 50 ms (p95) for each key, and peak memory stays within the Worker memory budget of #445. A gain in one measure with a loss in another is a decision of the maintainer, with both numbers.
- **Bounded turns.** Each statement reads a bounded window in its own Worker turn. One statement over the whole Library stops the phone Worker for more than 100 ms (#704).
- **No cache of library data.** A read keeps library data only while a surface holds it or work uses it. A cost is removed at its cause; a cache is the last resort and needs the word of the maintainer.
- **Two accepted exceptions.**
  - **The citation answer cache.** A Held Read of Citation Lookup answers and of Document Citation Text expires five minutes after its last observer leaves ([ADR 0060](0060-held-reads-are-realized-on-tanstack-query-core.md), [ADR 0125](0125-citation-index-maps-stay-in-the-worker-and-publish-requested-answers.md)). The editor and graph render hooks stay synchronous by reading these view-owned answers.
  - **The scan reuse of #437.** The Item Query text sweep keeps the last completed answer of each library revision, within one 32nd of the Worker memory budget (`packages/item-query/src/text-sweep.ts`). A revision that moves no longer matches the kept answer, so the next query scans again, and the byte limit evicts old entries. A saved query does not scan the library again after a commit that leaves its library unchanged.

## Considered options

- **Time-based retention of Annotation lists** (`UNHELD_RETENTION`, five minutes), removed in #677 and #681. The kept list hid the cost of the read and needed an invalidation rule for each writer.
- **A statement LRU in each connection and JavaScript memos** (collection map, group, tag and user), removed in #662. One statement for each constant SQL text, owned by the connection, and one recursive statement replaced them.
- **One statement over the whole Library**, which stops the phone Worker for more than 100 ms (#704). Windows of Item IDs in separate Worker turns replaced it.

## Consequences

- A reader who finds windowed statements or dropped retention fixes the cost at its cause. A new cache needs the word of the maintainer and an invalidation contract in each package that holds data (`annotations`, `db`, `zotero-reads`).
- `scale.test.ts` of the annotation repository holds the rule: a list with no hold is gone once its read, refresh or write settles (`packages/annotations/src/obsidian/annotation-repository/scale.test.ts`).
