# @zotlit/template-workbench

The Template Workbench in Obsidian: the Template Workbench View with its Preview and Fields Panel, the Template Data Explorer, the Template Workbench CLI and its guide, and Customize, which opens a Profile in the view. The desktop plugin composes it. The terms are defined in the Obsidian Plugin glossary (`apps/obsidian/GLOSSARY.md`, "Templates" and "Agent CLI").

[`README.md`](README.md) describes the core's units in detail.

## Units

The Workbench core, host-free, in `core/`:

- `language/` — the editor support for Liquid, Eta and JSON-e: grammars (`eta.grammar` and its generated parser), highlighting, completion, hovers, Signature Hints, pairing, and the Filter Expression completion that the Match editor and the Query View share.
- `data-tree/` — the tree model of the Template Data Explorer: the display tree of template data, its tree state, list items and snippets.
- `filter-fields/` — the conditions a filter offers over a Query Dataset, which the Profile Match and the Query View's Filter both offer.
- `document/` — the Profile document: the document controller and its slices, the manifest patches, the note regions and the document atoms.
- `render/` — rendering a Profile against an Item Snapshot, and the render diagnostics, failure attribution and reports.
- `lint/` — the package's own oxlint plugin (`no-controller-source-slice`, `unit-order`), which `oxlint.config.ts` loads.

The Obsidian layer: the component tree and the host and surfaces around it:

- `workbench-ui/` — the Workbench UI: the components with their own `zt:` classes (`look.ts` shares class blocks, `workbench.css` the stylesheet), the Workbench model and the Render Scheduler, the host adapter contract (`host.tsx`), the native menu (`menu.ts`) and chooser (`suggester.ts`), the Match editor's look hook (`match.look.ts`), the code pane and popup keys of its editors (`editor-extension.ts`, `field-popup.ts`), and in `core/workbench-ui/` the native completion and the sample Items. Its text comes from the plugin's Message facade (`@zotlit/plugin-messages/messages.ts`).
- `editor/` — the Obsidian host of the Workbench UI, which the View, the Data Explorer and the host's Query View share: the host (`host.tsx`), the Match pane, hovers and completion, the Item and Annotation choice, the action runner (`actions.ts`), the workspace's layout turn (`layout-turn.ts`), and the failure of an Obsidian view (`errors.ts`).
- `data-explorer/` — the Template Data Explorer, which the View embeds as its Fields Panel.
- `cli/` — the Template Workbench CLI: commands, the contract envelope, checks, inspection and the guide (`desktop/cli/guide.ts`).
- `view/` — the Template Workbench View, its Preview, its Match data, its opens, and the Customize flow (`desktop/view/customize.ts`).
- `profile-settings/` — the Profiles page of the settings and its Duplicate Profile action.
- `protocol/` — the `obsidian://` handlers of the Workbench and their notices.

`UNITS` in `oxlint.config.ts` orders these units, and the lint rule `zotlit-workbench/unit-order` refuses an import of a later unit; a test may also import the Workbench UI, such as its test host.

## Layers

Each layer is one folder of `src/` and one runtime zone ([ADR 0117](../../docs/adr/0117-runtime-zones-are-checked-by-the-module-graph.md)). A new file goes in the folder of what it needs from its host: `worker/` is the Worker zone (no DOM, host module or Node), `core/` is the host-free zone (the DOM, no host module), `obsidian/` the Obsidian zone (the `obsidian` module; it loads on Obsidian Mobile), and `desktop/` the desktop zone (Node and Electron). A layer reaches the layers below it: worker ← core ← obsidian ← desktop.

## Tests

The Match test of a real Item over the host's ZotLit Query service stays in the app (`apps/obsidian/src/services/template-workbench/match-data.test.ts`).
