# @zotlit/cloud-replica

A Worker script for ZotLit Cloud. It exports the Durable Object class `Replica`: one object keeps a copy of the Zotero libraries of one account (the Web Library Replica on the SQLite Engine, on a page store in the object's SQLite storage), syncs it from the Zotero Web API, and answers ZotLit Query on it. Its default handler answers 404: the script has no public route. A Worker of ZotLit Cloud calls the object by RPC.

## Where a change goes

- `src/interface.ts`: the RPC interface as types, and the schema of the request of `sync`. Each method takes and answers values that `JSON.stringify` keeps whole.
- `src/lifecycle.ts`: the lifecycle of an object as one value, and `step()`, the only function that changes it. For each event, `step()` gives the next value and the effects to run. Change the lifecycle there, add its row to `lifecycle.test.ts`, and run `interleaving.test.ts`.
- `src/replica.ts`: the object. It runs the effects of its lifecycle one at a time, in order. A sync runs in its alarm; a query reads the copy with no sync. `sync` decodes its request at the boundary and answers `invalid-request` with the rule of the first wrong field. When `status()` has no copy (no sync ran, the first sync runs, the first sync was refused or failed, or an erase runs), `query`, `values` and `schema` answer at once with `ok: false`, the code `source-unavailable` and that status in `diagnostic.replica`. A read that has a copy takes its reader in the order of the effects, so an erase waits for each read that started before it. When an effect fails, the object calls `ctx.abort()` and starts again from its last write.
- `src/answer.ts`: the CLI answers (`zotlit:query`, `-values`, `-schema`, `-guide`) over a ZoteroReads connection.
- `src/limits.ts`: the memory budget, the held-commit limit and the chunk caches.
- `scripts/bundle.ts`: bundles a Worker script for workerd. `node scripts/bundle.ts` writes `dist/`.
- `scripts/perf.ts`: measures the first, later and no-change syncs of a workload case in workerd: `node apps/cloud-replica/scripts/perf.ts [case]` (default `large@1#1/scattered-edits`). It gives requests, rows written, wall time, the CPU time of the workerd process, the peak of the isolate's memory from the V8 inspector, and the size of each WebAssembly memory. With `GC_BEFORE_SAMPLE=1`, each memory sample is the lower of two readings, each after a garbage collection, so the peak counts live memory between tasks, and the times include the collections. A sample waits until the running task ends, so the peak does not include memory that a task holds while it runs. The peak does not include the WebAssembly memories.

## The lifecycle

| Phase (`status()`)                           | `sync`                                           | `erase`                                                          | alarm                     | end of the sync                                              | end of the erase                                                                                   |
| -------------------------------------------- | ------------------------------------------------ | ---------------------------------------------------------------- | ------------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| `idle` (the last outcome, or `never-synced`) | `waiting`: save `started`, set the alarm, answer | `erasing`: close the source, delete all                          | answer                    | -                                                            | -                                                                                                  |
| `waiting` (`syncing`)                        | join                                             | `erasing`: close the source, delete all; the sync does not start | `syncing`: start the sync | -                                                            | -                                                                                                  |
| `syncing` (`syncing`)                        | join                                             | `stopping`: stop the sync                                        | answer                    | `idle`: save the outcome, close the source, answer the alarm | -                                                                                                  |
| `stopping` (`never-synced`)                  | wait; the sync starts after the erase            | wait; a sync asked for before it does not start                  | answer                    | `erasing`: delete all                                        | -                                                                                                  |
| `erasing` (`never-synced`)                   | wait; the sync starts after the erase            | wait; a sync asked for before it does not start                  | answer                    | -                                                            | `idle`, or `waiting` when a sync was asked for (save `started`, set the alarm): answer each caller |

The calls `sync` and `erase` answer when their effects ran: `sync` after the alarm is set, `erase` after each row is removed. When the object starts, a stored `started` becomes `failed` with the reason of a stop. A stop before `deleteAll()` keeps the copy: `erase()` gave no answer, and the next `erase()` removes it.

## Hard limits

- The script holds no private code and calls no private service.
- The Zotero API key lives in memory for one sync only. It is an argument of `sync`. It never goes to storage, to a log, to an error message or to an answer. `src/key.test.ts` searches each row and each captured line for it.
- No deploy from this repository.
- The script needs the compatibility flags `nodejs_compat` and `fetch_redirect_error` (effect's fetch client sends `redirect: "error"`). `src/__fixtures__/miniflare.ts` holds them.

## Tests

`pnpm exec turbo run test --filter=@zotlit/cloud-replica`, or `pnpm exec vitest run <file>` in this folder. The tests bundle `src/__fixtures__/worker.ts` (the class `TestReplica`, with the probes) and run it in Miniflare against the fake Zotero API of `@zotlit/web-library`. The Worker can fetch only the fake API, so no test calls api.zotero.org.

`src/interleaving.test.ts` runs each sequence of up to three calls of `query`, `sync` and `erase` from six start states, in one turn (`TestReplica.inOneTurn`) and in turns of their own, and stops the object before and after each effect of an erase and of the end of a sync (`TestReplica.stopAt`). It checks the invariants of the lifecycle after each one. `ReplicaWorker.holdKey` holds the requests of one key, so the sequences run at one time.
