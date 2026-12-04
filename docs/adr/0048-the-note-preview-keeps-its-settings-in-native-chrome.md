# The Note preview keeps its settings in native chrome

Stacking two rows of labelled selects above the rendered note (Preview mode
and Refresh preview on one row, then a heading beside Show and Preview format)
ate ~280 px of vertical space before the note body started in a narrow pane.
Three of the four settings change rarely, and a permanent "Live preview
paused" banner described a setting as if it were an event.

The Preview panel of the Template Workbench View
([ADR 0081](0081-fields-and-preview-are-side-panels-of-the-template-workbench-view.md))
keeps its settings in the view's pane menu while the panel shows. The pane
menu carries the selection actions; one checked choice of note that starts
with the verb Preview — Preview as new note, Preview as updated note, Preview
updated section only; and the display checkboxes Automatically refresh
preview and Show Markdown. Show Markdown and the updated-section choice are
pane-menu entries only: the view header already holds the editor's own
actions, Advanced's `code` icon among them, and two more header toggles for
one panel would crowd it. The content starts with one 12 px pane heading
(naming Note preview or Annotation example as the editor's tab changes; see
[ADR 0049](0049-the-properties-tab-previews-the-note.md)), beside a muted
caption that names the chosen note and, in on-demand mode, "On demand". The
rendered note sits on the pane surface with no card.

The note choice is one question, "which note am I looking at", over the two
stored flags. Create and Update pick the base note; the managed region is the
same text under both, and Update equals Create whenever the Item has no note
in the vault. The menu maps the triple onto `mode` and `showManaged` in one
state write (persisted layouts need no migration), and Preview as updated note is disabled while the last result
reports no existing note.

On-demand feedback follows the render scheduler's stale reason instead of
the refresh setting. The scheduler publishes `staleReason` — hold, demand,
live, or null — and refreshes it when a queued render is dropped on switching
to On demand. The pane shows an inline notice with Run only while the result
is behind the edits ("Preview is behind your edits.") or nothing has rendered
yet ("No preview yet."); a live render in progress shows the busy indicator
and no sentence; a problem hold keeps "Showing the last preview".

## Considered options

- **Keep the selects in content, tighten the rows**: keeps every setting
  visible, and keeps about 160 px of chrome above the note in a pane whose
  task is inspecting the note.
- **View header actions for Show Markdown and updated-section choice**:
  originally used when Note Preview had its own leaf, then dropped when
  Preview became a panel of the Template Workbench View
  ([ADR 0081](0081-fields-and-preview-are-side-panels-of-the-template-workbench-view.md))
  because the view header already holds the editor's actions and two more
  toggles for one panel would crowd it.
- **Two independent menu settings, mode and scope**: mirrors the stored
  flags, and offers four combinations of which the reader can tell three
  apart.
- **A pressed-state toggle for the note choice**: the editor's Advanced
  action uses it, but the note choice is a view of the result, and the
  reading-view idiom names the view the next press shows.
- **Keep the permanent "Live preview paused" line**: stays on screen while
  nothing needs rendering, restating the setting as an event. Story 4 of
  [#1022](https://github.com/aidenlx/zotlit/issues/1022) had asked for it.
- **Drop On demand from the pane**: fewest states, and removes the escape
  hatch for a slow template on a slow machine.

## Consequences

- The pane menu has an accepted cost: switching format takes two clicks, and the header gives no cue that Markdown exists.
- `ResultBody` renders the result without its heading so the Preview panel
  composes its own sticky header.
- `RenderSchedulerState` carries `staleReason` beside `stale`; the stale
  sentence is chosen by reason.
- The Obsidian mock records disabled menu items and stamps `data-icon`, so
  pane tests drive the pane menu directly rather than selects.

### Preview selections

Use the native suggester for Item and annotation selection. Interrupting a
selection closes the chooser, and dismissal returns no choice. Offer Sample
Items, up to three recently updated parent Items, and library search. Read
the recent list once while it is visible and cancel the read if it closes.
Search returns parent Items. Offer annotations from the selected Item and
samples. Where the native header is hidden, show the selected data's own
name. Use visible headings to label each group for assistive technology.

[Chooser](../../packages/template-workbench/src/obsidian/editor/item-choice.ts) ·
[Selection UI](../../packages/template-workbench/src/obsidian/editor/selection.tsx)

### Preview rendering in the native pane

Render Note Preview chrome in the interface type scale and use the note
theme for Markdown. The sheet uses Obsidian's reading-view classes and file
margins, with the panel as the only scroller. In the inline card the card
owns the inset, so it adjusts native reading-view and block margins. Use
the native active icon style for the preview toggle. Keep the disclosure
title and summary inside its inset, and allow translated labels to wrap
despite Obsidian's unlayered button rule. Keep the error role across color
schemes and preserve the report's lines.

The Markdown post-processor runs after Obsidian creates internal embed
spans and before it loads them. In a preview, replace note embeds with
placeholders that name the link and report whether the note exists. A
missing link can name a note even without a file extension. This keeps
embedded note contents and the create action out of the preview while
leaving the native rendering of other existing files in place. Report
Item read failures for an absent Item, a child Item, or an unavailable
database.

[Preview styles](../../packages/template-workbench/src/desktop/view/preview-panel.css) ·
[Embed post-processor](../../packages/template-workbench/src/obsidian/view/embed-placeholder.ts)

### Desktop rendering and presentation

Use the leaf's scheduler and host model for Note, Annotation, Citation, and Shared Partial previews. Read selected example data from its caller's contract root. Built-in Citation examples carry their data directly, and connected Citation previews share the Explorer's live data read. Preserve the render metadata, source path, and Citation spans with retained output. The sticky header and body show the same render. Match scroll padding to the header height so a tab stop remains visible. The reading mode and settings controls use the native view chrome.

Render the filename independently from the body. Assume an available name in Preview and leave collision resolution to the vault's save path. Use the runtime clock and the same preparation pipeline as a write. Consume the body already returned by preparation or composition. A second render can change a stateful JavaScript template's result. When composition refuses a failing property, show the property diagnostic and render the body the refused operation did not produce. In Update, apply the Managed Region and stamp Properties on the existing note in memory.

Use Obsidian's Markdown renderer with a lifecycle per output. Unload the lifecycle and its children when the output is replaced. The native pusher and footer keep first- and last-section styling consistent with Reading view. Check for a blank result after native rendering as well as before. Retain source provenance for links and apply the saved-note Citation replacements using the draft's formatted occurrence positions. Show Properties regardless of the vault's document display preference. Open the block when the Properties tab requests it, then let the reader control the fold.

Parse draft citations from the current draft and keep their presentation
out of the saved-note cache. An empty link list identifies a literal
citation. Use the render outcome to select the diagnostic and read the
current formatted output after a successful hold, since invalidation may
have replaced it. When the engine is absent, preserve the authored citation
and show the setup hint appropriate to the engine status.

Preview fixtures run each render on its own runner. Register vault
Partials before Template starts so the first scan finds them. Open the
test database before the view subscribes, as the plugin worker does.
The fixture adapts Promise-based test inputs to the live service boundary.
