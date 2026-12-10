# The citations are one layered package

## Context

The plugin base (ADR 0087), ZoteroReads (ADR 0088), the platform services (ADR 0089) and the annotation feature (ADR 0090) are layered packages. The citations still lived in `apps/obsidian`: citation parsing and the Citation Index, the Citation Suggester, the Document Citation Text in the editor and reading view, citekey navigation, the Citation and Annotation Popovers, Graph Citations, the References Sidebar and the Cited By Sidebar, the Citation Presentation, and the Pandoc Engine with Pandoc export. These units import one another in a dense web, and they reached into the notes feature in three places: the Citation Suggester rendered its insert through `NoteFeature`, the citekey editor created notes through the note-creation services, and the Citation Presentation read the Profile service and the default Profile's settings key for the vault's References Style.

## Decision

- **One package, `@zotlit/citations`, with three layer folders.** `core/` is host-free, `obsidian/` loads on Obsidian Mobile, `desktop/` reads Node and Electron. A layer imports only the layers below it. Lint (`no-restricted-imports`, `zotlit-runtime/no-node-builtin`) holds each boundary. Pandoc export stays in the same package: it reads the citation parse, the lookup, the engine, the presentation and the styles, so a second package would import nearly all of the first.
- **The notes feature comes in through ports that the host fills.** `CitationTemplate` renders the Citation Suggester's insert, and answers an inert template as a value. `CitekeyNoteActions` picks and creates the note a citekey opens. `ProfileStyles` reads the Profile a note selects, the style it binds, and the vault's style (`vaultStyleId`), so the package names no Profile key.
- **A contract that several features offer moves down.** `ShowInLibrary` and its command go to `@zotlit/obsidian-kit`.
- **Split a file whose parts need different hosts.** The CSL style parser leaves the disk resolver for `core/`; the bibliography render tag and each popover tag leave their layers, which read Node and Electron, for `obsidian/`.
- **The Worker entry stays in the host.** `layerCitationParse` takes the Worker bundle as a parameter, as ZoteroReads does; the host builds and passes it.
- **Each unit registers itself**: service tags in `ViewServiceRegistry`, the citation slice in `SettingsRegistry`, menu events in `ZotLitMenuEvents`.
- **A test stays in the app when it reads the notes feature's Profiles** (inheritance, the default Profile slice). It moves to `apps/obsidian/src/services/citations/`.

## Considered options

- **A separate Pandoc package.** Rejected: it would import nearly every unit of the citations, and the two would move together.
- **Pass the Profile service into the package.** Rejected: the package would name the notes feature's types and settings keys.
- **A compatibility re-export in the app.** Rejected: two import paths for one module, and the app keeps its old shape.

## Consequences

- The largest folder-level value cycle drops from 29 units to 19. Eleven citation units leave it; the Annotation Suggester, which stays in the app, joins it. The package imports no unit of the app.
- A citation feature that needs a note or a Profile adds a member to a port, and the host fills it.
- Every consumer that bundles plugin code passes the package source to `effectEntry` and to Tailwind `@source`.

## Standalone Pandoc defaults

The saved `zotlit.yaml` and `zotlit-cite.lua` travel together. Pandoc
resolves the filter path using the directory of the defaults file.

Mask interruption after the first target can move so installation or rollback can finish. A restore failure currently leaves no recoverable copy of an unrestored backup after staging cleanup.

## Native Pandoc filter variants

The CLI variant resolves through the
running Obsidian CLI. It resolves the input path once and calls Obsidian
from the input file's directory so the CLI selects that file's vault.

The `zotlit:csl` response gives either an absolute path or diagnostics. The absolute path lets citeproc open the file from the caller's working directory.

Store materialized styles by SHA-256 of the effective CSL bytes. Write from a private staging file and link it into place so a native run opens complete content. The store is shared by native processes that ZotLit does not supervise, so entries age out. Reap materialized content and unknown residue after 30 days and staging files after an hour.

Resolve link targets relative to the source note. Use the decoded bare linkpath as the filter's key and keep malformed percent escapes as written so lookup agrees with the Lua filter.

The CLI reparses only the opening Properties as metadata and hands the
body back to the Markdown reader. The opening and closing fences occupy
whole lines. The code strips blank lines before the YAML because Pandoc
requires metadata immediately after the opening fence. Existing metadata,
including `-M` arguments, takes precedence. For a reparse, the reader's
extensions go into the format argument because passing reader options
alone does not preserve them.

## Pandoc runtime and data formats

The Resource Pack verifies `pandoc.wasm` before the engine starts ([ADR 0132](0132-managed-binaries-ship-in-the-resource-pack-verified-by-accepted-hashes.md)). Stream the verified binary with an explicit WebAssembly media type, because `WebAssembly.instantiateStreaming` accepts only an `application/wasm` response. Allocate the Haskell argument vector before taking memory views so growth cannot detach an active view.

