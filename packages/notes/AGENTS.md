# @zotlit/notes

The package imports `@zotlit/annotations` and `@zotlit/citations` for the ports they declare, and fills them:

- `AnnotationNoteActions` of `@zotlit/annotations`: `desktop/note-feature/view-actions.ts`. Its citation render, `obsidian/note-feature/annotation-citation.ts`, takes the annotation resolvers as a parameter, so the Mobile host's stand-in renders a citation with `fileFreeResolvers`.
- `CitationTemplate` of `@zotlit/citations`: `obsidian/note-feature/citation-template.ts`.
- `CitekeyNoteActions` of `@zotlit/citations`: `desktop/note-feature/citekey-actions.ts`.
- `ProfileStyles` of `@zotlit/citations`: `obsidian/profile/profile-styles.ts`.

A capability of a unit outside the package comes in as a port that the host fills:

- `ItemMatchQuery` (`core/profile-selection/item-matches.ts`) tests Profile Matches through ZotLit Query; `@zotlit/query-views` fills it (`obsidian/item-query/item-matches.ts`). Its reader, `obsidian/profile-selection/select.ts`, adds it to `ViewServiceRegistry`, because the registry is an Obsidian kit module.

## Tests

Fixtures hold only data of a published work, placeholders, or invented values. Seed each caller-supplied Item in the test database, because production callers read it from Zotero. Close a read service before its database. Fork an interruption probe detached, so a failed interruption cannot hold the case open.

## Reasons behind the code

- **Batch runs** (`desktop/note-feature/update-batch.ts`, `desktop/batch/modal/`). Classification requests run one after another, so renderer encoding, structured cloning and worker replies stay bounded. Confirmation groups come from the contributing rows, so explicit IDs across Libraries group like an unqualified run. The classification bar has no width animation, because classification can end before an animation settles. Off-screen rows use `content-visibility` and stay mounted, so their status icons still update.
- **Note writes** (`desktop/note-feature/write-pipeline.ts`, `context.ts`). Update and overwrite wait for `whenIndexed` and prepare attachment handling before they open a Snapshot. A creation reads the filename, the body and their data from one Snapshot. A started note write and its attachment flush finish together on interruption. A creation preview holds no database lease; its create opens a new Snapshot. Creation waits for `whenIndexed`, because on cold start the Note Index can be empty after listener registration, which permits a duplicate. A synthetic link to an occupied base path stays unresolved, because the random suffix of a later creation is unknown. Subscribe to the metadata event before reading the cache, so a just-parsed note does not miss the wake-up.
- **Note actions and navigation** (`desktop/note-feature/actions-view.ts`, `navigation.ts`). Overwrite and Reimport are destructive menu actions because they replace user content. Read the file from view state, so restored tabs with deferred views count. Activate the source leaf without focus, because another leaf can become active during the write. A Companion link without a pane choice opens in the active tab, like an Obsidian URI.
- **Settings rows** (`obsidian/template/settings-rows.ts`, `desktop/profile/references-style-row.ts`). The first settings definitions can run before the template folder scan and the Profile registry load, so the feature rebuilds them on both. The Open and Reset buttons of the Citation text row blur before the rebuild, because Obsidian keeps the row that holds the focus. The References Style row reads again on Refresh, because Zotero can install styles while the tab is open.
