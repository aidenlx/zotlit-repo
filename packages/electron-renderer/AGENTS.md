# @zotlit/electron-renderer

The Electron test launcher is a package of its own so that a change to it re-runs only the packages that depend on it, not every dependent of `@zotlit/scripts`.

## Electron binary on macOS

Run `node node_modules/electron/install.js` in `apps/obsidian`. Then set `ZOTLIT_TEST_ELECTRON_PATH` to the last line that `node -p "require('electron')"` prints in that folder, because a download line can come before the path.
