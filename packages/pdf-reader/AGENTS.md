# @zotlit/pdf-reader

The PDF reader engine and UI, with an Obsidian adapter. ZotLit Reader bundles this package; ZotLit adds annotation features through `@zotlit/reader-api` instead of making the reader depend on Zotero.

## Boundaries and owners

- `src/core/` uses `ReaderHost` (`src/core/host.ts`) for host capabilities. `src/core/` and the top of `src/` are the host-free zone and `src/obsidian/` is the Obsidian zone ([ADR 0117](../../docs/adr/0117-runtime-zones-are-checked-by-the-module-graph.md)): a new file that needs the `obsidian` module goes in `src/obsidian/`.
- `src/obsidian/register.ts` owns registration, view opening, takeover and extension attachment. `@zotlit/reader-feature` connects that registration to the plugin shell.
- `@zotlit/reader-api` owns the contract shared by separately bundled plugins. Change that contract there when an extension needs a new capability.
- `@zotlit/pdfjs` owns the vendored engine and its provenance. Change the fork and vendor it there before regenerating this package's embedded assets.

## Async work

- The public surface is plain: `@zotlit/reader-api` and the `PdfReader` members give Promises, callbacks and `Disposable` values, because each plugin bundles its own Effect copy ([ADR 0098](../../docs/adr/0098-zotlit-and-zotlit-reader-cooperate-through-a-versioned-workspace-handshake.md)).
- pdf.js objects (`EventBus`, `PDFViewer`, `RenderTask`, the worker) keep their own control flow. A flow wraps one where it enters: `Effect.tryPromise` with the signal, or `Effect.callback` with `task.cancel()` as the finalizer. A flow renders a page with `renderPage` and loads a document with `acquireDocument` (both in `src/core/engine/`).
- Async lifecycle work in `src/core` runs as a fiber in the Scope of the open document (`Held.scope`), started with `forkIn` on `readerServices` (`src/core/internal/scheduler.ts`). A close or reload closes that Scope and interrupts the fiber, so the flow needs no staleness check of its own.
- A navigation runs in the latest-wins slot of `Navigation` (`latestSlot` in `src/core/internal/scheduler.ts`): a new navigation interrupts the one before, which answers "superseded".
- The public waiters (`whenReady`, `settled`, a queued navigate and a render wait) live across document Scopes, and the lifetime transitions of `DocumentLifetime` (`src/core/document/lifetime.ts`) complete them.
- Synchronous state holders are plain classes: `Emitter`, `PageRegistry`, `Motion`, the zoom accumulator and `FindSession`. Reader state lives in `effect/reactivity` atoms.

## Styles

The reader core runs outside Obsidian too, so its chrome uses the `zpr:` prefix, not the plugin's `zt:`: `zpr:` utilities over `--zpr-*` tokens (each defaults to an Obsidian variable) under a `.zpr-root` preflight. Its icon buttons are bare `<button data-zpr-control>` elements that `src/core/styles/obsidian-reset.css` returns to the layered utilities with `all: revert-layer`. `build/build-css.ts`, run by the `@zotlit/pdf-reader#generate` task, compiles the stylesheet to `src/generated/styles.css`, which the package exports as `@zotlit/pdf-reader/styles.css`.

## Generated files and checks

`src/generated/` comes from the scripts in `build/`: embedded assets, strings, pdf.js build data and CSS. Edit their inputs. `turbo.json` wires generation before tests and typechecks; use the root scoped commands so those dependencies run.

The `*.test.ts` files include Node tests and hosts for the shared `*.browser-test.ts` cases. Read the host test before selecting a browser case: a browser-test file is not a standalone Vitest entry. Browser cases skip unless `ZOTLIT_TEST_ELECTRON_PATH` names an Electron binary ([electron-renderer guide](../electron-renderer/AGENTS.md)).

To add a browser case, export `run()` from a `*.browser-test.ts` file that mounts a PDF with `mountFixture` (`test/reader.ts`). Then call `runInElectron` with `plugins: [binaryAssets]` and `alias: readerAlias` (`test/vite.ts`) from an `it.skipIf(!testElectron)` test in the host `*.test.ts`, as `src/core/menus/menus.test.ts` does.
