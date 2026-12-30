# ZotLit Pandoc Pack

The Pandoc engine of [ZotLit](https://github.com/aidenlx/zotlit) and the script that runs it, in one plugin. ZotLit reads it on desktop for the built-in export.

Install the pack and ZotLit finds it. You do not need to turn it on. ZotLit uses Pandoc only on desktop, so the pack installs on desktop only.

The other data files of ZotLit are in the [ZotLit Resource Pack](https://github.com/aidenlx/zotlit-resources).

## Licences

The pack redistributes the Pandoc engine under its own licence. The licence text is in `main.js`.

- Pandoc engine: [Pandoc](https://github.com/jgm/pandoc) 3.15, GPL-2.0-or-later: the WebAssembly build of its official release. The source code of this version is at <https://github.com/jgm/pandoc/tree/3.15>.
- Export worker: adapted from [pandoc-wasm](https://github.com/pandoc/pandoc-wasm), MIT. It contains [browser_wasi_shim](https://github.com/bjorn3/browser_wasi_shim), MIT or Apache-2.0.

ZotLit and the plugin class of this pack are licensed under AGPL-3.0-or-later; see `LICENSE` and `NOTICE`.

The source code is in [aidenlx/zotlit-repo](https://github.com/aidenlx/zotlit-repo), under `apps/pandoc-pack`.
