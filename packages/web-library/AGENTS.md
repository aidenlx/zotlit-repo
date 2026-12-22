# @zotlit/web-library

## Where a change goes

- The order of a pass and the retry steps follow the Zotero desktop client at commit 213b0d7d7 (`chrome/content/zotero/xpcom/sync/syncEngine.js`, `syncAPIClient.js`). Cite that source when you change one. Two rules are ZotLit's own: `Backoff` pauses on any answer (the desktop client reads it only on a success), and a burst of refusals takes one step of the wait.

## Tests

The fake API must answer as the real API does, including what a key may not read; `src/__fixtures__/fake-zotero-api.test.ts` holds it to the real records of the public group and to the documented behaviour, and each rule there cites its source.

`node --import @zotlit/config/sql-register scripts/request-census.ts` counts the requests of a first sync, a later sync and a sync with no change against the fake API, by request shape. Use it for a claim about the request volume of a case; `--help` gives the cases. The committed budget of the request volume is the gate of `@zotlit/plugin-services` (`pnpm check:requests`).
