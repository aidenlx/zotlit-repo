# @zotlit/protocol

Wire contracts for ZotLit ↔ Zotero HTTP requests and Obsidian Public URI Links.

## Wire format

Consumed by both `apps/zotero` (encoder) and `apps/obsidian` (decoder). See `GLOSSARY.md` for the compatibility vocabulary and transport boundaries.

### Extending the wire format

The transports evolve under different policies (see `GLOSSARY.md`).

**Public URI Link** (`obsidian://zotlit/*`, `url.ts`) — unversioned and permanent. `publicLinks` declares each handler, and `apps/obsidian/src/released-links.json` holds the links that releases made. After a change, regenerate its recorded surface with `pnpm --filter @zotlit/protocol exec vitest run src/wire-format.test.ts -u` and review the diff: the inline snapshot holds the links, with one `*WireSurface()` helper per link.

**Obsidian API** (`src/obsidian-api.ts`) — the typed Effect `HttpApi` of the requests that the Companion sends to the plugin at `/zotlit/v1` (`notify`, `literature-notes` and `zotero-notes`). The Companion sends a client version header and a bearer token from `extensions.zotero.zotlit.localToken`, and errors are problems with a code and a status. The request and response schemas live in `src/notify.ts`, `src/note-status.ts` and `src/url.ts`. `src/obsidian-api.openapi.json` holds the OpenAPI document of `ObsidianApi` as `OpenApi.fromApi(ObsidianApi)` makes it.

**Companion API** (`src/companion-api.ts`) — the typed Effect `HttpApi` of the requests that the plugin sends to the Companion at `/zotlit/v1` (`files/download`, `paper-details/complete`, `paper-details/undo`). The plugin sends a client version header and a bearer token, and errors are problems with a code and a status. `src/companion-api.openapi.json` holds the OpenAPI document of `CompanionApi` as `OpenApi.fromApi(CompanionApi)` makes it.

After a change of `ObsidianApi` or `CompanionApi`, regenerate its OpenAPI document with `pnpm --filter @zotlit/protocol exec vitest run src/obsidian-api.test.ts -u` or `src/companion-api.test.ts -u`, then review the diff.
