# The Zotero database runs in a Web Worker behind ZoteroReads

The Zotero database lives in one Web Worker. The worker owns the connection (behind the driver-neutral `ZoteroDatabase` contract of [ADR 0086](0086-the-read-engine-takes-a-driver-neutral-client.md)), Read Mode selection, the source fingerprint, the file watchers, and the debounced single-flight refresh lane. The renderer reads the database only through **ZoteroReads**: an Effect RPC group of use-case operations such as `NoteSource`, `AnnotationSources`, `ItemsByIndexedKeys`, `DisplayRefs`, `SearchItems` ([ADR 0124](0124-item-search-runs-in-the-zoteroreads-worker-through-search-items.md)), and `CitationLookup` ([ADR 0073](0073-the-citation-index-reads-in-the-zoteroreads-worker.md), [ADR 0125](0125-citation-index-maps-stay-in-the-worker-and-publish-requested-answers.md)). Each operation composes the `@zotlit/db` queries inside the worker and returns a plain bundle; the renderer keeps the pure builds that need its resolvers. The renderer holds no database client type and opens no SQLite file.

Obsidian runs Web Workers with Node integration, so `node:sqlite` and `node:fs` load in the worker unchanged. One worker serves up to 1,024 concurrent requests. A `Changes` feed, a held Snapshot, and an open stream each occupy a slot for their whole life. The limit is high so normal use leaves slots available for short reads and liveness pings.

## Why

Every read used to run on Obsidian's main thread. On a 10,000-item library in Obsidian 1.14.4, the item index build cut into 50-item slices with a yield between them still stalled a frame for 50–53 ms and produced a 51–57 ms long task; one unsliced read blocked for 7.8 s. The same build on the worker keeps the longest frame gap at the idle floor (19 ms) with zero long tasks, at the same total time of about 5 s. Throughput is the same; the stall leaves the main thread.

The in-process adapter on the main thread blocked 614 ms for the 10,000-item index and about 1.4 s for a 100,000-id classify. The long task that remains at 100,000 items is the renderer handling one large message: the citekey snapshot of a whole library, and the 100,000 item ids that classify reads and sends back. The citekey snapshot now streams in slices, measured before that change; the classify id list is still one message.

## Decision

- **Snapshot replaces the renderer lease.** A Snapshot is a stream operation: the worker borrows the connection inside the stream's scope and emits one id, and every operation that names the id reads that connection. A Snapshot lives exactly as long as its stream, however long it goes unread. The stream ends when the lease is disposed (`await using`), when the scope of `snapshot` closes, when the garbage collector reclaims the reads of a lease that was never disposed, or when the client goes away. A refresh validates the new source first and then swaps it in, so a Snapshot keeps reading the old connection, which closes after its last borrower. The renderer's `acquireRead()` returns a lease bound to one Snapshot. The refresh gate no longer waits for leases.
- **Long reads stream in slices.** Large reads such as `AttachmentPathIndex`, `DisplayRefs`, `ItemFacets`, `NoteRefs`, and `ChildNoteRefs` stream from the worker, 500 items per slice by default (item search stays in the worker behind `SearchItems` per [ADR 0124](0124-item-search-runs-in-the-zoteroreads-worker-through-search-items.md), and full citation maps stay in the worker behind `CitationLookup` per [ADR 0073](0073-the-citation-index-reads-in-the-zoteroreads-worker.md) and [ADR 0125](0125-citation-index-maps-stay-in-the-worker-and-publish-requested-answers.md)). A slice runs a fixed set of batched SQLite queries, one per kind of row it needs, so the count does not grow with the ids in the slice. The only extra statement is one group lookup for each library that a stream reads for the first time. The renderer buffers no slice ahead: the worker reads the next slice after the consumer pulls the last, so an abandoned stream costs at most one slice. Slicing sets cancellation granularity and message size; it is not a frame budget. Cancellation is a fiber interrupt and lands at the next slice. The `MessageChannel` yield of [ADR 0050](0050-chunked-work-yields-via-messagechannel.md) stays for loops over the vault and the UI.
- **Held Reads serve the synchronous surfaces.** Library Scope, graph citation labels, the welcome readout, the attachment path index, and the annotation sidebar hold their last answer ([ADR 0054](0054-held-reads-serve-the-old-answer-until-a-fresh-read-replaces-it.md), [ADR 0060](0060-held-reads-are-realized-on-tanstack-query-core.md)) and refresh from the `Changes` stream.
- **Gesture-bound writes await one read.** Copy citation awaits `AnnotationSources`, renders, then calls `navigator.clipboard.writeText`. A refused write shows the copy-failed notice.
- **Typed values cross the boundary.** `DbUnavailable` and `SnapshotExpired` arrive as tagged errors; `Temporal.Instant` and `ReadonlyMap` fields cross through one Schema codec.
- **A failed worker degrades the database.** A worker error event, a broken `Changes` stream, or a worker that misses its liveness ping twice (a ping every 10 s with 15 s to answer, then a second ping with 5 s, so a timer that ran on through system sleep does not count) moves the service to `degraded` with a `DbUnavailable`; the next refresh spawns a new worker.
- **Tests use the in-process adapter.** The same handler layer runs on the calling runtime behind an in-memory RPC pair over `:memory:` fixture databases. The End-to-end Run proves the real transport.

