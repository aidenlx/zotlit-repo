# Obsidian host declarations

`index.d.ts` is the one consumer entrypoint. It loads the functional host declarations, CodeMirror additions and asset modules. These are ZotLit-maintained declarations of the subset the plugin uses, derived from the installed implementation rather than a copied community type collection. Credit for the host implementation belongs to the Obsidian team; CodeMirror/Lezer and Turndown belong to their respective authors.

The declarations were checked against the source of **Obsidian 1.16.2**, which `/obsidian-asar-extract` writes to `node_modules/.ob-rev-1.16.2/`. The source is a local read-only reference and is not distributed here. Line numbers refer to that formatted reference; method names remain the lookup anchors if formatting changes.

| Declaration          | Source anchor in the reference                                                                                                                                       |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `globals.d.ts`       | `enhance.js:328–417`, window element and fragment factories; `app.js:62972`, `window.TurndownService`                                                                |
| `app.d.ts`           | `app.js:37203`, physical keyboard; `app.js:72079`, hotkey lookup; `app.js:139101`, `loadManifest`; `app.js:139349`, `enablePluginAndSave`; `app.js:92192`, phone bar |
| `workspace.d.ts`     | `app.js:91086–91394`, history; `app.js:91406`, rebuild; `app.js:158768`, canvas card; `app.js:120674, 164414`, page preview                                          |
| `vault.d.ts`         | `app.js:83046`, reconcile; `app.js:64058`, lookup; `app.js:69907`, backup; `app.js:131370`, deleted; `app.js:66942`, links                                           |
| `metadata.d.ts`      | `app.js:67387`, property values; `app.js:67673`, property types; `app.js:77972`, date input                                                                          |
| `embeds.d.ts`        | `app.js:127082–127116`, registry, creators and nesting                                                                                                               |
| `graph.d.ts`         | `app.js:129402`, color queries and their controls; `app.js:129172`, the last note whose preview the graph requested                                                  |
| `settings.d.ts`      | `app.js:177881–178056`, settings pages and search navigation; `app.js:84334`, definition lookup                                                                      |
| `editor.d.ts`        | `app.js:121959`, clickable tokens; `app.js:102767, 142167, 142012, 121369`, table, callout, embed, marks; `replaceCode`                                              |
| `menus.d.ts`         | `app.js:64925`, notice button callback and container; `showInPage` and `nativeHandle` of `Notice`                                                                    |
| `suggestions.d.ts`   | `app.js:70341`, selected suggestion; `app.js:116937, 116976`, hover parent, placement and resize                                                                     |
| `codemirror-ex.d.ts` | `app.js:19872–19881`, bundled language node properties                                                                                                               |

Do not copy the host implementation or declare unused parts of its API. Add a used signature to its functional file, inspect its implementation, record the version/source/credit here, and retain runtime guards wherever a private surface can be absent. A declaration does not guarantee availability across host versions. The mock remains a separate implementation.

ZotLit-owned workspace events describe our protocol, not host internals. Their `Workspace.on` overloads live beside the owning feature. `menu-events.ts` owns the generic menu-event overload and its extensible `ZotLitMenuEvents` map.

`zotlit-private/host-type-owner` rejects host module augmentations elsewhere, including an accidental `.ts` file in this directory. The same rule runs in `pnpm lint:repo`, `pnpm verify --local`, and CI's `pnpm verify`.
