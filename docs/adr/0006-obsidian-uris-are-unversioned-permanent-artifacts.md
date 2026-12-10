# Obsidian `obsidian://zotlit/*` URIs are unversioned, permanent artifacts

An `obsidian://zotlit/*` link is a public artifact that researchers embed in notes, web pages and bookmarks, so it must keep working across plugin versions. The URL transport carries no version: the receiver honors a link whenever its query validates, whatever version made it. The HTTP transport keeps a strict version match through the `X-Zotlit-Protocol-Version` header (`426` on a mismatch), because its requests are short-lived and the running Companion makes them in step with the plugin; `PROTOCOL_VERSION` is the HTTP wire version.

## Consequences

- The URL wire format is additive-only. The action ids and the required fields of released links are a frozen contract; a change may add only optional fields with safe defaults. A breaking change needs a new action id, and the old handler stays.
- `PROTOCOL_VERSION` changes only when an HTTP body or header changes. A bump answers `426` to every request of an older Companion, so a new status, such as the `409` of a refused batch, keeps the version.
- A link that no longer parses shows the "invalid link" notice, not a "please update" notice.
- The Source Id writer stays as it is, so each Source Id already in a link keeps its value; the receiver accepts the Id over its paths as given, in NFC and in NFD, because the two runtimes can read one folder in different Unicode forms.