## Considered Options

- **Keep the reads on the main thread and slice them finer.** The 50-item build still stalls frames, and every consumer repeats its own chunk size, generation counter, and yield. **Rejected.**
- **One "run this query" RPC.** The renderer would compose dozens of round trips per use case, and data across them would not share one database state. **Rejected** in favor of use-case operations with Snapshots.
- **Node `worker_threads`.** A Web Worker already has Node integration in Obsidian, and the Effect platform supplies its spawner and runner. **Rejected.**

## Consequences

- Chromium's task queue is the default scheduler throughout Obsidian. The `@zotlit/plugin-kernel` Effect entry point supplies a cancellable `MessageChannel` scheduler to renderer and worker Effects, including synchronous factories that capture runtimes for later work. The RPC server, refresh work, and Item Index fibers inherit it. The Obsidian import lint rule enforces this boundary. Electron exposes Node's `setImmediate` inside the worker; Effect's automatic selection of that API can starve browser messages and timers even between yielded slices.
- Each new read clone is served once the bracket of its copy holds, and then passes `PRAGMA quick_check` in a temporary nested Web Worker, in the read scope of that clone. A newer clone or the end of the source interrupts the check and ends its Worker before the clone directory is removed. When the quick check of the served clone fails, the source logs the failure and starts a refresh that checks its clone before it serves it: a copy damaged in transit is replaced by the next clone. For a damaged source that refresh fails, the source reports `refresh-failed` and its state is degraded, and the clone that failed stays served, because the client before it was released at the swap. A refresh that follows a failed refresh also checks its clone before it serves it. The full `PRAGMA integrity_check` runs on the served clone when a read from it fails with `SQLITE_CORRUPT` or `SQLITE_NOTADB`, once for each clone. When the full check fails, the source logs the failure and refreshes from the Zotero database, and that refresh runs the full check on its new clone before it serves it, so a source that passes the quick check and fails the full check is rejected as for any failed refresh. When it passes, the clone stays in use. The checks run in a temporary nested Web Worker, so the synchronous SQLite operation keeps the interactive worker free to serve its held state. The verifier closes its handle, and the caller terminates the worker and revokes its URL on success, failure, interruption, or a 60-second timeout. The pure Node adapter performs the same checks in process, so there the check after the serve holds reads on that thread for its time. The bracket of the copy establishes the captured state; the checks establish its structural validity. Bytes written to the main file outside SQLite that leave its file state, its header, the WAL and the journal equal are seen at the next write.
- The checks follow measurements on Zotero databases of the real schema (Mac, Apple silicon, 2026-11-29). The full integrity check took 1.4 s, 16 s, 39 s and 72 to 95 s at 7,000, 50,000, 100,000 and 200,000 Items, most of it on the full-text word index, which ZotLit does not read. The quick check took 71 ms, 0.5 s, 1.0 s and 1.9 s on a file in the page cache. On a fresh reflink clone of the 400 MB database, the quick check took 1.9 to 3.1 s; on a byte copy, on a second check of the same clone, or after one sequential read of the clone (0.1 to 0.17 s), it took 0.56 to 1.1 s. A reflink clone gets one plain sequential read before its quick check, after it is served. Before a clone is served, a refresh reads 100 bytes of the main file for each observation, at most 128 KiB of a rollback journal, the WAL, and the copy: no pass over the main file with a reflink and one with a byte copy, in place of three (the SHA-256 of the main file, the copy or the read of the clone, and the quick check). On a Mac (Apple M4 Pro, load average 9, 2026-12-01; product functions, median of 3 processes) at 161 MB and 314 MB (50,000 and 100,000 Items): `snapshotSource` took 2.3 and 0.6 ms, `prepareRead("auto")` with a reflink 15.7 and 5 ms, `fs.copyFile` 67 and 162 ms, and the quick check of the copy 129 and 249 ms; at 314 MB with a 5 MB WAL held by a writer, 4.2 ms, 18 ms, 250 ms and 250 ms. On NTFS (Windows 10, 2026-12-01), the passes before the serve took 37 ms at 161 MB and 72 ms at 314 MB, against 382 and 743 ms with the digest of the main file and the quick check before the serve; the quick check of the copy, now after the serve, took 213 and 408 ms, and 104 ms on a 40 MB database of a real Zotero 9.0.6. That is the time for which a clone that fails its check is served.
- Every database read is asynchronous. Reads that need one database state share a Snapshot.
- The worker posts its log records at the plugin's log level to a `MessagePort` it gets with its spawn, and the renderer emits them into the plugin's logger. The port queues records until the renderer reads it; an RPC stream drops records sent before its subscription, and a raw `postMessage` on the worker breaks the RPC protocol.
- A worker crash can leave a read clone on disk. The renderer sweeps clones by owner after the worker connection closes. The startup sweep removes residue from dead processes.

