# The read engine takes a driver-neutral SQLite client

A Reader plugin and a Mobile plugin need the same schema, queries and Item Query engine on SQLite-WASM in a Web Worker, where there is no Node, and the engine was typed against the `node:sqlite` client. So the queries of `@zotlit/db`, the Item Query engine, the Template Workbench snapshot and ZoteroReads take a `ZoteroDatabase`: Drizzle's SQLite database in the synchronous result mode, over the Zotero relations. Each platform adds a leaf adapter that returns one and runs the driver conformance suite.

## Considered Options

- **A raw-statement port under Drizzle** (rejected): the engine calls only Drizzle, opens no transaction, registers no SQL function and reads no raw handle, so the Drizzle type is the whole contract and a second port would be a seam that nothing calls.
- **An asynchronous client** (removed): the `sqlocal` client and the `…Async` query twins had no reader; the asynchronous boundary stays the ZoteroReads RPC.

## Consequences

- `packages/db/drizzle.config.js` is JavaScript because the TypeScript loader failed to pass the nested casing option through validation when introspection was set up.
- Code that closes a connection keeps the adapter's own type, because closing is a driver operation.
- The tested schema-version range is advisory. Report the stored stamps and whether both fall within that range. Let each caller handle an untested version, because a newer Zotero copy can still have the columns the reader requires.
- A statement prepared for one Library must still accept a different Library on its next call.
