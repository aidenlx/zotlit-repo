# The Web Library Replica runs on one connection, with a driver for each platform

Decided in issue #320. The Web Library Replica ([ADR 0119](0119-the-online-library-is-a-web-library-replica-in-opfs.md)) first ran on `sqlite-wasm` on desktop and on Mobile, with a read connection and a write connection, so on desktop, where most development and testing happen, a slow apply stayed hidden. During the beta each replica now runs on one connection on each platform: the apply of a later sync is one transaction, and readers wait from its begin to its commit; a first build commits after each of its steps, and readers have no data until its last commit marks it complete. So a reader never sees part of a library version, where the Zotero clients let a reader see part of a sync. Desktop uses `node:sqlite` on a file in `zotlit/<vault id>/` under Obsidian's user-data folder, outside the vault; Mobile uses `sqlite-wasm` with `opfs-sahpool`, with `journal_mode=TRUNCATE`.

## Considered Options

- **Two connections in WAL on desktop**: readers never wait, but desktop then hides a slow apply, which is the problem that this decision makes visible. A return to two connections is a decision for after the beta.
- **Short transactions of about 50 items, as in Zotero**: reads never wait, but a reader sees part of a library version. #308 measured this shape: 794 reads of a partial state, and an apply 2.2 times slower.
- **`sqlite-wasm` on desktop too (ADR 0119)**: desktop users needed the wasm from the Resource Pack, and desktop had no faster file storage.
- **The replica file in the plugin folder**: the plugin folder is in the vault, so Obsidian Sync, iCloud or Git can copy the database while it is open.
- **A vault stamp inside the replica**: it stops a read of another vault's replica only after someone renames or copies a folder by hand. The folder for each vault covers the normal cases.
- **`journal_mode=WAL` or `PERSIST` on Mobile** (#353, #356): in the runs of #356, WAL passed the 50 ms limit of a status answer during each first build, and PERSIST during each update of 5,000 items. `TRUNCATE` also leaves an empty journal after each commit, so the OPFS pool keeps no copy of old pages.

## Consequences

- During an apply, every borrow waits, so the sync must be fast, on Mobile too.
- Other tools can open the desktop replica only while Obsidian is closed, because each adapter opens the replica with `locking_mode=EXCLUSIVE`.
- **Remove online library data** removes the replica of this vault and keeps every other entry of its folder. On desktop it keeps the search index of the local Zotero database (`zotero-search.sqlite`); on Mobile it removes the slot files of the `opfs-sahpool` pool (`.opaque`) and keeps the other entries of `zotlit/<vault id>/`, such as attachment files. The folder goes once it is empty. The removal of another vault's data in the advanced setting removes that vault's whole folder.
- A vault that leaves Obsidian's list, or gets a new vault ID, leaves its folder in place. An advanced setting removes such data by hand.
- The tests of each adapter do not prove the Mobile host itself: its manifest, the WebView of Android and iOS, their OPFS and its quota, and a Worker that the system stops. These stay unverified until the phone pass on a real Android or iOS device, which the maintainer runs before a release of ZotLit that changes the Mobile build. `pnpm release` reminds the maintainer of that pass and does not stop the release.
