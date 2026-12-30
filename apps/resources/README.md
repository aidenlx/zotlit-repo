# ZotLit Resource Pack

Data files that [ZotLit](https://github.com/aidenlx/zotlit) uses, in one plugin:

- The Search Tokenizer, for item search in every language: a native library (a SQLite extension) for each desktop platform, macOS, Windows and Linux, each for x64 and arm64, and on mobile a part of the SQLite engine.
- The SQLite engine, for the online library on mobile.
- The Native Addon, for ZotLit on macOS: a native library that clones files, so that a copy of the Zotero database or of an attachment takes no more disk space.
- The Chinese (简体中文) interface of ZotLit.
- The citation module, for the citations and the reference lists that ZotLit formats in your notes and in the References view: the citation formatter of Pandoc.
- The outline model, for the outline of a PDF that has no bookmarks, on desktop: `pdf-outline-runtime` runs the model, and `pdf-outline-net` and `pdf-outline-tree` hold its weights.

Two other packs hold the rest: the [ZotLit Pandoc Pack](https://github.com/aidenlx/zotlit-pandoc) has the Pandoc engine that exports a document, and the [ZotLit Reader Pack](https://github.com/aidenlx/zotlit-reader-pack) has the data files of ZotLit Reader.

Install the pack and ZotLit finds it. You do not need to turn it on.

On desktop, ZotLit writes the Search Tokenizer of your platform to a file outside your vault, in the application data folder of Obsidian on your device: `zotlit/bin/<SHA-256>.dylib` on macOS, `.dll` on Windows, `.so` on Linux. On macOS, it writes the Native Addon beside it, as `<SHA-256>.node`. All vaults on the device share these files. Before each load, ZotLit checks that the file has the SHA-256 that it accepts, and writes the file again from the pack when it does not.

## Licences

The pack redistributes the data files below under their own licences. The licence texts are in `main.js`.

- SQLite engine: [SQLite](https://www.sqlite.org), dedicated to the public domain, built for WebAssembly with the Search Tokenizer. The Search Tokenizer in it is under AGPL-3.0-or-later.
- Citation module: a part of [Pandoc](https://pandoc.org) 3.15, GPL-2.0-or-later, changed by ZotLit to format citations only. The source code is in [aidenlx/pandoc-zotlit](https://github.com/aidenlx/pandoc-zotlit).
- Search Tokenizer: ZotLit's own, AGPL-3.0-or-later. The source code is in [packages/search-tokenizer](https://github.com/aidenlx/zotlit-repo/tree/main/packages/search-tokenizer). Its Unicode tables are under the Unicode License V3, whose text is in `main.js`.
- Native Addon: ZotLit's own, AGPL-3.0-or-later. The source code is in [packages/native](https://github.com/aidenlx/zotlit-repo/tree/main/packages/native).

ZotLit and the plugin class of this pack are licensed under AGPL-3.0-or-later; see `LICENSE` and `NOTICE`.

The source code is in [aidenlx/zotlit-repo](https://github.com/aidenlx/zotlit-repo), under `apps/resources`.
