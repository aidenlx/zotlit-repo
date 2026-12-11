# @zotlit/annotations

The package imports no other feature. A capability of another feature comes in as a port that the host fills: `AnnotationNoteActions` (`obsidian/annot-view/note-actions.ts`) inserts an Annotation into a note and renders its citation, and the notes feature provides its layer. `@zotlit/query-views` holds the sidebar Annotation View, which shows the cards in a Query View (`desktop/annot-view/`).

## Layers

A new file goes in the folder of what it needs from its host: `core/` is the host-free zone (the DOM, no host module), `obsidian/` the Obsidian zone (the `obsidian` module; it loads on Obsidian Mobile), and `desktop/` the desktop zone (Node and Electron).

- `__fixtures__/` — test support, one folder or file per unit. A fixture that a host's tests also use takes the host's view services from its caller (`annot-view/host.ts`).

Each unit registers itself: a service tag adds itself to `ViewServiceRegistry`, the reader slice (`obsidian/pdf-annotation-editor/settings.ts`) adds its keys to `SettingsRegistry`, and a file that raises a menu adds its event to `ZotLitMenuEvents` (`@zotlit/obsidian-kit/menu-events.ts`).

## Tests

The browser trials of the excerpt images (`*.browser-test.ts`) run in an Electron renderer when `testElectron` of `@zotlit/electron-renderer` finds one, and skip otherwise.

## Feature

Add a service, a registration, a settings page or a link to the value of the layer its code is in: `annotations` in `src/obsidian/feature.ts`, which `src/desktop/feature.ts` extends.
