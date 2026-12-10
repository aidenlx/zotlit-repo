# @zotlit/drizzle-sqlite-wasm

## Invariants

- The connection holds one compiled statement for each SQL text, prepared or not, for its life ("holds one statement for each SQL text for the life of the connection"). A caller keeps each text constant, so the set stays as small as the code's texts.
