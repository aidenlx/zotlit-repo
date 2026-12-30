# @zotlit/pdf-structure

[README.md](README.md) has the map. The code of `zotero/pdf.js` and `zotero/reader` comes from `@zotlit/zotero-pdf-structure`. To take newer upstream code or to change it, follow `node packages/scripts/scripts/pack-upstream.ts --help`.

## PDF text and links

- Store PDF text only as the line records of `encodeRecord` (`@zotlit/db/pdf-record`).
- A link to PDF text is a `DurableAnchor` that `PdfAnchorResolver` checks against the live text. Use the rects and `sortIndex` of Zotero only to exchange annotations with Zotero.
- Cloud sync of the records stays off until the user turns it on.
