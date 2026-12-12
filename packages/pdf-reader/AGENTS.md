# @zotlit/pdf-reader

## Boundaries and owners

- `@zotlit/reader-api` owns the contract shared by separately bundled plugins. Change that contract there when an extension needs a new capability.
- `@zotlit/pdfjs` owns the vendored engine and its provenance. Change the fork and vendor it there before regenerating this package's embedded assets.

## Async work

- Each plugin bundles its own Effect copy ([ADR 0098](../../docs/adr/0098-zotlit-and-zotlit-reader-cooperate-through-a-versioned-workspace-handshake.md)), so the lint of `@zotlit/reader-api` and `src/core/public-surface.test.ts` keep Effect values off the public surface.
- pdf.js objects (`EventBus`, `PDFViewer`, `RenderTask`, the worker) keep their own control flow. A flow wraps one where it enters: `Effect.tryPromise` with the signal, or `Effect.callback` with `task.cancel()` as the finalizer. A flow renders a page with `renderPage` and loads a document with `acquireDocument` (both in `src/core/engine/`).
- A close or reload closes the Scope of the open document (`Held.scope`) and interrupts its fibers, so a flow in `src/core` needs no staleness check of its own.

## Styles

The reader core runs outside Obsidian too, so its chrome uses `zpr:` utilities over `--zpr-*` tokens (each defaults to an Obsidian variable) under a `.zpr-root` preflight. Its icon buttons are bare `<button data-zpr-control>` elements that `src/core/styles/obsidian-reset.css` returns to the layered utilities with `all: revert-layer`. The build drops or rewrites the costly `:has()` rules of `pdf_viewer.css` from the table in `build/build-css.ts` ([`:has()` selectors](../../policies/has-selectors.md)).

## Browser tests

To add a browser case, export `run()` from a `*.browser-test.ts` file that mounts a PDF with `mountFixture` (`test/reader.ts`). Then call `runInElectron` with `plugins: [binaryAssets]` and `alias: readerAlias` (`test/vite.ts`) from an `it.skipIf(!testElectron)` test in the host `*.test.ts`, as `src/core/menus/menus.test.ts` does.
