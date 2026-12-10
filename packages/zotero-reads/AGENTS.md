# @zotlit/zotero-reads

Plugin and Workers are one build, so their protocol has no version.

## The Web API source

The Replica Store (`worker/replica-store.ts`) keeps the storage rules on one connection from a Replica Driver (`worker/replica-driver.ts`; adapters `worker/replica-driver-wasm.ts`, `desktop/replica-driver-node.ts`), which sets the pragmas of its platform. The renderer (`LibrarySource` of `@zotlit/plugin-services`) drives the refreshes and the account consent; the Worker has no timer.

- **State.** The availability is one state machine, `worker/web-api-machine.ts`: `transition` is the only code that changes it, and `SyncStatus`, the read state and the change events are its projections.
- **Invariants.** A change here keeps each of these; the named suite holds it.
  - A failed sync keeps the last good replica readable and names the problem only in `SyncStatus` (`web-api-source.test.ts`, "keeps reads ready on the last good replica").
  - A rebuild for a new Zotero language builds a second file (`REPLICA_FILES`) while readers read the served file. The commit that sets its complete bit swaps the files (`web-api-source.test.ts`, "builds a second file"). A rebuild for another account empties the replica first, so that account's data is never readable while the new one downloads.
  - A later sync applies in one transaction, in slices, on the one connection; a first sync commits each wave. It begins only when no borrow is held, after the hold-back of the read gate; borrows wait from `begin` to `commit`, as do `empty` and `remove` (`replica-store.test.ts`; `worker/read-gate.test.ts`). The store also holds a borrow while the replica loads or recovers and fails it while the source is degraded.
  - An apply that still waits after the hold-back revokes a yielding borrow (`borrowYielding`, `replica-store.test.ts`); an `ItemQuery` with no snapshot takes one and runs again. `QueryAnswer` keeps a plain borrow.
  - The download writes through `stage`, one transaction for each write. Status and `SourceIdentity` answer from the last commit, read at the open and at each commit (`replica-store.test.ts`, "answers the libraries", "lists only the libraries").
  - The store has one state (`report()`). A failed rollback reopens the file once no borrow is held; if that fails, the store is unavailable and the source degrades (`replica-store.test.ts`, "opens the file again", "tells the source").
  - The commit, a renewed client (or a reopened file) and the `changed` event are one uninterruptible step that never rolls back the commit. A sync with no reader-visible change keeps the client and sends no event (`web-api-source.test.ts`, "keeps the client object and emits no change"); a failed checkpoint is a status problem only.
  - A `Backoff` or `Retry-After` deadline holds for every later request to the same Zotero address, also in the next sync (`web-api-source.test.ts`, "keeps the Backoff deadline").
  - The API key appears in no log, error, event or status (`web-api-source.test.ts`, "prints no API key").
  - A stop at any point leaves a replica that converges on the next start, with no account's data deleted and no other account downloaded without consent (`worker/web-api-crash.test.ts`). The memory storage in Node cannot leave a journal behind, so a stopped Worker's journal is proven only on real OPFS in a host.
- A borrow during the first build waits with no time limit; while the replica loads or applies, `pendingIdentity` answers `SourceIdentity` without a borrow.
