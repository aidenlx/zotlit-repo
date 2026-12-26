# @zotlit/cloud-replica

A Worker script for ZotLit Cloud. It exports the Durable Object class `Replica`: one object keeps a copy of the Zotero libraries of one account, syncs it from the Zotero Web API, and answers ZotLit Query on it. The script has no public route. A Worker of ZotLit Cloud calls the object by RPC.

## Where a change goes

- `src/interface.ts`: the RPC interface. Each method takes and answers values that `JSON.stringify` keeps whole. The one exception is `parts` of `keepPdfText`, which are `Uint8Array`.
- `src/lifecycle.ts`: `step()` is the only function that changes the lifecycle of an object. Change the lifecycle there, add its row to `lifecycle.test.ts`, and run `interleaving.test.ts`.
- `src/replica.ts`: the object, which runs the effects of its lifecycle one at a time, in order.
- `src/pdf-text-file.ts`: the file of the PDF texts. A rebuild of the library keeps it. `src/pdf-text-reads.ts` reads it for `searchPdfPages`, `query` and `read`.
- `src/answer.ts`: the answers of `query`, `values`, `schema`, `read` and `guide`. `read` is the answer of `zotlit:read` in `packages/query-views/src/worker/pdf-read/answer.ts`, which the desktop plugin gives too.
- `src/limits.ts`: each limit, with the Cloudflare limit or the measurement that it comes from. A limit that bounds the memory of a sync is a share of `BUDGET_BYTES`.
- `scripts/perf.ts`: measures the syncs of a workload case in workerd: `node --import ./packages/config/sql-register.ts apps/cloud-replica/scripts/perf.ts [case]`.

Before you change a slice, an alarm, a wait for a write, a query's stop, an erase or the PDF texts, read [`docs/sync-and-query.md`](docs/sync-and-query.md): workerd and Cloudflare behave there in ways that the code does not show.

Before you change `scripts/pack.ts`, `scripts/store.ts` or a workflow of the Cloud Replica Build, or to fetch and check a build, read [`docs/build-store.md`](docs/build-store.md).

## Hard limits

- The script holds no private code and calls no private service.
- The Zotero API key lives in memory for one sync only. It is an argument of `sync`. It never goes to storage, to a log, to an error message or to an answer. `src/key.test.ts` searches each row and each captured line for it.
- No deploy from this repository.
- A change of the replica schema or the Zotero vocabulary version changes the stamp of the store (`replicaStamp` of `@zotlit/db`), and is a rebuild of each cloud copy: each account downloads its library again at its next sync. A bump of the engine in zotlit-cloud that crosses such a change must say so in its pull request. A new search index version or tokenizer version keeps the stamp: the next sync builds the search index again in the copy, and asks Zotero for no item.
- A change of `RECORD_VERSION` (`@zotlit/db/pdf-record`) removes the PDF texts of each cloud copy when the object opens them, and each plugin uploads them again. Say so in the pull request of the engine bump too.
- The script needs the compatibility flags `nodejs_compat` and `fetch_redirect_error` (the Zotero Web API client of `@zotlit/web-library` sends `redirect: "error"`). `COMPATIBILITY` in `scripts/bundle.ts` holds them, and the manifest of each build names them.

## Tests

`pnpm exec turbo run test --filter=@zotlit/cloud-replica`, or `pnpm exec vitest run <file>` in this folder. The tests run `TestReplica` of `src/__fixtures__/worker.ts` in Miniflare against the fake Zotero API of `@zotlit/web-library`.

A test seam goes in `ReplicaHooks`, the third argument of the constructor, and not in a method: workerd answers over RPC each method of the prototype of the class, `protected` or not, so a method is open to each Worker that binds the class.
