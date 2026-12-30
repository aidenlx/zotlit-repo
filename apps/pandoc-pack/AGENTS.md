# @zotlit/pandoc-pack

The ZotLit Pandoc Pack: the Pandoc Engine and the script of its export worker (`src/worker/`) in a pack container. It works installed and turned off; turned on, it loads as an empty plugin.

## Build

- `main.js` ships byte for byte: each offset in its index counts bytes from the start of the file. Keep every later step a plain copy.

## Release

- **Compatibility integer.** `PACK_COMPAT` in `packages/resource-pack/src/format.ts` changes only when the container format or the meaning of an entry changes. A new Pandoc version with the same interface keeps the integer, and so does a new pack version.

A new pin of an entry changes the hash that ZotLit accepts, so ZotLit and the pack release together: a ZotLit of the old pin refuses the new bytes, and the version of the entry selects the message.
