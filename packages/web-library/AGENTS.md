# @zotlit/web-library

## Where a change goes

- The order of a pass and the retry steps follow the Zotero desktop client at commit 213b0d7d7 (`chrome/content/zotero/xpcom/sync/syncEngine.js`, `syncAPIClient.js`). Cite that source when you change one. Two rules are ZotLit's own: `Backoff` pauses on any answer (the desktop client reads it only on a success), and a burst of refusals takes one step of the wait.

## Invariants

A change keeps each of these; the named case of `src/download.test.ts` holds it.

- A group list is trusted only when its number of entries equals its `Total-Results` header, which the Zotero dataserver sends for `format=versions` and counts after it drops the groups the key cannot see; any other answer fails the sync before a staged pass is reused or a removal is staged ("shorter than its Total-Results").
- A change of the key's note permission compares the library in full, because the library version does not change with it ("note permission").
- A pass lists collections, then top-level items, then notes, then attachments, then annotations, one version list each, and downloads one list only after the list before it is stored, so each parent arrives before its children ("so each parent arrives first"). The desktop client lists only the top-level items first; the other lists are ZotLit's own.

## Tests

The fake API must answer as the real API does, including what a key may not read; `src/__fixtures__/fake-zotero-api.test.ts` holds it to the real records of the public group and to the documented behaviour, and each rule there cites its source.
