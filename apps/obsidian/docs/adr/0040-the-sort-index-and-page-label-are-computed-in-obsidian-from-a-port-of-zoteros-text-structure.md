# The Sort Index and Page Label are computed in Obsidian from a port of Zotero's text structure

Only Zotero's reader computes a PDF Annotation's Sort Index and Page Label; the backend stores whatever string the Zotero Local API receives, and the reader recomputes the Sort Index only when the user moves that mark. The offset field is the index of the nearest glyph in the page's Structured Characters, so it depends on Zotero's own pdf.js extraction, dedupe, and line grouping, and the Page Label comes from a heuristic over the same characters. Obsidian's bundled pdf.js already exposes per-glyph rectangles through `includeChars`, so ZotLit carries a port of the `structure.js` and `page-label.js` modules from `zotero/pdf.js` (Apache-2.0, pinned to one reader commit in the file header), feeds it Obsidian's glyphs through four filter rules — drop space glyphs, drop control characters, NFKD-normalize `c`, keep `u` raw — and computes both values in Obsidian at creation. Normalizing `c` means Zotero's own `normalizeChar`: NFKD, then the 22-entry table that recomposes the common accented Latin letters, because plain NFKD leaves a decomposed `è` where Zotero writes a precomposed one. A page with no characters gets offset `000000` and the geometric `top`, as Zotero's reader does. A committed golden test compares the port's per-page characters and Page Labels index for index against Zotero's fork on the fixture PDFs; the port is refreshed only when that test fails against a newer Zotero.

## Considered Options

- **Ask the running Zotero reader for `getAnnotationMeta`** (rejected): it needs a reader open on that Attachment at the moment of creation, which is the exception on a path whose point is annotating in Obsidian, and an inbound channel to the Companion that ADR 0036 refused.
- **Emit offset `000000` always** (rejected): the write succeeds, but every ZotLit mark sorts above every Zotero mark on its page, in Zotero's sidebar, item pane, note-from-annotations, and ZotLit's own Annotation View, because the offset field outranks the top field.
- **Catalog page labels only** (rejected): a journal article with no `/PageLabels` shows `1` where Zotero shows `233`, and the label reaches citations.
- **Port the text structure and the label heuristic, guarded by a parity test** (chosen).

## Consequences

- A Sort Index is computed at creation and recomputed on a Geometry Edit, the one edit Zotero's own reader recomputes it for. The new value comes from the moved position through the same text structure call a creation makes, from the unrounded geometry, and travels in the same patch as the position and, for a highlight or underline, the quoted text. The Page Label is not recomputed, because a Geometry Edit keeps the page. Colour and comment edits send no Sort Index.
- Parity means parity with the pinned fork. Drift across Zotero versions is accepted, as Zotero's own import worker already produces it.

## Mapping the browser selection

`selection-capture.ts` reads the existing browser text layers and passes
UTF-16 offsets, layer text, and rectangles to the text structure port. It
clamps the selected range to each text layer. Measuring only selected text
nodes prevents a range across a page break from capturing whole-page boxes
for the canvas or end-of-content elements. The code uses the constants on
the Range instance so clipping also works in pop-out windows.

## Text structure, labels, and range parity

Each Reader Session shares an in-flight page extraction and keeps successful
results for synchronous text rotation. The close signal releases pending
Sort Index and Page Label requests when PDF.js stops answering. A blocked
Sort Index read rejects and a blocked label read can use the page number.
The host starts one shared Page Label pass when idle. Two caches hold a
page's text: the page memo of the text structure session and the Reader's
per-document text map, which the session reads through. Each cache deletes an
entry when its read rejects so the next request reads the page again (evicting
only the session memo would still receive the cached rejection from the
Reader's map). A pending read stays shared, and a successful read stays
cached. The eviction has no identity guard: no path replaces a pending entry,
and no read starts after the Reader clears its map at retirement.
[Failed read retry](https://github.com/aidenlx/zotlit-repo/issues/68) · [PR 241](https://github.com/aidenlx/zotlit-repo/pull/241)

Accepted limits:

- The page-proxy cache of the vendored pdf.js build keeps a rejected `getPage`. A failure there still blocks a retry of that page until the document reopens.
- Each cache holds its own copy of the eviction rule, about three lines. A shared helper would add a workspace dependency to the Reader package.
- The Page Label heuristic, a verbatim copy of Zotero's code, catches a page failure and returns no labels. The session then uses physical page numbers until it ends.

The failure is rare and unmeasured: it needs a temporary extraction error in the PDF worker on a live document.

The golden oracle loads the pinned Zotero sources directly.
The test requires clean checkouts of the pinned root, Reader, and
pdf.js revisions, and reports why it skips when those are unavailable.
The special Fixture PDFs must still cover the rotated and multi-column
layouts they were generated to exercise.

A geometry undo restores both the position and its Sort Index. A restore supplies the stored index because the Zotero create request requires it.

Normalize color values to lower-case hexadecimal as required by Zotero's shared color setter.

A save from the Quoted Text editor sends only the text and version. A Zotero-side Geometry Edit can change that text, so a draft can conflict even when the researcher made no geometry change.

### Geometry edit input

A reply from a drag cancelled with Escape must leave a new drag on the same handle alone. A view that closes before placement completes sends no write.