Serialize conversions because they share the runtime's virtual filesystem. Release the claim when conversion starts so a later request cannot supersede the running conversion.

Traverse JSON records for citation IDs so a new Pandoc constructor can contain a citation without a new traversal case. Count body citations before metadata so `nocite` entries cannot take numbers ahead of the prose.

Pass a Citation Locale to citeproc through a temporary `lang` only when the document declares none. Run the filter before and after citeproc to remove only the language it added and preserve a document's language and metadata.

Render an in-text citation sequence as one paragraph per source citation. Position is the join because a work's CSL ID can repeat in different citations. Fail on a paragraph-count mismatch rather than pairing a citation with the wrong source.

Set the bibliography's default heading before citeproc. Use conventional section titles because a CSL reference term is a noun and need not read as a heading.

## Formatted citation content

When the surface already supplies an anchor, render the formatted link's content as plain text. Otherwise allow absolute HTTP, HTTPS, and mail links. Relative and fragment links have no document base in this flow.

Keep the renderer free of effects, subscriptions, and portals so detached editor and reading surfaces can use the same flow. These surfaces return their containers directly to Obsidian and require the render to commit synchronously.

Treat a `Note` in rendered content as the signal to use Entry Serials. A source note inside a citation prefix follows the same path because the rendered AST supplies no provenance that distinguishes it from a style-generated note.

## References Sidebar and Copied Bibliography

Leave ambiguous entries without an Open action so they cannot create a note for the wrong Item.

## Cited By Sidebar

Keep each leaf's model mounted from construction through close because Obsidian can restore state before the UI subscribes.

Cancel every started parse on close. Releasing a cancelled parse can let one queued parse start before the teardown reaches it.

## Citation navigation

In Popover mode a Wikilink Citation owns the hover even while it waits for Mod, so Obsidian's delegated Page preview cannot also open.

Page preview takes one already resolved Literature Note and uses the shared citekey hover source. Use the source's Page preview toggle when present and its registered default otherwise, as observed in Obsidian 1.14.4.

Leave the hover path untraced because it runs on every citation hover.

Use Obsidian's token and line classes to exclude code, math, comments, Properties, and autolinked URLs from literal Citation Key decoration. The exclusions depend on the 1.13 token vocabulary.

Use an outer mark for each Durable Annotation Link because Obsidian does not emit `hover-link` for external links and Source mode renders their text and URL in separate spans. The token fixtures follow Obsidian 1.14.4.

Keep source marks and formatted Citation widgets in separate decoration sets. Give widgets higher precedence so Obsidian's empty bracket replacement cannot cover the whole Citation during a widget-only redraw.

## Citation Popover visits and layout

Give the content root its own scroll area because Obsidian clips the outer popover.

Capture the button bounds and owner document before an asynchronous Item refresh because the event loses its current target after dispatch. Accepted limit: the References Sidebar shows an unreadable attachment list as no attachments, with no Open attachment button.

## Document Citation Text retention and rendering

Resolve the path at each read and check it again after an asynchronous read so deletion cannot publish text for a missing file.

Feed all resolved citations to CSL in document order so a position-dependent style counts every relevant occurrence.

Invalidate a document on metadata changes because locators and prefixes can change independently of citekey membership. Refresh the open document pins on workspace changes and vault renames. Set up those subscriptions before the first workspace read so a later event can retry pinning after a startup failure.

## Durable Annotation Links in Reading view

Attach a hover listener directly to each Durable Annotation Link because Obsidian sends no `hover-link` for external anchors.

