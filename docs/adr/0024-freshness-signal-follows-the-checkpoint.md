# The Companion checkpoints after write activity, and Obsidian refreshes from its file watch

The Obsidian plugin needs to know when the Zotero database changed. The companion used to push a semantic `item/update` event at write time, carrying per-item add/modify/trash ids. The receiver discarded the payload entirely (every refresh swaps in a whole new snapshot client, so invalidation is always total), the event's trigger set (`item` only) was narrower than the checkpoint's write-trigger list, and its pre-checkpoint timing forced a numeric contract across two apps: Obsidian's immutable-watch debounce had to outlast the companion's checkpoint delay so a refresh would not read the stale main file.

We replaced it with the **Freshness Signal**: one payload-free `db/updated` event (protocol version 6) that the companion's freshness pipeline sent _after_ its debounced run settled, checkpoint first where the database uses a WAL, then the signal.

On 2026-12-03 we removed the Freshness Signal. The Companion's freshness pipeline now runs the Checkpoint only, and Obsidian refreshes from its watch on the database files. Measurements in the paired Run Container showed the same latency from the watch alone: 0.30 s with and without the signal in the WAL-aware Read Modes, and 0.54 s against 0.85 s in Immutable Source, where the watch on the main file sees the Checkpoint. The signal only added a second, redundant refresh for each change.

## Consequences

- The `wal-checkpoint` preference gates the Checkpoint, and the Database Status control follows it. The `notify` preference gates the reader events only.
- The plugin answers a `db/updated` event of an older Companion with `204` and takes no action, so `db/updated` stays in the notify schema and the protocol version stays at its value. A newer Companion with an older plugin works too: the older plugin refreshes from its watch.
- A manual **Write Changes to Database File Now** reaches Obsidian through the same watch.
- The Zotero Local API probes again on an edit gesture, the settings action and a resolved-paths change. A database change leaves the "local API disabled" reading as it is.
- Obsidian refreshes automatically only while **Watch for changes** (`zotero.auto-refresh`) is on and the watch runs. With the setting off, or after a watch failure, the researcher refreshes by hand. In Immutable Source with the Checkpoint off, the cards that come from the Zotero Local API refresh with the next database change that the watch sees.

## Companion checkpoint scheduling

Probe the journal mode at startup so WAL checkpoints run on Zotero 10 and on a Zotero 9 database that inherited WAL. A rollback-journal database and a failed probe leave the checkpoint inactive. The automatic path uses PASSIVE to move available committed frames without waiting for readers or writers. Immutable Source depends on the main database file, while WAL-aware snapshots can already replay committed frames. An unsuccessful automatic attempt records the result and leaves the pipeline armed for future notifier events. A busy manual attempt keeps the preceding status, even though the attempt can have moved some frames. Repaint listeners receive settled checkpoint attempts and their errors are isolated. [SQLite checkpoint modes](https://www.sqlite.org/pragma.html#pragma_wal_checkpoint)

Watch item and collection activity, trash and group changes. Include both tag and item-tag because Zotero's bulk tag changes can bypass item saves. A 500 ms trailing debounce coalesces a burst and a 10 s ceiling bounds the delay of the Checkpoint during a continuous import. The test emits writes at intervals shorter than 500 ms on both sides of the ceiling to distinguish the ceiling from ordinary expiry.

Application Blur can flush a pending run sooner. Read the focus state after a Window Deactivate callback returns because the synchronous state can still refer to the old window. Multiple windows may report one blur, so consumers treat it as idempotent. A native modal can delay the window timer. Modals opened from readers, the modal-open race, and some multiple-main-window configurations can miss the early flush. The trailing timer remains the fallback. Dispose listeners only on live windows because closed Gecko window objects are unsafe to access.
