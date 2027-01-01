# ZotLit Pandoc Pack

The Pandoc engine of [ZotLit](https://github.com/aidenlx/zotlit) and the script that runs it, in one plugin. ZotLit reads it on desktop for the built-in export.

Install the pack and ZotLit finds it. You do not need to turn it on. ZotLit uses Pandoc only on desktop, so the pack installs on desktop only.

The other data files of ZotLit are in the [ZotLit Resource Pack](https://github.com/aidenlx/zotlit-resources).

## Licences

The pack redistributes the Pandoc engine under its own licence. The licence text is in `main.js`.

- Pandoc engine: [ZotLit's fork of Pandoc](https://github.com/aidenlx/pandoc-zotlit), GPL-2.0-or-later. The notice in `main.js` links to the source of this build.
- Export worker: adapted from [pandoc-wasm](https://github.com/pandoc/pandoc-wasm), MIT. It contains [browser_wasi_shim](https://github.com/bjorn3/browser_wasi_shim), MIT or Apache-2.0.

ZotLit and the plugin class of this pack are licensed under AGPL-3.0-or-later; see `LICENSE` and `NOTICE`.

The source code is in [aidenlx/zotlit-repo](https://github.com/aidenlx/zotlit-repo), under `apps/pandoc-pack`.