Rewrite held sections in place on a Citation Text change. When a fresh settled result no longer formats an occurrence, unmount its rendered citation and restore the native link. Accepted limit: this restore calls `createRoot(anchor).unmount()` on a new root, which removes the rendered citation only under `preact/compat` (which the plugin build's Preact preset puts in place of `react-dom`). Remove the external-link icon with an unlayered rule because the host styles its anchor outside the plugin's CSS layers.

Hold the Attachment's Annotation list while its visit is open. Unsubscribe before releasing the hold because release can publish a change.

## Literal Citation Rendering in Reading view

Swap spans from the last occurrence to the first so splits preserve the earlier offsets.

A revalidating or failed read keeps the current text per [ADR 0054](0054-held-reads-serve-the-old-answer-until-a-fresh-read-replaces-it.md). Accepted limit: a refresh with no Citation Text result keeps the previous text and diagnostic.

## Wikilink Citation Rendering in Reading view

Use Obsidian's native internal anchor and read its full target from `data-href`. The default breadcrumb joins target segments with `>`. Leave aliases alone, including an alias whose text equals that breadcrumb, because Obsidian marks an author alias with `aria-label`.

Render style-generated links as text within that anchor to avoid nesting anchors.

Candidate discovery skips the anchors that the section already rendered, by identity, so a formatted text equal to its native breadcrumb is not admitted again.

Style a non-opening anchor with plain CSS rules so the cursor and hover colour can override Obsidian's unlayered link rules.

## Wikilink Citation Rendering in Live Preview

Read Obsidian's HyperMD token classes to identify a closed link with nonempty interior. Keep the 1.13 token vocabulary in the scanner, so unfamiliar tokens do not produce a replacement range. Recover the first interior token's classes on the widget because the replacement removes the native marks.

An Obsidian search highlight that touches a Wikilink Citation also reveals its source, including while the editor is blurred: the decoration reads highlight ranges from the static decoration sets in `EditorView.decorations` whose mark class is `obsidian-search-match-highlight` (confirmed in Obsidian 1.15.1). Accepted limit: this search reveal depends on two parts of Obsidian outside its public API — the class name `obsidian-search-match-highlight` and publication of the highlight field as a static set in `EditorView.decorations` (a function source in that facet is not read) — so check both after an Obsidian update.

Apply native link colours and cursor through the widget's own class because Obsidian's descendant selectors do not match the reconstructed classes on a single element.

Keep default precedence because Obsidian's original marks cover the replaced range and cannot wrap the widget. Preserve and map the current decorations while the syntax tree is incomplete, the input method is composing, or the mouse is down. This avoids temporarily dropping citations or moving text during a drag selection.

Install capture listeners on the editor element only for the gestures ZotLit owns. This puts them ahead of Obsidian's delegated handlers and lets them survive widget replacement.

## Citation Suggester and insertion

Suppress a superseded answer with null where an empty list would close Obsidian's dropdown.

Refuse an ambiguous key because the inserted text carries the key alone and would lose the selected Item identity. Register Shift+Enter explicitly in the modal because Obsidian's default Enter handler matches modifiers exactly. Return false to consume that chord.

## Citation Index view and recovery

Use Obsidian's public `setEphemeralState` entry point with the state fields observed in its 1.13 Search and Outline paths. Omit `match` when setting `line` to avoid a second reading-view scroll.

Annotation parent links can change without a new Citation Key snapshot revision, so compare the requested parents before reusing an answer.

Pair a parsed record with the source generation the parser received. Retry if the path or file statistics change during the parse.

In the citekey editor, blank closed single-line wikilinks without shifting offsets. Pandoc treats their inner text as part of the link.

Read the source join through ZoteroReads so References can work while Zotero is closed.

Feed metadata and rename events into one ordered intake inside the Obsidian callbacks so a change and rename in the same turn are applied in order. Stop intake before closing the child scope and prevent an older build from writing after a reset.

## Citation Index CLI

Use the caller's expected source to stop a read from the wrong Zotero source.

Convert line and column numbers to one-based values at the JSON boundary. Columns count UTF-16 code units, while `rg --column` counts bytes.

## Built-in export bibliography

Bound each request to 30 seconds because Zotero can leave CSL JSON pending while Better BibTeX starts.

Index the reply by Library and Citation Key, since different Libraries can have the same key. Inspect the RPC reply for an error even on HTTP 200. The local API can return an Item URI as its CSL ID when it has no Citation Key. Keep the source's ID and refuse a missing requested Item instead of sending an incomplete bibliography to citeproc.

## Export citation identity

Give each linked Item an Injected ID starting with `#`, which cannot be the start of a literal Citation Key. Check coverage against the prepared document before rendering. The current check can accept duplicate render IDs for different Items.

## Installed CSL styles

Escape markup when writing the locale attribute. Check the XML parse result before handing content to citeproc. Standalone rendering elements require a layout. The current structural check accepts a partial layout, and parent attribute parsing can truncate a valid quoted value.

Reject a parent that is itself dependent.

Hold one successful resolution to avoid scanning every installed file on repeat renders. Recheck the exact contents of the requested and parent files so edits under an unchanged modification time are visible. Because Zotero's style install, bundled-style update, and repository update remove the existing file for a style ID before writing the replacement, the held read fails and the cache refreshes ([Zotero style install](https://github.com/zotero/zotero/blob/4a8a88dd41222dbb955c5d34663623c0c63e4fda/chrome/content/zotero/xpcom/style.js) · [Zotero style updates](https://github.com/zotero/zotero/blob/4a8a88dd41222dbb955c5d34663623c0c63e4fda/chrome/content/zotero/xpcom/schema.js)). ZotLit writes no style files. Accepted limit: a `.csl` file copied by hand into `styles/` while a hidden copy with the same ID remains leaves the hidden parent in use until the plugin reloads.

## Shared editor and reading helpers

The plugin externalizes CodeMirror and reads Obsidian's fork-only token and
line class properties at runtime. The Markdown stream parser attaches
space-separated classes to token nodes and to a separate node spanning each
line. This is the property shape declared by
[the pinned CodeMirror fork](https://github.com/lishid/cm-language/blob/b817e72a9861b3f8a50a92a2ea53cbafc4f88eb3/src/stream-parser.ts#L454-L455).
