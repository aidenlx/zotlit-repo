# @zotlit/pdf-reader

## Boundaries and owners

- `@zotlit/reader-api` owns the contract shared by separately bundled plugins. Change that contract there when an extension needs a new capability.
- `@zotlit/pdfjs` is the package of our PDF.js fork, `aidenlx/pdf.js-zotlit`. When a task needs another behavior or build target of PDF.js, change the fork as part of the task. Follow `node_modules/@zotlit/pdfjs/README.md` of this package.
- `src/core/shell/machine.ts` owns what is open on the screen. The TLA+ model `models/ReaderShell.tla` has the same steps: change either one through the skill `verify-reader-shell-models`.

## Async work

- Each plugin bundles its own Effect copy, so the lint of `@zotlit/reader-api` and `src/core/public-surface.test.ts` keep Effect values off the public surface.
- pdf.js objects (`EventBus`, `PDFViewer`, `RenderTask`, the worker) keep their own control flow. A flow wraps one where it enters: `Effect.tryPromise` with the signal, or `Effect.callback` with `task.cancel()` as the finalizer. A flow renders a page with `renderPage` and loads a document with `acquireDocument` (both in `src/core/engine/`).
- A close or reload closes the Scope of the open document (`Held.scope`) and interrupts its fibers, so a flow in `src/core` needs no staleness check of its own.

## Styles

[`DESIGN.md`](DESIGN.md) is the design source of the chrome. Read it before you add or change a control, a panel, a gesture or a member of the contract: it says in which layer the code goes, who draws what, and which control to take.

The reader core runs outside Obsidian too, so its chrome uses `zpr:` utilities over `--zpr-*` tokens (each defaults to an Obsidian variable) under a `.zpr-root` preflight. A bare native element keeps Obsidian's look and takes layout utilities only. `data-zpr-control` is for a `<button>` whose whole look is the reader's: `src/core/styles/obsidian-reset.css` returns it to the layered utilities with `all: revert-layer`. The build drops or rewrites the costly `:has()` rules of `pdf_viewer.css` from the table in `build/build-css.ts` ([`:has()` selectors](../../policies/has-selectors.md)).

## Reader benchmark

After a change of zoom, scroll, page drawing, page layers or canvas memory, run `mise run reader-bench -- --device <device>` and put its table in the pull request; `--help` has the scenarios and exit codes. Take the devices that can judge the change:

| Question                                         | Judge                        |
| ------------------------------------------------ | ---------------------------- |
| Zoom: frames, first step, sharp page, page draws | `iphone`, `ipad` and `pixel` |
| Zoom with many marks                             | `pixel`                      |
| TODO                                             |

"same" covers only a loss above the floor of the metric. `--floors` prints the floor of each metric, and the report names each metric that is blind on its device. When a number gets better, lower its budget with `--store`. Only the maintainer raises a budget.

## Browser tests

To add a browser case, export `run()` from a `*.browser-test.ts` file that mounts a PDF with `mountFixture` (`test/reader.ts`). Then call `runInElectron` with `plugins: [binaryAssets]` and `alias: readerAlias` (`test/vite.ts`) from an `it.skipIf(!testElectron)` test in the host `*.test.ts`, as `src/core/menus/menus.test.ts` does.
