# @zotlit/pandoc-pack

The ZotLit Pandoc Pack: the Pandoc Engine in a pack container. It works installed and turned off; turned on, it loads as an empty plugin.

## Navigation

- `licences/pandoc-COPYING.txt` — the GNU General Public License, version 2: `COPYING.md` of the Pandoc source at the pinned release, byte for byte. `pandoc-wasm` ships Pandoc's licence statement without this text, so the pack takes it from here.
- `licences/pandoc-COPYRIGHT.txt` — `COPYRIGHT` of the same release, byte for byte. It names the code inside Pandoc's own source, not the Haskell packages that Pandoc links.
- `licences/haskell-packages.txt` — the licence of each Haskell package in the binary, from Hackage. The build stops when the binary names a package that this file does not.

## Build

- `main.js` ships byte for byte: each offset in its index counts bytes from the start of the file. Keep every later step a plain copy.

## Release

- **Compatibility integer.** `PACK_COMPAT` in `packages/resource-pack/src/format.ts` changes only when the container format or the meaning of an entry changes. A new Pandoc version with the same interface keeps the integer, and so does a new pack version.

A new pin of `pandoc-engine` changes the hash that ZotLit accepts, so ZotLit and the pack release together: a ZotLit of the old pin refuses the new binary, and the version of the entry selects the message.
