# Managed Binaries ship in the Resource Pack, verified by accepted hashes

Large WebAssembly binaries (the Pandoc Engine, Search Tokenizer, and SQLite engine) ship in a companion community plugin, **ZotLit Resource Pack** (`zotlit-resources`, `apps/resources`), which ZotLit reads directly without enabling it. ZotLit downloads no executable code at run time and verifies every binary against one build-stated SHA-256 hash.

## Decision

- **Text container in `main.js`.** Line 1 of the pack's `main.js` is a fixed 4,096-byte JSON index comment carrying one compatibility integer and each Pack Entry's name, byte offset, byte length, and entry-text hash (offsets count from byte 0 because Obsidian appends text at install time). Next comes a no-op plugin class, then one block comment holding one gzip + base64 line per Pack Entry (encoded in 3-byte chunks so padding appears only at the end). License texts and upstream source links ship inside the pack.
- **Host-free range reader (`@zotlit/resource-pack`) with no cache.** Reads entries via `fetch` with a `Range` header (normalizing desktop 200-range, iOS 200-full-file, and Android 206-to-EOF responses) and decodes via host `fetch(data:)` and `DecompressionStream` (avoiding `Uint8Array.fromBase64` polyfill overhead and Worker absence). No OPFS/IndexedDB copy is kept; pack install, update, or removal takes effect in-session without restart (detected via manifest object identity on Obsidian's plugin-change event and re-read on settings mount).
- **One accepted hash per Managed Binary.** ZotLit's build injects `__ACCEPTED_BINARIES__` from `apps/resources/package.json` (`parsePackPins`) and from the tree's Tokenizer Build for the Search Tokenizer and SQLite engine entries ([ADR 0123](0123-the-search-tokenizer-binaries-are-kept-by-source-digest-outside-git.md), whose entry version is the pack version). The reader decodes and hashes the bytes once and returns them only when the hash matches; otherwise the index version selects `pack-damaged` (accepted version), `pack-outdated` (older or absent), or `plugin-outdated` (newer). The index hash is not treated as an authority.
- **Managed Binary service lifecycle.** Each binary has a descriptor, Effect service, and Scope (`pack-binary.ts`, `pack-platform.ts`) exposing statuses (`pack-absent`, `pack-outdated`, `plugin-outdated`, `pack-damaged`, `ready`, `failed`), one settings row opening the community plugin browser, and one deduplicated notice per vault per state. Concurrent status checks join one layer-scoped read; the first borrower starts the shared engine and holds a scoped lease that survives a pack change.
- **One-time migration cleanup.** On first start after upgrading from runtime downloads, ZotLit removes the old device-wide OPFS binary folder and consent records without blocking startup.
- **What stays outside the pack.** Language Packs and schemas stay on Resource Releases; `pdf.js` stays in ZotLit Reader's bundle; ZotLit's two workers stay in ZotLit's bundle.
- **Release and bundle gate.** `apps/resources` publishes to `aidenlx/zotlit-resources` (`resources-<version>` source tag), copying `main.js` byte for byte. The bundle gate compiles the pack without executing it, applies Obsidian's install transform (`applyObsidianInstall`), verifies every pinned entry round-trips, and enforces the pack size budget.

## Considered Options

- **Shipping the `jieba-wasm` Chinese Segmenter in the Resource Pack** (former ADR 0101): dropped in [ADR 0122](0122-item-search-has-one-engine-a-sqlite-full-text-index-with-the-search-tokenizer.md) when SQLite FTS5 + Search Tokenizer replaced MiniSearch and `jieba-wasm`.
- **Per-entry `upstreamVersion` checks and trusting index-stated hashes** (former ADR 0101): replaced by build-stated `__ACCEPTED_BINARIES__` SHA-256 pins (spec #413 / #422) because ZotLit and the Resource Pack release together and only ZotLit's build cannot be altered by a modified pack file.
- **Keeping Search Tokenizer and SQLite engine pins in `apps/resources/package.json` `packEntries`** (former ADR 0101): moved to the Tokenizer Build in [ADR 0123](0123-the-search-tokenizer-binaries-are-kept-by-source-digest-outside-git.md).
- **Runtime downloads into OPFS**: violates Obsidian community plugin policy and lacked a mobile OPFS write path.
- **Inlining binaries in ZotLit's `main.js`**: adds 7–10 ms per MB on mobile cold starts and puts desktop cold start over budget for users who never export.
- **Sibling binary file, raw binary in `main.js`, or footer index**: Obsidian downloads only `main.js`/`manifest.json`/`styles.css`, writes `main.js` as UTF-8 text, and appends to its end.
- **Caching decoded entries in OPFS/IndexedDB**: adds a second copy, invalidation logic, and mobile write differences to save ~80–450 ms of non-startup read time.

## Consequences

- ZotLit and the Resource Pack release together; a ZotLit build rejects binaries from any other pack release with the outdated-pack or outdated-plugin prompt.
- On iOS, each entry read fetches the full pack file because the host ignores `Range` headers; on desktop/Android, `Range` avoids reading unused entries.
- `applyObsidianInstall` mirrors Obsidian 1.15.1's install-time text edits and must be rechecked against extracted `app.js` if a newer Obsidian version changes them.
- End-to-end coverage lives in [resource-pack.ts](../../packages/e2e/src/resource-pack.ts), with the pack installed and disabled just as the community plugin browser leaves it.
