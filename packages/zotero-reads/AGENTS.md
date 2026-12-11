# @zotlit/zotero-reads

Plugin and Workers are one build, so their protocol has no version.

## The Web API source

The renderer (`LibrarySource` of `@zotlit/plugin-services`) drives the refreshes and the account consent; the Worker has no timer.

- **State.** The availability is one state machine, `worker/web-api-machine.ts`: `transition` is the only code that changes it, and `SyncStatus`, the read state and the change events are its projections.
- **Invariants.** A change here keeps each of these. No test holds them.
  - An `ItemQuery` with no snapshot takes a yielding borrow and runs again when the borrow is revoked. `QueryAnswer` keeps a plain borrow.
- The memory storage in Node cannot leave a journal behind, so a stopped Worker's journal is proven only on real OPFS in a host.
