# @zotlit/protocol

Wire contracts for ZotLit ↔ Zotero HTTP requests and Obsidian Public URI Links.

## Wire format

- **HTTP-notify events** (`src/notify.ts`) — what Zotero actively pushes to `POST {host}/notify`. Implemented as Effect schemas (`notifyEventSchema` + its `Type`, `NotifyEvent`); the Local Server request app (`packages/plugin-services/src/obsidian/local-server/live-update-app.ts`) decodes request bodies with the schema.
- **Public URI Links** (`src/url.ts`) — permanent `obsidian://zotlit/*` links opened through `Zotero.launchURL`. Read the action ids, builders, parsers, and schemas in `src/url.ts`; `src/wire-format.test.ts` is the canonical inventory of their emitted wire surface.

Consumed by both `apps/zotero` (encoder) and `apps/obsidian` (decoder). See `GLOSSARY.md` for the compatibility vocabulary and transport boundaries.

### Extending the wire format

The two transports evolve under two different policies (see `GLOSSARY.md`).

**Public URI Link** (`obsidian://zotlit/*`, `url.ts`) — unversioned and permanent, so **additive-only**:

- Existing action ids and their required query fields are a frozen contract; an embedded link must keep working across plugin versions.
- Only add **optional** fields with a safe default (as `scope` does). Never bump `PROTOCOL_VERSION` for a URL-only change — the receiver does not version-check URLs.
- A genuine breaking change requires a **new** action id, with the old handler preserved indefinitely. There is no runtime gate.
- Declare each handler with `linkHandler` and its `publicLinks` entry, so it decodes with the query bound to its action id. `apps/obsidian/src/released-links.json` holds links that releases made. Its test fails for each field and each enumerated value of a `publicLinks` query that no entry gives, unless `newSinceLastRelease` in `released-links.test.ts` names it: add the link when a release makes it, and leave each entry as it is. `pnpm lint` refuses a change to an entry that the latest semver release tag holds.

**Ephemeral HTTP Request** (`POST /notify`, `PUT …`, `notify.ts` + the `*RequestSchema` bodies) — strictly version-matched:

- Bump `PROTOCOL_VERSION` in `src/version.ts` when an HTTP body/header schema change breaks an older peer. Its compat check gates every HTTP request (`426` on mismatch).
- Add an optional field without a bump when it is backward compatible in both directions: an older peer ignores it, and the newer peer keeps the old behavior when the field is absent or does not parse.

For either transport, update the inline snapshot in `src/wire-format.test.ts` — the canonical guard for the wire surface, with one `*WireSurface()` helper per transport. Add a helper for a new transport so it's covered too. Regenerate with `pnpm --filter @zotlit/protocol exec vitest run src/wire-format.test.ts -u`, then review the diff (don't blind-accept).
