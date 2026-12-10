# Vault properties are answered outside ZotLit Query, and `limit` counts the rows the researcher sees

A Query View property `vault.<name>` is a vault property: the value of the frontmatter key `<name>` on the Item's Literature Note. The Literature Note Property, `vault.literatureNote`, is the first of them. The plugin answers vault properties from the vault; `@zotlit/item-query` never reads them. The Query View leaves every vault property out of the fields, the sort and the filter it sends to ZotLit Query, and its request planner keeps the vault sort keys and the vault conditions apart from the engine request.

`limit` counts the rows the researcher sees. ZotLit Query applies the filter, the sort and the limit itself and hydrates only the rows it returns, so a vault sort or a vault filter is planned before the engine runs: a vault sort runs the request without a limit and truncates after it sorts, and a vault filter becomes an inclusion or exclusion list of Indexed Keys in the engine filter. The plugin never sorts or filters the rows of a limited query after they come back ([#1531](https://github.com/aidenlx/zotlit/issues/1531)).

## Considered Options

- **A vault dataset or a vault field inside `@zotlit/item-query`** (rejected): the engine reads the Zotero database in a worker and has no access to the vault's metadata cache; it would need a second data source and a new request shape for one plugin feature.
- **Sort or filter the returned rows after the engine runs** (rejected): the engine has already applied `limit`, so "the first 20 unread" would show fewer than 20 rows, or the wrong 20.

## Consequences

- A vault predicate must be a top-level `and` condition of a view's filters; the planner takes these apart from the filter ZotLit Query runs. A vault predicate that cannot be split from the Zotero part gets a diagnostic instead of a client-side evaluation.
- A vault sort over a large library stops at a fixed cap of engine rows and shows the truncation indicator.
- Later work on `@zotlit/item-query` keeps `vault.` out of its own namespace.

## Planning and sort order

Compare Parent Item keys for Attachment and Annotation rows.

Treat unsupported values such as maps as null.

Exclude vault properties from engine projections. An Items Table can include the Literature Note Property as its final default column. A layout that cannot show it keeps its saved position for a switch back. Reserve Obsidian and ZotLit system keys from editable vault properties. Name a vault property by its frontmatter key and identify it as coming from the note, since the database may hold a newer value.

Use bracket access for conditions on Vault Properties so names with hyphens remain valid. Compare date and date-time conditions in the text form stored in frontmatter.

Share one Profile-managed key read by note path across its cells. Key the atom family by path so structural hashing does not traverse the cyclic Obsidian file object.

## Editing Vault Properties

Use the enclosing Literature Note for its own Item. Other rows use the most recently modified note for that Item. Read its modification time live because a body edit can change the rank without an index event.

Opening an editor does not create a note. On commit, use normal Literature Note creation and honor cancellation of Profile selection. Write only the selected frontmatter key through the active editor when the note is open. Keep the key with a null value when clearing it. A Profile-managed key stays read-only because an update would replace it. The cell can render before its Profile lookup finishes, but the write waits for the lookup before updating the note.

Commit on Enter, Tab, or focus leaving the whole editor. Escape drops a scalar edit or an edit inside a list chip. In the list add field it commits the list and the pending item, as in Bases. List items use position because values can repeat. Give the cell and its fields an accessible name from a hidden element so Obsidian does not draw that name as a tooltip across the next row.

Use the host's date, date-time, boolean, number, and string-list forms for frontmatter writes. An invalid draft leaves the value alone. Keep existing repeated list items, and skip an edit or addition that would introduce a duplicate.

Use the current textarea value because the host's suggester treats the textarea as contenteditable. Leave the list unhighlighted until typing and wait for typing when the host cannot clear its highlight.

While a menu is open, let the menu receive navigation and Enter, and consume Escape and unhandled keys so they do not edit the pill beneath it. Move focus before removing a focused pill so the change does not end the edit through blur. Observe truncation in the chip's current window so it can show the full value as a tooltip after migration to a pop-out.

## Benchmark

Run `pnpm --filter @zotlit/query-views bench` for mixed Vault Property and Zotero queries. The benchmark uses Stress Builds, the production scheduler, and the worker answer path over SQLite. Its Map of fixture notes gives a lower bound for planning time because the real view reads the Note Index and metadata cache.

Set `ZOTLIT_BENCH_SIZES` for Item counts, `ZOTLIT_BENCH_RUNS` for measured repetitions, and `ZOTLIT_BENCH_OUT` for the JSON output path. The benchmark can also copy `ZOTLIT_BENCH_REAL` into scratch storage with a read-only connection. Shut down Zotero before measuring its database because the immutable connection cannot read pending WAL writes.

The plugin exposes the live query measurement port only in development builds.
