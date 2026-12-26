# ZotLit Reader Pack

Data files that [ZotLit Reader](https://github.com/aidenlx/zotlit-reader) uses, in one plugin. ZotLit Reader needs the pack to start.

- The PDF engine: the PDF.js worker, with the CMaps, standard fonts and image decoders with which it opens a PDF.
- The Chinese (简体中文) interface of ZotLit Reader.

ZotLit Reader installs the pack when you select **Install** in its notice or in its settings. You do not need to turn the pack on. The pack has the version of ZotLit Reader, and each version of ZotLit Reader needs the pack of the same version.

The data files of the ZotLit plugin are in the [ZotLit Resource Pack](https://github.com/aidenlx/zotlit-resources).

## Licences

The pack redistributes the PDF engine under its own licences. The licence texts are in `main.js`.

- PDF engine: [pdf.js-zotlit](https://github.com/aidenlx/pdf.js-zotlit), ZotLit's fork of [Mozilla PDF.js](https://github.com/mozilla/pdf.js), Apache-2.0, with the Adobe CMaps, the Foxit and Liberation standard fonts, and the JBIG2 (PDFium) and OpenJPEG decoders, each under its own licence.

ZotLit Reader and the plugin class of this pack are licensed under AGPL-3.0-or-later; see `LICENSE` and `NOTICE`.

The source code is in [aidenlx/zotlit-repo](https://github.com/aidenlx/zotlit-repo), under `apps/reader-pack`.