## Deviations from the spec

- **Snapshot lifetime.** The spec gave an idle Snapshot a safety timeout in the worker. A timer cannot tell a leaked lease from a held one that goes quiet: it ended held leases, whose next read then failed with `SnapshotExpired`. The renderer now ends a leaked lease when the garbage collector reclaims its reads, and `await using` ends every other lease at its block's end.

When the read snapshot uses a parent beside the Zotero database, name it `.zotlit-db-reads`. The leading dot hides the working directory in ordinary listings and the name identifies the tool that wrote it. The placement decision lives in the desktop read-parent planner.

## Lifecycle and operation contracts

Subscribe to the lifecycle pubsub before reading the seed so events cannot fall between the current state and the live feed.

Items that vanish between index build and hydration are omitted, so the answer can be shorter than the limit.

The ping replies without borrowing a database so the renderer can check the worker's liveness independently.

## Renderer connection ownership

On a worker error, transport loss, or failed heartbeat, a host-scope fiber closes the failed connection and publishes degraded. It ignores an already-replaced connection and holds the connection permit through the transition so the next worker cannot report first. Each startup attempt has a bounded wait and a child scope, so cancellation or host shutdown releases its worker.

A worker can stop answering while its transport stays open and emits no error. The heartbeat uses two timeouts so an overdue first timer after sleep does not by itself trigger replacement. The browser adapter supplies a synchronous spawn callback and handles its message and error events directly, since these events deliver the close acknowledgment and failure reason at the DOM boundary.

Once all workers have ended, start the host's snapshot sweep with the shared owner tag and all database paths used by the connection. The detached sweep lets unload and respawn proceed.

The native service waits for the first Changes event, including a loading seed. It starts its first database read on the service scope so a loading database does not block layer acquisition.

## Worker connection ownership

A connection records the opened path and Zotero identity before the client starts serving. The key includes the path, account id, local user key, and server id. SQLite Library ids can refer to different Libraries in different databases.

Keep open and swap in one uninterruptible region so a new client always has an owner. Invalidate the old ref before awaiting disposal of an unused staged client, so a borrow in that interval can take the new client.

Register the Snapshot's cleanup before allowing interruption after its borrow succeeds. The attachment path stream advances with the last item id of its page, so it reads by keyset rather than offset.

Run one Configure at a time so the index settings, database rebind, and logging level follow the request order.

The Effect browser runner closes its endpoint as soon as the close request ends its run. Closing the real worker global scope at that point can discard queued finalizers and force the renderer to wait out its close timeout. The worker gives the runner an endpoint whose close is a no-op. Once the server finishes cleanup, the launch observer posts the shutdown acknowledgment and closes the global scope.

Collection paths stop at a parent absent from the live nodes, matching the boundary of the visible Zotero tree.

## Desktop Read Modes and snapshot placement

Zotero holds an exclusive SQLite connection while it runs. The Zotero 9 and earlier sources used a rollback journal. Zotero 10 uses WAL and sets exclusive locking before switching modes, so SQLite keeps the WAL index in memory. The adapter checks sidecars on disk instead of branching on Zotero's version. Auto never selects Full copy. A read-only SQLite URI allows the clone to create its own shared-memory sidecar and replay committed WAL rows. The copy does not need a shared-memory file from Zotero. [Zotero 10 database implementation](https://github.com/zotero/zotero/blob/10.0.0/chrome/content/zotero/xpcom/db.js#L1551)

