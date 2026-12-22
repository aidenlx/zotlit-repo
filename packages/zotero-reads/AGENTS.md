# @zotlit/zotero-reads

## The Web API source

The renderer (`LibrarySource` of `@zotlit/plugin-services`) drives the refreshes and the account consent: `library-source/library-stream.ts` holds the WebSocket to the Zotero stream, and `library-source/schedule.ts` starts a refresh.

- **Requests.** A Web API Worker root sends each Web API request through the `requests` port of its initial message (`@zotlit/plugin-kernel/worker/http-port.ts`), and the renderer sends it with the `send` function that the host gives to `startWebWorker` or `startReplicaWorker`.
- **State.** `worker/web-api-machine.ts` is the state machine of the availability.
