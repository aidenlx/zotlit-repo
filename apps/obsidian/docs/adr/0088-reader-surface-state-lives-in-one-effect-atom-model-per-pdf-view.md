# Reader Surface State lives in one Effect atom model per PDF view

Each bound PDF view draws all of its ZotLit surfaces (vanilla-DOM Creation Toolbar, capability affordance, Annotation Marks overlays, and the Preact Mark Popup Host of [ADR 0065](0065-the-mark-popup-is-one-preact-root-on-obsidians-popover.md)) from one per-view **Reader Surface Model** (`reader-surface-model.ts`), built on a kept-alive writable Effect atom following [ADR 0082](0082-obsidian-views-read-effect-services-through-view-atoms.md).

## Decision

- **Pure state/transitions plus derived atoms with structural equality.** `reader-surface-state.ts` holds plain data, pure transitions (`update` / `modify`), and selectors: armed tool, mark visibility, tool colours, Editing Capability and cooldown clock, the single discriminated floating-surface union (none, selected Annotation Mark with stack/quiet/commenting state, or captured text selection), mirrored Annotation records/drafts/mutation states, Geometry Edit, capture, Text Draft, Live Stroke, and Pending Strokes ([ADR 0057](0057-ink-is-stored-as-zotero-smooths-it-and-one-stroke-is-one-annotation.md)). Each surface watches its derived atom through `watch` (`view-atoms.ts`) with structural equality so no-op capability announcements or refreshes never rebuild a pressed control under the pointer.
- **One adapter, one floating surface, one popup host.** The view binding ingests external signals (`capability-changed`, refreshes, repository `annotation-changed` snapshots per [ADR 0064](0064-surfaces-draw-pending-proposals-from-query-core-mutation-variables.md)) in single updates, preserving equivalent capability objects so only the cooldown clock ticks. Only one floating surface can stand at a time (arming a click/stroke tool or a fresh text selection clears competing floating state); **Mark Popup Host** opens, moves, and closes the single Mark Popup from that union while page-space anchors remain non-state geometry read on demand.
- **Scope and watcher ordering.** `bindingResources` (`operations.ts`) acquires the view's atom registry on the binding Scope before its write runner so in-flight creates settling during view close still write state before disposal. Watchers fire in registration order; Mark Popup Host builds after the gesture owners so closing editors flush before redraw.

## Considered Options

- **Per-view Zustand vanilla store** (former ADR 0056): dropped when `apps/obsidian` removed Zustand (#1946) and standardized on Effect view atoms ([ADR 0082](0082-obsidian-views-read-effect-services-through-view-atoms.md)).
- **Vanilla-DOM Mark Popup renderer** (former ADR 0056): replaced by one Preact root under Mark Popup Host ([ADR 0065](0065-the-mark-popup-is-one-preact-root-on-obsidians-popover.md)), while the Creation Toolbar and Annotation Marks stay vanilla DOM ([ADR 0085](0085-pdf-annotation-marks-and-creation-toolbar-are-vanilla-dom.md)).
- **Per-subscriber equality guards**: duplicated comparison logic across Creation Toolbar, Mark Creation, Mark Selection, and binding.
- **Preact root for the Creation Toolbar**: unnecessary component machinery inside Obsidian's toolbar for flat controls.

## Consequences

- A cooldown timer runs only while capability is in cooldown and re-reads capability on each tick (since cooldowns lapse without an event).
- Pending Strokes leave the store in the same update that ingests the created Annotation record, preventing double-drawn or missing frames.
- Implementation and paired tests live in [reader-surface-state.ts](../../../../packages/annotations/src/obsidian/pdf-annotation-editor/reader-surface-state.ts), [reader-surface-model.ts](../../../../packages/annotations/src/obsidian/pdf-annotation-editor/reader-surface-model.ts), and [paired-annotation-tools.e2e.ts](../../../../packages/e2e/src/paired-annotation-tools.e2e.ts).
