# @zotlit/pdf-structure

## The port is upstream code

`src/vendor/*.js` is copied **verbatim** under a provenance header: three files
from `zotero/pdf.js`, and `native-text-selection-map.js` from `zotero/reader`.

The one way to change them is a whole-body refresh from a newer checkout, when
the parity test fails against a newer Zotero. Move the pinned commits in every
file header and in `PINNED_COMMITS` in the parity test in the same change.
Parity means parity with one fork; drift across Zotero versions is accepted,
because Zotero's own import worker already produces it.

## Running the golden parity test

The page-label document shim stays duplicated between `oracle/extract.mjs`
and `src/page-label.ts` on purpose: a shared shim would put the port on both
sides of the comparison.

## Two oracles, not one

- **Zotero's modules** decide the Page Labels, which the test compares page
  for page. The Structured Characters come from the checkout's own
  extraction and are the input of both sides, so the test does not compare
  them.
  The reader's own `selection.js` decides the text ranges: `src/text-selection.ts`
  gets the same Structured Characters, and the test compares the rectangles,
  the text and the highlight-to-characters lookup range for range.
- **The Fixture's own `sortIndex` strings** on Attachment `RGRPDF24` are what
  Zotero's reader wrote for real Annotations of all six types. They check the
  line grouping and the offset against output this package took no part in
  producing. The Annotations on the other Attachments
  carry reviewed anchors instead, so they are not an oracle.
