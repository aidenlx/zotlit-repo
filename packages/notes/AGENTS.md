# @zotlit/notes

## Tests

Fixtures hold only data of a published work, placeholders, or invented values. Seed each caller-supplied Item in the test database, because production callers read it from Zotero. Close a read service before its database. Fork an interruption probe detached, so a failed interruption cannot hold the case open.

## Reasons behind the code

- **Batch runs** (`desktop/batch/modal/`). The classification bar has no width animation, because classification can end before an animation settles. Off-screen rows use `content-visibility` and stay mounted, so their status icons still update.
- **Note writes** (`desktop/note-feature/write-pipeline.ts`, `context.ts`). Update and overwrite wait for `whenIndexed` and prepare attachment handling before they open a Snapshot. A creation reads the filename, the body and their data from one Snapshot. A creation preview holds no database lease; its create opens a new Snapshot. A synthetic link to an occupied base path stays unresolved, because the random suffix of a later creation is unknown. Subscribe to the metadata event before reading the cache, so a just-parsed note does not miss the wake-up.
- **Note actions and navigation** (`desktop/note-feature/actions-view.ts`, `navigation.ts`). Read the file from view state, so restored tabs with deferred views count. Activate the source leaf without focus, because another leaf can become active during the write.
- **Settings rows** (`obsidian/template/settings-rows.ts`). The first settings definitions can run before the template folder scan and the Profile registry load, so the feature rebuilds them on both. The Open and Reset buttons of the Citation text row blur before the rebuild, because Obsidian keeps the row that holds the focus.
