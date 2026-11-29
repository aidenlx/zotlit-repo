# @zotlit/electron-renderer

The Electron test launcher: `runInElectron` bundles a test entry with Vite and runs it in an Electron window; `testElectron` is the Electron binary from `ZOTLIT_TEST_ELECTRON_PATH`. The tests of `annotations`, `pdf-reader` and `resources` import it.

It is a package of its own so that a change to it re-runs only the packages that depend on it, not every dependent of `@zotlit/scripts`.

## Commands

Use the root commands for type checks and repository-wide lint (root AGENTS.md → Commands). Run an Electron test on Linux with `pnpm test:linux`.
