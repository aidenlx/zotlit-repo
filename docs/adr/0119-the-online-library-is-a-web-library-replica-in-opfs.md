# The online library is a Web Library Replica

ZotLit read only the Zotero database of the Zotero app on the same computer, so a device without Zotero, and each Obsidian Mobile device, had no library. The Web API Source ("Zotero online library") builds a **Web Library Replica**: a SQLite database in the Zotero layout, filled from the Zotero Web API, that the same ZoteroReads readers read. Obsidian gives no cross-origin isolation, so Mobile keeps the replica with `@sqlite.org/sqlite-wasm` and the `opfs-sahpool` VFS in OPFS, and desktop keeps it in a file through `node:sqlite` ([ADR 0120](0120-the-web-library-replica-runs-on-one-connection-with-a-driver-for-each-platform.md)).

## Considered Options

- **The Zotero Local API only**: needs Zotero running on the same computer, which is the gap that this source closes.
- **A hosted proxy (#307)**: would remove the browser limits on requests, but the researcher's key and data would pass through a server that ZotLit runs. The metadata API permits each Obsidian origin, so metadata needs no proxy.
- **Cross-origin-isolated OPFS (`opfs` VFS, `sqlocal`)**: needs `SharedArrayBuffer` and cross-origin isolation, which Obsidian does not give.

## Consequences

- The sync only reads the Zotero Web API; it never writes to the researcher's online library.
- The API key lives in Obsidian's secret storage, the keychain of the device, so it stays out of the vault and out of the plugin data that syncs to other devices. ZotLit keeps only the name of the secret, on the device.
- A key of another account leaves the replica untouched until the researcher chooses "Replace data". A failed sync keeps the last good replica.
- A library version that goes down on the server reads as "no change". Only a restore of a deleted account by Zotero support causes it; "Remove online library data" and a new sync repair it.
