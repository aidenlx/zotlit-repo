# Reader Surface State lives in one Effect atom model per PDF view

Each bound PDF view draws all of its ZotLit surfaces (vanilla-DOM Creation Toolbar, capability affordance, Annotation Marks overlays, and the Preact Mark Popup Host of [ADR 0065](0065-the-mark-popup-is-one-preact-root-on-obsidians-popover.md)) from one per-view **Reader Surface Model** (`reader-surface-model.ts`), built on a kept-alive writable Effect atom following [ADR 0082](0082-obsidian-views-read-effect-services-through-view-atoms.md).

## Considered Options

- **Per-view Zustand vanilla store**: dropped when `apps/obsidian` removed Zustand (#1946) and standardized on Effect view atoms ([ADR 0082](0082-obsidian-views-read-effect-services-through-view-atoms.md)).
- **Vanilla-DOM Mark Popup renderer**: replaced by one Preact root under Mark Popup Host ([ADR 0065](0065-the-mark-popup-is-one-preact-root-on-obsidians-popover.md)), while the Creation Toolbar and Annotation Marks stay vanilla DOM ([ADR 0085](0085-pdf-annotation-marks-and-creation-toolbar-are-vanilla-dom.md)).
- **Per-subscriber equality guards**: duplicated comparison logic across Creation Toolbar, Mark Creation, Mark Selection, and binding.
- **Preact root for the Creation Toolbar**: unnecessary component machinery inside Obsidian's toolbar for flat controls.
