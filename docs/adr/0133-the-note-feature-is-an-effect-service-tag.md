# The Note Feature is an Effect service tag

The note feature is one Effect service: the `NoteFeature` tag with the scoped `layerNoteFeature` layer in the plugin's Layer graph ([service](../../packages/notes/src/desktop/note-feature/service.ts)). Its methods (`createNote`, `updateNote`, `overwriteNote`, `writeNoteUpdate`, `switchNoteProfile`, and the creation-planning reads) return `Effect`s, and its `changes` Stream publishes note events. The operations stay Effect functions in `write-pipeline.ts` and `creation-planning.ts`; the layer captures their service context (`NoteFeatureServices`) once and each method forwards to its function. Callers outside Effect hold the `bindNoteFeature` edge handle, which runs one bridge call per member. The note-import writer follows the same shape as the `NoteImporter` tag with `layerNoteImporter`.

We chose the tag because the repository builds every plugin service as a `Context.Service` with a scoped Layer in the plugin's Layer graph ([AGENTS.md](../../AGENTS.md#effect), [services policy](../../apps/obsidian/policies/services.md)). The migration retired the plain adapters through which legacy services read the Effect services, consumer by consumer, so that each consumer reads the Effect service directly ([aidenlx/zotlit#1710](https://github.com/aidenlx/zotlit/issues/1710)). Commit 318d9225c (#1785) made the Note Feature a tag with an Effect write pipeline and removed `NoteFeatureDeps` and `createNoteFeature`.

## Considered Options

- **A bound factory, `createNoteFeature(deps)`**. It bound the free functions to a `NoteFeatureDeps` bag of structural `Pick`s of each service once and returned a `NoteFeature` object; consumers held the object or a `Pick` of it. Dropped when the plugin services became Effect services: the bag carried the plain service adapters that [#1710](https://github.com/aidenlx/zotlit/issues/1710) retired. Under the [services policy](../../apps/obsidian/policies/services.md), a consumer narrows its dependency to a `Pick` of the tag's service, and a caller outside Effect holds an edge handle.
- **A wide `NoteFeatureContext` DTO passed to the free functions at every call site.** Rejected before the factory: the context was re-sliced five ways at about 12 sites, its breadth was the union of every collaborator any operation touched, and exercising one operation meant constructing the whole surface (about 10 `as unknown as` casts in the operation test).
- **A legacy `Service` class.** Rejected: [#1710](https://github.com/aidenlx/zotlit/issues/1710) converts each legacy `Service` class to an Effect service (the `no-legacy-service` backlog).

## Consequences

- The batch runners reach the classify and confirm modals through the `NoteImportView` port (`openBatchModal`, `confirm`, `chooseProfile`), which `createNoteImportView` builds from the `App`, so the runners hold no `App` ([Note Import view](../../packages/notes/src/desktop/note-import/view.ts)).
- `buildAnnotationResolvers` in `desktop/template/annotation-render.ts`, which the note context and the annotation insert path share, takes only the attachment path context (`dataDir`, `baseAttachmentPath`) of the Zotero preferences.

## Filename rules

- The filename Item shape of `@zotlit/db` carries inert `notePath` and `noteLink`. A filename render resolves no link to the note it names, so creation and a synthetic link render the same name.
- The shared filename rules of `@zotlit/templates` normalize the parent folder like Obsidian. The suffix marker uses printable delimiters so it stays readable elsewhere, its affixes exclude the delimiters so the fields remain distinct, and the helper caps generated lengths to bound allocation.
