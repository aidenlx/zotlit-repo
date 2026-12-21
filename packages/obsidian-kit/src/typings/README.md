# Obsidian host declarations

`index.d.ts` is the one consumer entrypoint. It loads the functional host declarations, CodeMirror additions and asset modules. These are ZotLit-maintained declarations of the subset the plugin uses, derived from the installed implementation rather than a copied community type collection. Credit for the host implementation belongs to the Obsidian team; CodeMirror/Lezer and Turndown belong to their respective authors.

The existing subset was read against Obsidian 1.13.7–1.14.4, with navigation and settings additions read against 1.15.1. This reorganization checked the entrypoints below against the real **Obsidian 1.15.1** source in the workspace's `refs/obsidian-app-1.15.1/` (`package.json` declares version 1.15.1). The source is a local read-only reference and is not distributed here. Line numbers refer to that formatted reference; method names remain the lookup anchors if formatting changes.

| Declaration          | Source anchor in the reference                                                                        |
| -------------------- | ----------------------------------------------------------------------------------------------------- |
| `globals.d.ts`       | `enhance.js:349–417`, window element and fragment factories; `app.js:75815`, `window.TurndownService` |
| `app.d.ts`           | `app.js:36226`, physical keyboard; `app.js:61153`, hotkey lookup                                      |
| `workspace.d.ts`     | `app.js:69022–69250`, view handoff and history                                                        |
| `vault.d.ts`         | `app.js:19393`, reconcile; `app.js:62561`, case-insensitive path lookup                               |
| `metadata.d.ts`      | `app.js:77437`, property values                                                                       |
| `embeds.d.ts`        | `app.js:113750–113810`, registry, creators and nesting                                                |
| `graph.d.ts`         | `app.js:116084`, color queries and their controls                                                     |
| `settings.d.ts`      | `app.js:158920–158970`, settings pages, search navigation and definition lookup                       |
| `editor.d.ts`        | `app.js:109377`, clickable tokens; search `replaceCode` for the postprocessor callback                |
| `menus.d.ts`         | `app.js:60448`, notice button callback and container                                                  |
| `suggestions.d.ts`   | `app.js:60236`, selected suggestion; `app.js:104804`, hover resize                                    |
| `codemirror-ex.d.ts` | `app.js:19595–19604`, bundled language node properties                                                |

Do not copy the host implementation or declare unused parts of its API. Add a used signature to its functional file, inspect its implementation, record the version/source/credit here, and retain runtime guards wherever a private surface can be absent. A declaration does not guarantee availability across host versions. The mock remains a separate implementation.

ZotLit-owned workspace events describe our protocol, not host internals. Their `Workspace.on` overloads live beside the owning feature. `menu-events.ts` owns the generic menu-event overload and its extensible `ZotLitMenuEvents` map. The host `Workspace` declaration retains only the native `quick-preview` overload.

`zotlit-private/host-type-owner` rejects host module augmentations elsewhere, including an accidental `.ts` file in this directory. The same rule runs in `pnpm lint:repo`, `pnpm verify --local`, and CI's `pnpm verify`. Its regression cases use the historical MetadataCache declaration from commit `e3abe0dd3` and the existing WorkspaceLeaf/App declarations, while accepting the real ZotLit recovery and menu events.
