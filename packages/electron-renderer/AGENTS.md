# @zotlit/electron-renderer

The Electron test launcher is a package of its own so that a change to it re-runs only the packages that depend on it, not every dependent of `@zotlit/scripts`.

## Electron binary on macOS

Run `node node_modules/electron/install.js` in `packages/electron-renderer` once in each checkout. On macOS, `testElectron` then finds that binary; `ZOTLIT_TEST_ELECTRON_PATH` names a different one.
