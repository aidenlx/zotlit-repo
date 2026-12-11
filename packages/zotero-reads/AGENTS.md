# @zotlit/zotero-reads

Plugin and Workers are one build, so their protocol has no version.

## The Web API source

The renderer (`LibrarySource` of `@zotlit/plugin-services`) drives the refreshes and the account consent; the Worker has no timer and no socket. The renderer holds the WebSocket to the Zotero stream (`library-source/library-stream.ts`), and `library-source/schedule.ts` starts a refresh when the stream reports a change and the user is active.

- **Requests.** A Web API Worker root sends each Web API request through the `requests` port of its initial message (`@zotlit/plugin-kernel/worker/http-port.ts`), and the renderer sends it with the `send` function that the host gives to `startWebWorker` or `startReplicaWorker`: Obsidian's `requestUrl` in the plugin, `fakeRequestUrl` in tests. So no request has a CORS preflight. The port and `send` are required, so a root has no `fetch` path. `requestUrl` follows a redirect with the request headers and cannot cancel a request, so a request that the Worker gives up keeps its place among the 4 until the renderer reports its end.
- **State.** The availability is one state machine, `worker/web-api-machine.ts`: `transition` is the only code that changes it, and `SyncStatus`, the read state and the change events are its projections.
- `QueryAnswer` keeps a plain borrow. No test holds it.
- The memory storage in Node cannot leave a journal behind, so a stopped Worker's journal is proven only on real OPFS in a host.
