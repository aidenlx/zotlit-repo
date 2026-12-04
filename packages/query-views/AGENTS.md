# @zotlit/query-views

ZotLit Query in Obsidian and the views that show its results: the Item Query adapter over `@zotlit/item-query` (`QueryService`, the Query Job runs, the `zotlit:query` CLI contract and its decode), the Query View with its layouts, cards and Query Files, the sidebar Annotation View that shows the annotation cards in a Query View, the Annotation Suggester, and the PDF view's note button. The desktop plugin composes it. The terms are defined in the Item Query glossary (`packages/item-query/GLOSSARY.md`) and the Obsidian Plugin glossary (`apps/obsidian/GLOSSARY.md`, "Query views" and "Annotation view").

`@zotlit/item-query` is the query engine and imports nothing of Obsidian; this package is its Obsidian host. It reads the Workbench core of `@zotlit/template-workbench` (`core/filter-fields/`, `core/language/`, `obsidian/workbench-ui/`) for its Filter and Formula editors.

The package fills ports of the features it shows:

- `ItemMatchQuery` of `@zotlit/notes`: `obsidian/item-query/item-matches.ts` tests Profile Matches through `QueryService`.

It imports `@zotlit/annotations` for the annotation cards and Annotations Layout, `@zotlit/notes` for Literature Notes and note creation, and `@zotlit/template-workbench` for the Template Workbench CLI envelope and the Data Explorer. `@zotlit/library-view` builds on this package.

## Layers

Each layer is one folder of `src/` and one runtime zone ([ADR 0117](../../docs/adr/0117-runtime-zones-are-checked-by-the-module-graph.md)). A new file goes in the folder of what it needs from its host: `worker/` is the Worker zone (no DOM, host module or Node), `core/` is the host-free zone (the DOM, no host module), `obsidian/` the Obsidian zone (the `obsidian` module; it loads on Obsidian Mobile), and `desktop/` the desktop zone (Node and Electron). A layer reaches the layers below it: worker ← core ← obsidian ← desktop.

- `worker/` — the Worker zone: the Query Job and what it needs (`worker/item-query/`, see the [adapter reference](README.md)). A Worker root composes the job runner (`makeQueryJobRunner`): the desktop one and the Web Worker one, both in `apps/obsidian`.
- `core/` — host-free: the Query View's plans, Query File blocks and the Annotation Suggester's trigger rules, the CLI contract shapes.
- `obsidian/` — loads on Obsidian Mobile: `QueryService` with the CLI decode and the delivery (`obsidian/item-query/`); the Query View with its Layouts, the Query Block, the Query File tab and its embed, and the private Obsidian embed hooks (`obsidian/query-view/`); **Save as query file** and the sidebar query text (`obsidian/annot-view/`). The Query View reaches the desktop-only parts of its host through ports that the host fills: `LiteratureNoteNavigation` (open a Literature Note, and create one when the host can) and `NoteReplacedKeys` (`obsidian/query-view/note-ports.ts`), and `AnnotationViewLink`, which the Library View reads (`obsidian/annot-view/annotation-view-link.ts`).
- `desktop/` — Node and Electron: the `zotlit:query` CLI with its guide and the measurement CLI, which read the Template Workbench CLI envelope; the Query Job runner of the desktop Worker root with the Node meter (`desktop/item-query/job.ts`); the desktop Layers of the Query View's ports (`desktop/query-view/note-ports.ts`), over the note creation and the Note Feature of `@zotlit/notes`; the Annotation View, the Annotation Suggester and the note button, which open attachments and create notes through the desktop layers of `@zotlit/annotations` and `@zotlit/notes`.
- `__fixtures__/` — test support, one folder or file per unit. `view-atoms.ts` holds this package's view services; `@zotlit/library-view`'s tests read it.

Each unit registers itself: `QueryService` adds itself to `ViewServiceRegistry` (`obsidian/item-query/service.ts`), and `worker/item-query/worker-protocol.ts` adds the Item Query requests to the ZoteroReads Worker contract.

## Query Job lifecycle

When changing CLI decoding, Worker execution, cancellation or result publication, read the [adapter reference](README.md). It names the owners of run, encode and deliver, the cancel rule, and the lifetime of the database borrow and staging file ([ADR 0121](../../docs/adr/0121-the-window-delivers-a-zotlit-query-answer.md)). The Worker runs the query and encodes the answer. A CLI answer, inline or export, crosses to the window as the answer stream (`QueryAnswer`: a head, the byte chunks, an optional trace). Bulk values cross to the renderer only as byte chunks of about 256 KiB. The delivery module `obsidian/item-query/delivery.ts` (`deliverAnswer`) reads the answer stream, owns the inline limit and the cancel rule of an export, answers the text or the receipt, and gives an export to the file port `ExportFiles` (`core/item-query/export-files.ts`). The host composition fills the port and the check of an export path: the desktop feature passes the Node adapter (`desktop/item-query/export-files-node.ts`) and Node's absolute-path check; the Mobile host passes no adapter, so an export answers `export-unavailable`. The Worker holds no limit and no file.

## Tests

From this package directory, `pnpm exec vitest run src/<layer>/<unit>/<file>.test.ts` runs one file. The suites run in Node, with `obsidian` resolved to the mock of `@zotlit/obsidian-kit/vitest` and `@chenglou/pretext` resolved to `__mocks__/pretext.ts`. `pnpm bench` runs the Query View benchmarks (`vitest.bench.config.ts`); `obsidian/query-view/mixed-query.bench.ts` reads a local Zotero database.

## Feature

`src/obsidian/feature.ts` exports `queryViews`, the part of the package's contribution that loads on every Obsidian: the service groups, registrations, settings slices, setting rows and `obsidian://` handlers whose code is in `core/` and `obsidian/`. `src/desktop/feature.ts` extends it (`extendFeature`) with the desktop parts, and a desktop host lists that value (`packages/plugin-shell/AGENTS.md` → A feature). Add a service, a registration, a settings page or a link to the value of the layer its code is in. The Obsidian value registers the Query Block, the Query File tab and the Query File menus. The desktop value fills the ports `LiteratureNoteNavigation`, `NoteReplacedKeys` and `AnnotationViewLink`, and the Mobile host fills them with its stand-ins. It fills the notes' `ItemMatchQuery` port and the annotations' `AnnotationViewReveal` and `PdfTargetReader` ports, and registers the Annotation History commands, which name its views.
