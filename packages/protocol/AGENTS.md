# @zotlit/protocol

Wire contracts for ZotLit ↔ Zotero HTTP requests and Obsidian Public URI Links.

## Wire format

Consumed by both `apps/zotero` (encoder) and `apps/obsidian` (decoder). See `GLOSSARY.md` for the compatibility vocabulary and transport boundaries.

### Extending the wire format

The two transports evolve under two different policies (see `GLOSSARY.md`).

**Public URI Link** (`obsidian://zotlit/*`, `url.ts`) — unversioned and permanent:

- Declare each handler with `linkHandler` and its `publicLinks` entry, so it decodes with the query bound to its action id. `apps/obsidian/src/released-links.json` holds links that releases made: add the link when a release makes it, and leave each entry as it is. `pnpm lint` refuses a change to an entry that the latest semver release tag holds.

**Ephemeral HTTP Request** (`POST /notify`, `PUT …`, `notify.ts` + the `*RequestSchema` bodies) — strictly version-matched:

- `src/http-surface.json` holds the HTTP headers and bodies of HEAD, except the `409` body, which the Companion can do without. `pnpm lint` compares it with the surface of the latest plugin tag and the latest Companion tag in its history, and says when `PROTOCOL_VERSION` needs a bump and when the file shows no reason for one. The file cannot show a changed meaning, or a value that only a handler, a `decodeTo` step or a check after `decodeTo` refuses. Put each check before `decodeTo`. When a change that the file cannot show breaks an older peer, give the field a new name and bump `PROTOCOL_VERSION`.
- Add an optional field so that the newer peer keeps the old behavior when the field is absent or does not parse.

After a change of either transport, regenerate its recorded surface with `pnpm --filter @zotlit/protocol exec vitest run -u`, then review the diff (don't blind-accept): the inline snapshot in `src/wire-format.test.ts` for the links, with one `*WireSurface()` helper per link, and `src/http-surface.json` for HTTP. Add a helper for a new transport so it's covered too.
