# Obsidian `obsidian://zotlit/*` URIs are unversioned, permanent artifacts

An `obsidian://zotlit/*` link is a public artifact users can embed in notes, webpages, and bookmarks, so it must keep working across plugin versions. We removed the `v` version param from the URL transport entirely: the Zotero builders no longer emit it and the Obsidian receiver no longer checks it — a link is honored whenever its query structurally validates, whatever version created it. The HTTP transport is unchanged: it stays strictly matched via the `X-Zotlit-Protocol-Version` header (`426` on mismatch), because those requests are ephemeral and generated in lockstep by the running companion. `PROTOCOL_VERSION` now means "HTTP wire version" and bumps only on HTTP body/header changes.

## Consequences

- **URL wire format is additive-only.** Existing action ids and their required fields are a frozen contract; future changes may only add optional fields with safe defaults (as `scope` already does). A genuine breaking change requires a **new** action id, with the old handler preserved indefinitely. There is no runtime gate to catch a violation — the discipline is the only guardrail.
- **Structural validation is the sole URL gate** (alongside the version-independent `source-id` install check). A link that no longer parses degrades to the existing "invalid link" notice rather than a "please update" one.

## Source Id and HTTP notification bodies

Because a file URI escapes each UTF-8 byte, NFC on the URI string cannot join
a composed folder name (`Caf%C3%A9`) and a decomposed one (`Cafe%CC%81`) when
the two runtimes read the same folder in different Unicode forms (for example,
when one side gets the home folder from the platform and the other from
`HOME`). The Source Id writer stays as it is so every Source Id already in a
link keeps its value; the Obsidian receiver accepts a set of Source Ids
computed over its profile and data paths as given, over both paths in NFC, and
over both paths in NFD (`acceptedSourceIds` in
`packages/protocol/src/source-id.ts`). Changing the writer was
rejected because it would change the Id of an install whose two runtimes
already agree on a decomposed path, breaking saved links. Accepted limit: a
path that mixes both forms in one string, or a profile path and a data path in
different forms, matches only when one of the three spellings equals the
sender's.

## Launch from Zotero

A batch PUT discarded at the Source Id gate returns an HTTP 409 (`SOURCE_MISMATCH_STATUS` in `@zotlit/protocol`), and the Companion tells the user about the mismatch. Request bodies and headers stay the same, so `PROTOCOL_VERSION` stays 9. Accepted limit: an older Companion reads the 409 as a failed response and shows its generic failure message, with no mismatch reason; in all four pairings of old and new versions, an accepted batch returns 204 and shows the handoff. Rejected: a `PROTOCOL_VERSION` bump, because no request body or header changes, no pairing loses a prior result, and a bump would answer HTTP 426 to every request from an older Companion.
