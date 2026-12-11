# @zotlit/cloud-replica

A Worker script for ZotLit Cloud. It exports the Durable Object class `Replica`: one object keeps a copy of the Zotero libraries of one account (the Web Library Replica on the SQLite Engine, on a page store in the object's SQLite storage), syncs it from the Zotero Web API, and answers ZotLit Query on it. Its default handler answers 404: the script has no public route. A Worker of ZotLit Cloud calls the object by RPC.

## Where a change goes

- `src/interface.ts`: the RPC interface as types, and the schema of the request of `sync`. Each method takes and answers values that `JSON.stringify` keeps whole.
- `src/replica.ts`: the object. A sync runs in its alarm; a query reads the copy with no sync. `sync` decodes its request at the boundary and answers `invalid-request` for a wrong shape, with a reason that names the first wrong field and its rule and holds no value of the request. When `status()` has no copy (no sync ran, the first sync runs, or the first sync was refused or failed), `query`, `values` and `schema` answer at once with `ok: false`, the code `source-unavailable` and that status in `diagnostic.replica`. They open no reader, so `erase()` and `sync()` never wait for one. `erase()` records that the object holds no copy before its first await, and a read that waited while `erase()` started checks the state again, so no reader opens over rows that `erase()` deletes.
- `src/answer.ts`: the CLI answers (`zotlit:query`, `-values`, `-schema`, `-guide`) over a ZoteroReads connection.
- `src/limits.ts`: the memory budget, the held-commit limit and the chunk caches.
- `scripts/bundle.ts`: bundles a Worker script for workerd. `node scripts/bundle.ts` writes `dist/`.
- `scripts/perf.ts`: measures the first, later and no-change syncs of a workload case in workerd: `node apps/cloud-replica/scripts/perf.ts [case]` (default `large@1#1/scattered-edits`). It gives requests, rows written, wall time, the CPU time of the workerd process, the peak of the isolate's memory from the V8 inspector, and the size of each WebAssembly memory. With `GC_BEFORE_SAMPLE=1`, each memory sample comes after a garbage collection, so the peak counts live memory, and the times include the collections.

## Hard limits

- The script holds no private code and calls no private service.
- The Zotero API key lives in memory for one sync only. It is an argument of `sync`. It never goes to storage, to a log, to an error message or to an answer. `src/key.test.ts` searches each row and each captured line for it.
- No deploy from this repository.
- The script needs the compatibility flags `nodejs_compat` and `fetch_redirect_error` (effect's fetch client sends `redirect: "error"`). `src/__fixtures__/miniflare.ts` holds them.

## Tests

`pnpm exec turbo run test --filter=@zotlit/cloud-replica`, or `pnpm exec vitest run <file>` in this folder. The tests bundle `src/__fixtures__/worker.ts` (the class `TestReplica`, with the probes) and run it in Miniflare against the fake Zotero API of `@zotlit/web-library`. The Worker can fetch only the fake API, so no test calls api.zotero.org.
