# @zotlit/electron-renderer

The Electron test launcher is a package of its own so that a change to it re-runs only the packages that depend on it, not every dependent of `@zotlit/scripts`.

`mise run init` installs the Electron binary of the tests; `ZOTLIT_TEST_ELECTRON_PATH` names a different one.
