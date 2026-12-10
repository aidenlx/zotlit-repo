# @zotlit/resources

The Resource Pack (plugin id `zotlit-resources`): the third Obsidian plugin.

## Build

- `main.js` ships byte for byte: each offset in its index counts bytes from the start of the file. Keep every later step a plain copy.

## Release

- **Compatibility integer.** `PACK_COMPAT` in `packages/resource-pack/src/format.ts` changes only when the container format or the meaning of an entry changes. A new version of a binary with the same interface keeps the integer, and so does a new pack version.

## Update a binary

A new pin changes the hash that ZotLit accepts, so ZotLit and the pack release together: a ZotLit of the old pin refuses the new binary, and the version of the entry selects the message.
