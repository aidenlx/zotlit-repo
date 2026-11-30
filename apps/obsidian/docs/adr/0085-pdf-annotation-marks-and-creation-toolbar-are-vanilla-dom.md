# PDF Annotation Marks and the Creation Toolbar are vanilla DOM

Two of the three ZotLit surfaces inside Obsidian's PDF reader stay vanilla DOM: the **Annotation Marks** SVG overlay on each page and the **Creation Toolbar** in `.pdf-toolbar-right`. The **Mark Popup** is one Preact root on Obsidian's `HoverPopover` ([ADR 0065](0065-the-mark-popup-is-one-preact-root-on-obsidians-popover.md)), and the capability indicator follows [ADR 0047](0047-annotation-reading-is-continuous-and-editing-is-an-added-capability.md) (a labeled enable-editing action guides setup, with no permission warning during ordinary read-only use).

## Decision

- **Annotation Marks are disposable SVG paint.** Rebuilt per `pagerendered` using a PDF.js viewport at scale 1 (preferring `clone`, with PDF-point lengths scaled by the page's `UserUnit` via `unitsPerPdfPoint` for text font/line advance, ink stroke width/casing/hit reach, and Text Draft scale). Marks carry `pointer-events: none` and are hit-tested by geometry, with one exception: while editing is live, the **Mark Handles** of a single selected mark and the body of a selected image or ink mark take `pointer-events: all` for drag capture and handle cursors.
- **Multi-mark selection.** With Card Selection owned by the Annotation View ([ADR 0061](0061-the-annotation-view-owns-its-card-selection.md)), the reader paints `is-selected` on every mark in a multi-card selection; Mark Popup and Mark Handles stay for a single selected mark. Clicking a mark selects that mark alone; colour keys and Delete/Backspace act on the selected group; ↑/↓ step reading order and reduce a multi-selection to one mark.
- **Creation Toolbar in Obsidian's chrome.** Bare `clickable-icon` controls go into `.pdf-toolbar-right` using layout utilities without `.zt-root` so preflight styles never reach Obsidian's toolbar. The six Zotero tools appear in Zotero's toolbar order, each in a split seat (toggle + colour chevron) sharing one palette across Card, Mark Popup, and Creation Toolbar, with numeric shortcuts 1–8 mapped to palette order.
- **Pointer geometry, outline tracing, and reading order.**
  - `hit-test.ts`: clicks travel under 4 CSS px with collapsed browser text selection; native PDF links own plain clicks (Alt selects covered marks); repeated clicks cycle the mark stack smallest-area-first; 2 px hit pad; ink checks bounding box then stroke reach.
  - `reading-order.ts`: sorts rendered marks by page, descending PDF top edge, then left edge; multi-page ranges use their first page.
  - `rect-union-outline.ts`: traces highlight/underline selection outlines along the union boundary (banding coordinates within 0.01 page units, 3-decimal SVG output, removing redundant collinear points).
  - `geometry-edit.ts`: follows Zotero's handle layouts, clamp rules, minimum 10-point image size, proportional ink scaling, half-point font rounding, and 5-point keyboard steps (Shift resize, Alt nudge).
  - `reader-keymap.ts`: Reader Keymap Scope sits ahead of the PDF view Scope, registering Escape as a catch-all so Obsidian's find bar still closes when ZotLit has nothing to dismiss, and consuming Copy only when selected marks supply text.
- **Creation gesture routing.** Armed text tools commit on selection; otherwise text selection opens the create popup. Foreground creates stay exclusive until reply; note and image tools disarm on success; Escape cancels capture, finishes Text Draft, closes the comment sheet, dismisses a waiting selection, or disarms the active tool in order.
- **Styles and popout windows.** `style.css` uses zero-specificity defaults for theme overrides, sets `touch-action` on the PDF scroller when ink is armed, and uses window-aware `instanceOf` so keymaps and popups work in pop-out windows (verified by [mark-popup-window.ts](../../../../packages/e2e/src/mark-popup-window.ts)).

## Considered Options

- **Vanilla DOM for the Mark Popup (and interim Preact tag island)** (former ADR 0042): dropped in [ADR 0065](0065-the-mark-popup-is-one-preact-root-on-obsidians-popover.md) because growing comment, tag, and verb interactions inside the popup are cleaner as one Preact root on Obsidian's popover.
- **Preact for Annotation Marks**: PDF.js `reset()` wipes non-keep-list children on zoom, rotation, and page recycle, turning every render into a full rebuild where reconciliation adds no value.
- **Preact for the Creation Toolbar**: six flat controls need one patching function rather than a component tree inside Obsidian's toolbar.
- **Headless popover library**: duplicates Obsidian's positioning, viewport clamping, and dismissal rules (rejected across all surfaces in [ADR 0044](0044-menus-and-popovers-are-obsidians-own-primitives.md)).

## Consequences

- Only the Mark Popup renders via Preact inside the reader; Annotation Marks and the Creation Toolbar keep zero Preact dependencies.
- Interaction tolerances (handle radius, ring padding, click slop, minimum ink reach) do not scale with `UserUnit`.
- Implementation and tests live under `packages/annotations/src/obsidian/pdf-annotation-editor/` and `packages/annotations/src/core/pdf-annotation-editor/`.
