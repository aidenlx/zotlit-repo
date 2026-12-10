# The online library is a Web Library Replica

## Context

ZotLit read only the Zotero database file of the Zotero app on the same computer, through a Node Worker and a Node SQLite client ([ADR 0068](0068-the-zotero-database-runs-in-a-web-worker-behind-zoteroreads.md)). A device with no Zotero, and each Obsidian Mobile device, had no library. Issue #292 planned one ZotLit for desktop and Mobile, and spec #294 built a second Library Source, the Web API Source ("Zotero online library"), and proved it on desktop Obsidian.

The fixed constraints were: Obsidian gives no cross-origin isolation, so SQLite's plain `opfs` storage is not available; Mobile has no Node; the desktop `main.js` had about 10 KB left in its budget; and the readers, the Item Query and the Citation Index already read the Zotero database layout through ZoteroReads.

## Decision

- **A replica in the Zotero layout.** The Web API Source builds a **Web Library Replica**: a SQLite database with the tables and views of the Zotero database that the readers use, filled from the Zotero Web API v3. The same readers and the same ZoteroReads RPC read it. Item IDs are local; an item keeps its Zotero key, and remote identity is library type, library ID and key. The vocabulary rows come from the vendored Zotero schema.
- **One Web Worker, one connection, a driver for each platform.** One Web Worker owns the replica on one connection, and readers wait during an apply ([ADR 0120](0120-the-web-library-replica-runs-on-one-connection-with-a-driver-for-each-platform.md)). Desktop keeps the replica in a file through `node:sqlite`; Mobile keeps `@sqlite.org/sqlite-wasm` with the `opfs-sahpool` VFS in OPFS, which needs no cross-origin isolation. The Drizzle driver for sqlite-wasm is its own package (`@zotlit/drizzle-sqlite-wasm`) with no knowledge of Zotero, ZotLit or Obsidian.
- **Read-only toward Zotero.** The sync engine (`@zotlit/web-library`) only reads the API. It follows the Zotero desktop client's sync order and rate rules. One write transaction applies the rows, the deletions and the library version of a later sync, in short slices that return to the event loop while readers wait in the read gate ([ADR 0120](0120-the-web-library-replica-runs-on-one-connection-with-a-driver-for-each-platform.md)); a first build and a language rebuild commit in steps before they set the complete bit; a reader never sees part of a library version. Each Zotero-side action and each feature that needs an attachment file has a not-available state under this source.
- **Where the bytes ship.** The web Worker text and the Temporal polyfill piece ship inside `main.js`, raw-deflated and base64-encoded, decoded only when the web root starts. The sqlite wasm ships in the Resource Pack as the Pack Entry `sqlite-engine` for Mobile and the web root; desktop uses `node:sqlite` and does not read `sqlite-engine` ([ADR 0120](0120-the-web-library-replica-runs-on-one-connection-with-a-driver-for-each-platform.md)).
- **The key by secret name only.** The API key lives in Obsidian's secret storage, the keychain of the device, so the key stays out of the vault and out of the plugin data that sync to other devices. ZotLit keeps only the name of the secret, on the device, because each device has its own keychain and the name is all that ZotLit needs to read the key.
- **Consent bound to the account.** The Library Source is a choice of the device. The first accepted key sets the Replica Consent. A key of another account leaves the replica untouched (`account-changed`) until the user selects "Replace data". "Remove online library data" deletes the replica and the consent, and keeps the secret.
- **One availability state machine.** The Worker keeps the availability of the source in one state machine (`packages/zotero-reads/src/worker/web-api-machine.ts`): `building`, `serving` or `unavailable`, with the outcome of the last sync (`ok`, `awaiting-consent`, `problem`) and the activity (`idle`, `syncing`). The settings status, the read state and the change events are its projections. A failed sync keeps the last good replica. A language rebuild for the same account builds the data in the second replica file (`REPLICA_FILES` in `packages/zotero-reads/src/contract/web-worker.ts`) while readers read the served file, and the commit that sets the complete bit of that file is the swap, so the last good data stays readable until that commit; an account change still empties the replica first. A library that the key no longer reads is removed by one rule for the personal library and for groups, and the personal library keeps its row.

### Known differences from the Zotero File Source

| Area                         | Web API Source                                                                                                                                                                          |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Item IDs, `DatabaseIdentity` | Local to the replica; the replica has its own identity                                                                                                                                  |
| `Libraries.clientVersion`    | 0                                                                                                                                                                                       |
| Attachment files             | None: excerpt and annotation images, the PDF annotation editor, attachment open and import, note import images, vault PDF matching and query file probes show their not-available state |
| Zotero-side actions          | Refused with "This needs Zotero on this computer as the library source"; "Show in Zotero library" still opens a `zotero://` link                                                        |
| Full text, saved searches    | Not stored                                                                                                                                                                              |
| Citation keys                | The native Zotero `citationKey` field only                                                                                                                                              |
| Free-text dates              | Parsed in the "Zotero language" setting; a change rebuilds the replica                                                                                                                  |

## Considered options

- **The Zotero Local API only.** It needs Zotero running on the same computer, which is the gap this source closes.
- **A hosted proxy (#307).** It would remove the browser limits on requests, but the user's key and data pass through a server ZotLit runs. The metadata API permits each Obsidian origin, so the metadata needs no proxy; #307 keeps the decision for attachment files.
- **Cross-origin-isolated OPFS (`opfs` VFS, `sqlocal`).** It needs `SharedArrayBuffer` and cross-origin isolation, which Obsidian does not give.

## Consequences

- Budgets set after #306: ZotLit Reader `main.js` 1,700,000 B, Resource Pack 26,200,000 B (measured 26,042,489 B, the wasm); desktop `main.js` started at 5,520,000 B (measured 5,426,269 B) and moved up in [ADR 0120](0120-the-web-library-replica-runs-on-one-connection-with-a-driver-for-each-platform.md) and [ADR 0121](0121-the-window-delivers-a-zotlit-query-answer.md).
- Measured start-up cost of the compressed texts (#306): desktop `daily` about +1 ms on 20 ms and `update` within the spread of the runs; Android plugin load and whole start within the spread; Android app memory about +3.5 MB on 128 MB.
- Storage layout, per-vault replica paths (`zotlit/<app id>/zotero-replica.sqlite`), removal of online library data, and sync performance budgets are defined in [ADR 0120](0120-the-web-library-replica-runs-on-one-connection-with-a-driver-for-each-platform.md).
- A development build can send the requests to another address (a fake Zotero API in the End-to-end Run); a release `main.js` refuses that override, which the bundle check proves.
- A library version that goes down on the server is a known limit: the sync reads it as "no change". Only a restore of a deleted account by Zotero support causes it; "Remove online library data" and a new sync repair it.
