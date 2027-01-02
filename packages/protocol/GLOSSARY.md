# ZotLit Protocol

The wire format for ZotLit ↔ Zotero communication. A Public URI Link and two typed HTTP APIs carry the actions under their own compatibility policies.

## Language

**Public URI Link**:
An `obsidian://zotlit/<action>?…` link built by ZotLit Companion, the Zotero add-on, for `Zotero.launchURL`. A permanent, embeddable artifact — it may be pasted into a note, a webpage, or a bookmark and opened long after it was created. Never version-gated: the Obsidian receiver honors any structurally valid link regardless of the plugin version that opens it. Evolves additive-only.
_Avoid_: protocol URL (ambiguous with the HTTP endpoints), deep link, ephemeral link

**Obsidian API**:
The typed Effect `HttpApi` (`ObsidianApi`) of the HTTP requests that the Companion sends to the Obsidian plugin at `/zotlit/v1`: `POST /notify`, `GET` and `PUT /literature-notes`, and `PUT /zotero-notes`. The Local Server serves it. Each request carries the `X-Zotlit-Client-Version` header, and the plugin refuses a Companion below its version with `426` and the problem code `client_update_required`, and a bearer token from `extensions.zotero.zotlit.localToken`. Errors are problems with a code and a status. `src/obsidian-api.openapi.json` records the contract as OpenAPI.
_Avoid_: notify call, live link, ephemeral request

**Companion API**:
The typed Effect `HttpApi` (`CompanionApi`) of the HTTP requests that the plugin sends to the Companion at `/zotlit/v1`: `POST /files/download`, `POST /paper-details/complete` and `POST /paper-details/undo`. The Companion serves it on `Zotero.Server.Endpoints`. Each request carries the `X-Zotlit-Client-Version` header, and the Companion refuses a client below its minimum with `426` and the problem code `client_update_required`, and a bearer token from `extensions.zotero.zotlit.localToken`. Errors are problems with a code and a status. `src/companion-api.openapi.json` records the contract as OpenAPI.
_Avoid_: companion client, file API

**Action**:
A verb in the `zotlit/*` namespace (`open`, `open-attachment`, `update`, `update-many`, `update-all`, `import-note`, `import-notes`, `import-all-notes`, `explore`, `show-in-library`, `open-in-reader`). An action id plus its required query fields is a frozen contract on the URL transport; a breaking change is expressed as a **new** action id, never by mutating an existing one.
_Avoid_: command, route, endpoint

**Indexed Key**:
The wire vocabulary for item identity across libraries: an 8-char base-32 Zotero item key, optionally suffixed `g<groupID>` for group-library items (`ABCD2345`, `ABCD2345g17`). The key space of Literature Note frontmatter and the Obsidian Note Index; the note-status response carries a set of them, validated against this pattern. The Zotero side formats one per row from the item key plus the library's group id. The grammar and its guards are in `@zotlit/zotero-types/keys`; resolving a key to a library lives in `@zotlit/db`, not here.
_Avoid_: item key (drops the library disambiguation), frontmatter key

**Freshness Signal**:
The payload-free `db/updated` notify event that an older Companion sends after Zotero write activity settles. ZotLit answers it with `204` and takes no action; it refreshes from its watch on the database files. The current Companion sends reader events only.
_Avoid_: item update, database event

**Source Id**:
The 8-char hex install fingerprint carried by every URL action (`source-id` query param). The sole targeting gate — an action is discarded when it does not match the configured install. Independent of versioning. The Obsidian API and the Companion API identify the peer by its bearer token instead.
_Avoid_: install id, client id
