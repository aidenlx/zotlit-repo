# ZotLit Resource Pack

Data files that [ZotLit](https://github.com/aidenlx/zotlit) and ZotLit Reader use, in one plugin:

- The PDF engine of ZotLit Reader: the PDF.js worker, with the CMaps, standard fonts and image decoders with which it opens a PDF. ZotLit Reader needs the pack to open PDFs.
- The Pandoc engine, for the built-in export and for formatted citations and references.
- The Search Tokenizer, for item search in every language: a native library (a SQLite extension) for each desktop platform, macOS, Windows and Linux, each for x64 and arm64, and on mobile a part of the SQLite engine.
- The SQLite engine, for the online library on mobile.
- The outline model, for the outline of a PDF that has no bookmarks, on desktop: `pdf-outline-runtime` runs the model, and `pdf-outline-net` and `pdf-outline-tree` hold its weights.

Install the pack and ZotLit and ZotLit Reader find it. You do not need to turn it on.

On desktop, ZotLit writes the Search Tokenizer of your platform to a file outside your vault, in the application data folder of Obsidian on your device: `zotlit/bin/<SHA-256>.dylib` on macOS, `.dll` on Windows, `.so` on Linux. All vaults on the device share this file. Before each load, ZotLit checks that the file has the SHA-256 that it accepts, and writes the file again from the pack when it does not.

## Licences

The pack redistributes the data files below under their own licences. The licence texts are in `main.js`.

- PDF engine: [pdf.js-zotlit](https://github.com/aidenlx/pdf.js-zotlit), ZotLit's fork of [Mozilla PDF.js](https://github.com/mozilla/pdf.js), Apache-2.0, with the Adobe CMaps, the Foxit and Liberation standard fonts, and the JBIG2 (PDFium) and OpenJPEG decoders, each under its own licence.
- Pandoc engine: [Pandoc](https://github.com/jgm/pandoc) 3.10, GPL-2.0-or-later, as built for WebAssembly by [pandoc-wasm](https://github.com/pandoc/pandoc-wasm). The source code of this version is at <https://github.com/jgm/pandoc/tree/3.10>.
- SQLite engine: [SQLite](https://www.sqlite.org), dedicated to the public domain, built for WebAssembly with the Search Tokenizer. The Search Tokenizer in it is under AGPL-3.0-or-later.
- Search Tokenizer: ZotLit's own, AGPL-3.0-or-later. The source code is in [packages/search-tokenizer](https://github.com/aidenlx/zotlit-repo/tree/main/packages/search-tokenizer). Its Unicode tables are under the Unicode License V3, whose text is in `main.js`.

ZotLit and the plugin class of this pack are licensed under AGPL-3.0-or-later; see `LICENSE` and `NOTICE`.

The source code is in [aidenlx/zotlit-repo](https://github.com/aidenlx/zotlit-repo), under `apps/resources`.
