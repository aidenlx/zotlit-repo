# Landing on a Mark reads the ephemeral subpath at the leaf

ZotLit gives PDF views an **Annotation Anchor** capability (`#page=N&zt-annotation=KEY`, plus optional `zt-attachment` when multiple Attachments share one PDF) read off ephemeral state at `WorkspaceLeaf.prototype.setEphemeralState` and captured early when `setViewState` starts. Every Zotero attachment already opens in ZotLit Reader regardless of link subpath ([ADR 0084](0084-a-zotero-attachment-opens-in-the-zotlit-pdf-reader-whatever-the-takeover.md)).

## Decision

- **Read at `WorkspaceLeaf`, share one fragment codec.** Every open path (link click, `leaf.openFile`, deferred leaf replay, history) crosses `WorkspaceLeaf.setEphemeralState`, and capturing from `setViewState` covers cold active-leaf opens where `file-open` fires before `setEphemeralState`. One fragment codec parses `zt-annotation` (Indexed Key, per ADR 0033) and `zt-attachment` while leaving Obsidian's own PDF fragment keys (`page`, `offset`, `annotation`, `selection`, `height`) intact so links degrade cleanly to `#page=N` wherever ZotLit is absent.
- **Per-leaf `WeakMap` and warm-view resolution.** Pending Anchors are held per leaf in a `WeakMap` and cleared once applied or when the leaf's file changes. Unlike Obsidian's native `applySubpath`, ZotLit resolves on both warm and cold views once the binding's read settles, navigating first if the target page is unpainted and scrolling to the mark on the frame after selection.
- **Quiet selection and precedence.** A Mark Landing selects the target mark without opening the Mark Popup (stored as a quiet flag in Reader Surface State so repaints do not reopen the popup). An explicit Card Selection supersedes a pending landing; navigating to a mark already in a multi-selection scrolls without shrinking the group; Escape cancels a pending landing; history deletion cancels older pending landings and navigates to the removed mark's page.
- **Data-driven fallback.** Distinguish a complete empty list from a pending source or unresolved Attachment; a terminal miss falls back silently to `page=` with debug logging (and when `page=` disagrees with the Annotation's actual page, the Annotation wins).
- **Template emission.** `zt.annotations[].fileLink` emits `#page=N&zt-annotation=KEY` by default (an explicit `fileLink(alias, subpath)` override still wins); `zt.attachments[].fileLink` stays unchanged.

## Considered Options

- **Route only subpath-anchored PDF opens to ZotLit Reader while leaving plain page links in Obsidian's native PDF view** (former ADR 0046): replaced by [ADR 0084](0084-a-zotero-attachment-opens-in-the-zotlit-pdf-reader-whatever-the-takeover.md), which opens every Zotero attachment in ZotLit Reader regardless of takeover or link subpath.
- **Patch `Workspace.openLinkText`**: sees link clicks alone and misses programmatic opens, deferred replays, and history.
- **Out-of-band Anchor on ZotLit's own open path**: breaks hand-written `[[paper.pdf#page=4&zt-annotation=KEY]]` links.
- **Patch `PdfView.prototype.setEphemeralState`**: the class is unexported, so waiting for the first PDF leaf misses the first open of a session.

## Consequences

- Relies on two undocumented Obsidian behaviors re-verified whenever `minAppVersion` bumps: `WorkspaceLeaf.setEphemeralState` carries ephemeral state to every view, and unknown PDF fragment keys remain inert.
- Implementation and proofs live in [mark-landing.ts](../../../../packages/annotations/src/obsidian/pdf-annotation-editor/mark-landing.ts), [annotation-open-subpath.ts](../../../../packages/e2e/src/annotation-open-subpath.ts), [annotation-links.e2e.ts](../../../../packages/e2e/src/annotation-links.e2e.ts), and [paired-card-selection.e2e.ts](../../../../packages/e2e/src/paired-card-selection.e2e.ts).
