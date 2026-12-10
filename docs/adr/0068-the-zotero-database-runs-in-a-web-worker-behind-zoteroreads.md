# The Zotero database runs in a Web Worker behind ZoteroReads

Every read of the Zotero database ran on Obsidian's main thread. On a 10,000-item library in Obsidian 1.14.4, the item index build in 50-item slices still stalled a frame for 50–53 ms, and one read without slices blocked for 7.8 s; the same build in a worker kept the longest frame gap at the idle floor with no long tasks, for the same total time. The database therefore lives in one Web Worker that owns the connection, the Read Mode, the refresh and the file watchers. The renderer reads it only through **ZoteroReads**, an Effect RPC group of use-case operations that each return a plain bundle; reads that need one database state share a Snapshot, which holds one connection for the life of its stream.

## Considered Options

- **Keep the reads on the main thread and slice them finer**: the 50-item build still stalls frames, and each consumer repeats its own chunk size, generation counter and yield.
- **One "run this query" RPC**: the renderer would make many round trips for each use case, and their data would not share one database state.
- **Node `worker_threads`**: a Web Worker in Obsidian already has Node integration, and the Effect platform supplies its spawner and runner.

## Consequences

- Every database read is asynchronous.
- Renderer and worker Effects run on the `MessageChannel` scheduler of `@zotlit/plugin-kernel`. Electron exposes Node's `setImmediate` inside the worker, and Effect's automatic choice of that API can starve browser messages and timers even between yielded slices.
- A new read copy is served before its `PRAGMA quick_check` runs (in a nested Web Worker in Obsidian, in process in the Node adapter), and the full `integrity_check` runs only after a read fails with `SQLITE_CORRUPT` or `SQLITE_NOTADB`. On Zotero databases of the real schema, the full check took 16 s at 50,000 Items and up to 95 s at 200,000, most of it on the full-text word index that ZotLit does not read; so a copy damaged in transit is served until its quick check fails and a refresh replaces it.
- When the read copy is placed beside the Zotero database, its folder is `.zotlit-db-reads`: the leading dot hides it in ordinary listings, and the name tells which tool wrote it. The startup sweep keeps a read copy whose process still exists, including a process that refuses the signal-zero probe with `EPERM`.
