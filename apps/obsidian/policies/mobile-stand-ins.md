# Mobile stand-ins

`src/obsidian/mobile/stand-ins.ts` gives each desktop service that a feature's Obsidian value requires and Mobile lacks. Each stand-in is one of four kinds. The reviewer checks that the kind matches what Mobile shows:

- **Absent:** the tag holds `Option.none()`, as `VaultDiskOption` does, so each reader handles the missing capability in its type.
- **Inert:** the service answers the empty state (no items, `false`, `null`, a Stream that never emits). Use it only when every reader hides or skips the UI that needs the service on Mobile. The Mobile setting tab outline (`src/setting-tab/ids.test.ts`) shows the rows that Mobile renders.
- **Adapter:** the service does the work through an Obsidian API that Mobile has, such as a workspace leaf or `requestUrl`.
- **Notice:** the action shows a notice from `messages/{locale}.json` that it needs the Obsidian desktop app.

A stand-in answers with a value a reader can trust. Where the desktop value is a path or a handle that Mobile does not have, give its absence as a type (Absent), and give the reader the decision.
