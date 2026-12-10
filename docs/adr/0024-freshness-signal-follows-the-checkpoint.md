# The Companion checkpoints after write activity, and Obsidian refreshes from its file watch

The Obsidian plugin needs to know when the Zotero database changed. The companion used to push a semantic `item/update` event at write time, carrying per-item add/modify/trash ids. The receiver discarded the payload entirely (every refresh swaps in a whole new snapshot client, so invalidation is always total), the event's trigger set (`item` only) was narrower than the checkpoint's write-trigger list, and its pre-checkpoint timing forced a numeric contract across two apps: Obsidian's immutable-watch debounce had to outlast the companion's checkpoint delay so a refresh would not read the stale main file.

We replaced it with the **Freshness Signal**: one payload-free `db/updated` event (protocol version 6) that the companion's freshness pipeline sent _after_ its debounced run settled, checkpoint first where the database uses a WAL, then the signal.

On 2026-12-03 we removed the Freshness Signal. The Companion's freshness pipeline now runs the Checkpoint only, and Obsidian refreshes from its watch on the database files. Measurements in the paired Run Container showed the same latency from the watch alone: 0.30 s with and without the signal in the WAL-aware Read Modes, and 0.54 s against 0.85 s in Immutable Source, where the watch on the main file sees the Checkpoint. The signal only added a second, redundant refresh for each change.

## Consequences

- The plugin answers a `db/updated` event of an older Companion with `204` and takes no action, so `db/updated` stays in the notify schema and the protocol version stays at its value. A newer Companion with an older plugin works too: the older plugin refreshes from its watch.
