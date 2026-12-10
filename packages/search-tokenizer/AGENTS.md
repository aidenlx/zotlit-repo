# @zotlit/search-tokenizer

## Files

- `electron.json` — what the minimum Electron of ZotLit (`obsidian.minElectronVersion` in `apps/obsidian/package.json`) needs on Linux and Windows. When the minimum rises, run `node scripts/electron-facts.ts --version <version> --work <empty folder> --out electron.json` and review the diff.
- `libraries/` (not in git) — the Tokenizer Build of the tree. `mise run init` and the task `libraries` get it with `node scripts/tokenizer-build.ts`. Each task that reads the binaries depends on it, with `libraries/**` as a `jit` input.

## Version

Raise `VERSION` in `src/lib.rs` when the tokens or the record rules change. An index stores the version it was built with, and a difference rebuilds it.

## Build

A build of one commit gives the same bytes each time on one runner image. Another machine's SDK and C compiler can give other bytes: CI gives the bytes that ship.
