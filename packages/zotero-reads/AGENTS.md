# @zotlit/zotero-reads

Plugin and Workers are one build, so their protocol has no version.

## The Web API source

The renderer (`LibrarySource` of `@zotlit/plugin-services`) drives the refreshes and the account consent; the Worker has no timer.

- **State.** The availability is one state machine, `worker/web-api-machine.ts`: `transition` is the only code that changes it, and `SyncStatus`, the read state and the change events are its projections.
- **Invariants.** A change here keeps each of these; the named suite holds it.
  - A rebuild for another account empties the replica first, so that account's data is never readable while the new one downloads.
  - An `ItemQuery` with no snapshot takes a yielding borrow and runs again. `QueryAnswer` keeps a plain borrow.
  - A stop at any point leaves a replica that converges on the next start, with no account's data deleted and no other account downloaded without consent (`worker/web-api-crash.test.ts`). The memory storage in Node cannot leave a journal behind, so a stopped Worker's journal is proven only on real OPFS in a host.
