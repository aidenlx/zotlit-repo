# @zotlit/resource-pack

The pack container: the text format of a pack's `main.js`, the writer that the build of each pack runs (`apps/resources`, `apps/reader-pack`, `apps/pandoc-pack`), and the reader that every host loads.

The package has no dependency (`dependencies` in its `package.json` is absent), so the reader stays standalone: a host loads it with no other package. Keep each type here a plain TypeScript type, and put a Schema of one in the package that sends it.

## Files

- `src/format.ts` — the container: `PACK_COMPAT` (the compatibility integer), the index line (`PACK_INDEX_BYTES` bytes on line 1, a comment that holds JSON: `compat`, and each entry's `name`, `offset`, `length`, the `sha256` of its content as a pin states it, and optional `upstreamVersion`), and `PackFailure`. Each offset counts bytes from the start of the file, because Obsidian appends text at the end of `main.js` on install.
- `src/local-range.ts` — `localServerTurn(url, run, { signal?, fetch? })`: the one reader of ranges of a vault file by URL, for the packs and for the PDFs. Read each new range through it: on Android it holds the lock that all of these readers share. A turn of the page starts only when its thread is free, so put reads that follow each other in one turn, and await each read before the next one: the turn does not queue them.
- `src/fetch-range.ts` — `fetchRange(url, { fetch? })`: the default `ReadRange`, on `localServerTurn`. It refuses a 206 answer whose `Content-Range` is not the range asked for, and gives the same bytes from a 206 answer with the range, a 206 answer that runs to the end of the file (Android), a 200 answer with the range as its body (desktop Obsidian), and a 200 answer with the full file (iOS). Desktop Obsidian rejects the `fetch` of a missing file, which the reader reports as `pack-unreadable`: a desktop host learns that the pack is absent from Obsidian's installed plugins.
- `src/file-group.ts` — `encodeFileGroup` and `decodeFileGroup`: one entry that holds many named files, for files too many to have an index entry each.
- `src/obsidian/install.ts` — `applyObsidianInstall`: the text changes Obsidian 1.15.1 makes to a downloaded `main.js`.

## Decoding

The reader decodes base64 through `fetch` of a `data:` URL, the host's own decoder, and gunzips with `DecompressionStream`. `Uint8Array.fromBase64` is a slow polyfill on WebView 124 and absent in its Worker. Keep the reader inside that API floor.
