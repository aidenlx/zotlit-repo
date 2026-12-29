# @zotlit/pdf-structure

[README.md](README.md) has the map. `src/vendor/*.js` are copies of `zotero/pdf.js` and `zotero/reader` files.

## PDF text and links

- Store PDF text only as the line records of `encodeRecord` (`@zotlit/db/pdf-record`).
- A link to PDF text is a `DurableAnchor` that `PdfAnchorResolver` checks against the live text. Use the rects and `sortIndex` of Zotero only to exchange annotations with Zotero.
- Cloud sync of the records stays off until the user turns it on.

## Running the golden parity test

The oracle is a local checkout of `zotero/zotero` with its submodules initialised and pinned to the
commits `src/parity.test.ts` names:

```sh
ZOTLIT_ZOTERO_CHECKOUT=/path/to/zotero pnpm --filter @zotlit/pdf-structure test
```
