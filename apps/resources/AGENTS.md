# @zotlit/resources

The Resource Pack (plugin id `zotlit-resources`): the third Obsidian plugin. The pack works installed and turned off; turned on, it loads as an empty plugin.

## Navigation

- `licences/pandoc-COPYING.txt` — the GNU General Public License, version 2: `COPYING.md` of the Pandoc source at the pinned release, byte for byte. `pandoc-wasm` ships Pandoc's licence statement without this text, so the pack takes it from here.

## Build

- `main.js` ships byte for byte: each offset in its index counts bytes from the start of the file. Keep every later step a plain copy.

## Release

- **Compatibility integer.** `PACK_COMPAT` in `packages/resource-pack/src/format.ts` changes only when the container format or the meaning of an entry changes. A new version of a binary with the same interface keeps the integer, and so does a new pack version.

## Update a binary

Update the upstream package in the catalog, then set the entry's `version` and `sha256` in `packEntries` to the new package's. The version of `pandoc-engine` is the Pandoc release that `pandoc-wasm/pandoc-version.txt` states; the README names it too. The build prints the hash of the installed binary when it differs from the pin.

The Search Tokenizer and the SQLite engine come from the Tokenizer Build of the tree (`packages/search-tokenizer/AGENTS.md`). The version of each of these entries is the version of the pack, so a change of their source needs a new version of the pack: a run on next stores the build of the new source digest, and `packPins` takes its hashes.

A new pin changes the hash that ZotLit accepts, so ZotLit and the pack release together: a ZotLit of the old pin refuses the new binary, and the version of the entry selects the message.