Immutable Source also makes an owned snapshot, but copies the main database alone and opens it with SQLite's immutable URI option. A present or unstable WAL raises a freshness warning, since the main file can exclude transactions after the last checkpoint. SQLite's WAL commit markers determine which rows are visible.

Snapshot placement prefers system temp. Native reflinks need one volume. Keep temp as the sole candidate for an unknown device or a Windows network share, including its long UNC form. This avoids an extra byte copy over the network. Equal device ids do not guarantee reflink support.

Create a fresh child directory even when the parent exists, since recursive creation of an existing parent can succeed on a read-only mount.

With exclusive locking, as Zotero 9 and 10 use it, the header does not change at a commit, so the content marker of a commit is the WAL digest, or for a rollback journal the SHA-256 of the first 128 KiB of the journal, which holds the header sector and the first page record of the last transaction. Compare the journal digest in each observation and in the bracket of the copy: on NTFS two Zotero 9 commits about 12 ms apart can get equal timestamps on the main file and on the journal, and the bracket is the one guard before the clone is served. Compare destination content separately so the copy can have its own inode and timestamps. Include the full WAL digest before and after the copy and in the clone, since SQLite can reuse rolled-back tail frames at the same size and with the same header. An active rollback journal prevents accepting a copy. Retry an unstable snapshot in a fresh directory after a short delay. Keep the prior client if retries fail. In Obsidian, use a nested Web Worker because Electron's Node-integrated workers do not provide Node worker threads for this work.

The acquisition continues independently of the wait because an in-flight filesystem copy can finish after cancellation. Closing the waiter's scope marks the result abandoned. A late copy then removes its snapshot directory.

Name each clone with its process id and, where supplied, its worker connection owner tag. The startup sweep keeps clones whose process still exists, including a process that rejects the signal-zero probe with EPERM. Each new database parent gets a sweep because its clones can be outside system temp. Once a worker connection closes, sweep its owner tag in temp and beside the database paths it used. Workers in one plugin process share a PID, so that sweep uses the tag.

## Desktop refresh and watches

The prior client survives a failed refresh, and explicit Refresh still returns its error.

On APFS, cloning can produce a source change notification. Compare the next watcher fingerprint with the pre-read fingerprint of the last completed read to suppress this echo. Recording a fingerprint after the copy could hide a write that landed during copying. Immutable Source watches the main file and ignores WAL churn because the WAL does not affect its snapshot. A watcher rechecks the auto-refresh setting after asynchronous fingerprinting because the timer may already have fired.

Serialize WAL watch synchronization and watch rebinding, since concurrent callers could each create a watch and overwrite its scope in the holder.

## Host wiring and embedded worker scripts

The host supplies one CommonJS source string per worker through a virtual module. The renderer spawns a classic script from that string, so no separate worker file ships. Keep the bundle inside a function because a classic script's top-level function declaration can replace a global. Effect declares a private `setImmediate` that would otherwise shadow the native function it calls. The wrapper starts on the original first line to preserve source map line numbers. The worker build rejects imports of Obsidian or Electron because those APIs are unavailable there.

Reconcile once after the worker handshake because an override can change during connection setup.

## Template source across the worker boundary

Template assembly attaches getters, helper functions, and non-enumerable string conversions after transport, where the host has the resolvers. Copy collection records before transport to drop their original string conversion.

A Collection trash operation leaves membership rows behind, so the membership read checks both the Item and the Collection's live state. The Library Tag vocabulary checks applications on live Items because the tags table has no Library column.

The collection resolver keeps its live nodes per Library and reuses resolved paths by Collection ID so siblings can share ancestor work. Scope the cache to a batch because its membership results remain stable for the batch. Zotero's Collection tree rejects moves into descendants, so the path walk can follow parent IDs to the root or an absent parent. [Zotero Collection move validation](https://github.com/zotero/zotero/blob/9.0.3/chrome/content/zotero/xpcom/data/collection.js#L250-L283)

## Query Job answers and interruption

Await one batch before requesting the next projection batch, so interruption can land between chunks and releases the connection borrow cleanly.

Claim a query ID and fork in one synchronous step. Tie the job to its caller before enabling interruption. For unary typed `ItemQuery` jobs, caller interruption sends `CancelItemQuery` to the worker and waits for the response so the worker releases its borrow before settlement; for streaming CLI answers (`QueryAnswer`), stream interruption cancels the job and the window delivery module owns staging, hard-link publication, and cleanup ([ADR 0121](0121-the-window-delivers-a-zotlit-query-answer.md)). A completed response wins a late cancel.
