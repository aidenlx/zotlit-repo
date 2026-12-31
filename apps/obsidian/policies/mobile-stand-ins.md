# Mobile stand-ins

`src/mobile/stand-ins.ts` gives each desktop service that a feature's Obsidian value requires and Mobile lacks. Each new stand-in is one of three kinds. The reviewer checks that the kind matches what Mobile shows:

- **Absent:** the tag holds `Option.none()`, as `VaultDiskOption` does, so each reader handles the missing capability in its type. When Mobile lacks only one action, that member is the Option, as `insert` of `AnnotationNoteActions` is.
- **Adapter:** the service does the work through an Obsidian API that Mobile has, such as a workspace leaf or `requestUrl`.
- **Notice:** the action shows a notice from `messages/{locale}.json` that it needs the Obsidian desktop app.

When only desktop uses a service, move its tag to a `desktop/` folder, so that Mobile needs no stand-in.

An **inert** stand-in answers the empty state (no items, `false`, `null`, a Stream that never emits), so its reader cannot tell that Mobile lacks the service. The lint `zotlit-runtime/no-inert-service` refuses a new one: make it Absent, or move the tag. `INERT_SERVICES` of [host-reads.ts](../../../packages/config/host-reads.ts) lists the present ones, each with the last day that it may stay.

A stand-in answers with a value a reader can trust. Where the desktop value is a path or a handle that Mobile does not have, give its absence as a type (Absent), and give the reader the decision.
