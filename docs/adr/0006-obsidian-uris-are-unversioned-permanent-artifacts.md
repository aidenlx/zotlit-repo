# Obsidian `obsidian://zotlit/*` URIs are unversioned, permanent artifacts

An `obsidian://zotlit/*` link is a public artifact users can embed in notes, webpages, and bookmarks, so it must keep working across plugin versions. We removed the `v` version param from the URL transport entirely: the Zotero builders no longer emit it and the Obsidian receiver no longer checks it — a link is honored whenever its query structurally validates, whatever version created it. The HTTP transport is unchanged: it stays strictly matched via the `X-Zotlit-Protocol-Version` header (`426` on mismatch), because those requests are ephemeral and generated in lockstep by the running companion. `PROTOCOL_VERSION` now means "HTTP wire version" and bumps only on HTTP body/header changes.

## Consequences

- **URL wire format is additive-only.** Existing action ids and their required fields are a frozen contract; future changes may only add optional fields with safe defaults (as `scope` already does). A genuine breaking change requires a **new** action id, with the old handler preserved indefinitely. There is no runtime gate to catch a violation — the discipline is the only guardrail.
- **Structural validation is the sole URL gate** (alongside the version-independent `source-id` install check). A link that no longer parses degrades to the existing "invalid link" notice rather than a "please update" one.
- **A new-Zotero + not-yet-updated-Obsidian pairing briefly rejects v-less links** as "missing version" until the plugin updates. This self-heals and already broke on any prior version bump, so it is an accepted transient, not a regression.

## Source Id and HTTP notification bodies

`packages/protocol/src/source-id.ts` derives the Source Id independently on
both sides from Zotero's profile and data directory file URIs. The sender uses
Gecko's file URI serializer and the receiver uses Node's. The normalizer
removes trailing slashes because Gecko can append one to a directory, folds
the Windows drive letter to uppercase, and normalizes literal Unicode to NFC.

Because a file URI escapes each UTF-8 byte, NFC on the URI string cannot join
a composed folder name (`Caf%C3%A9`) and a decomposed one (`Cafe%CC%81`) when
the two runtimes read the same folder in different Unicode forms (for example,
when one side gets the home folder from the platform and the other from
`HOME`). The Source Id writer stays as it is so every Source Id already in a
link keeps its value; the Obsidian receiver accepts a set of Source Ids
computed over its profile and data paths as given, over both paths in NFC, and
over both paths in NFD (`acceptedSourceIds` in
`packages/protocol/src/source-id.ts`). The Zotero preference snapshot holds the
set, and both the link gate and the Live Update HTTP gate match against it. The first entry is the Id the writer
computes, and settings and CLI output display that Id. Changing the writer was
rejected because it would change the Id of an install whose two runtimes
already agree on a decomposed path, breaking saved links. Accepted limit: a
path that mixes both forms in one string, or a profile path and a data path in
different forms, matches only when one of the three spellings equals the
sender's.

HTTP sends the id in `X-Zotlit-Source-Id` and the receiver checks it at the
transport edge. Install-specific public links carry `source-id` and require
a known matching install. The Companion can put diagnostic directory paths in
the notification JSON body when debug logging is on. JSON preserves non-ASCII
paths.

The Literature Note status response lists Indexed Keys with at least one
note. An absent key means the vault has no Literature Note for that item.

## Note and library actions

Builders emit
optional parameters when the caller supplies a non-default choice:

- Full update is the default. It refreshes managed frontmatter and managed
  body content. Metadata update changes managed frontmatter only.
- Library-wide updates and imports name exactly one library, regardless of
  the receiver's configured discovery scope. Zero or an absent library
  parameter names the personal library. An optional collection limits the
  action to that collection and its descendants. A collection key uses the
  same Zotero key format as an item key. Library-wide imports collect both
  child and standalone notes.
- `show-in-library` uses the Indexed Key, which follows the Item across
  synced devices. It omits the install-specific Source Id so a link in a
  note can work on each device.

## Shared Zotero keys and Zotero links

`packages/zotero-types/src/keys.ts` validates the upstream eight-character
item alphabet in one place. This also protects queries that reach Zotero's
Local API, where a malformed parent key can give unrelated results.

## Launch from Zotero

The Companion uses Zotero's external launcher for Obsidian links so Zotero checks the registered OS handler and clears its Mozilla environment variables. Gecko 140.15 requires the triggering principal that older Zotero calls omit. Affected builds can raise `NS_ERROR_ILLEGAL_VALUE` before reaching the OS handler. The Companion preserves Zotero's default path, propagates other error results, and uses the host's external protocol service for that compatibility case. The host supplies the relevant Services members even though the sandbox types omit them. [Zotero launcher](https://github.com/zotero/zotero/blob/10.0.2/chrome/content/zotero/xpcom/zotero.js) · [Gecko external protocol launcher](https://hg.mozilla.org/releases/mozilla-esr140/file/FIREFOX_140_15_0esr_RELEASE/uriloader/exthandler/nsExternalHelperAppService.cpp#l1012)

The Companion sends a batch by URI up to 2,000 characters to avoid OS-handler truncation on some platforms. Larger batches use a PUT to the Obsidian listener. A PUT cannot bring Obsidian forward, so the Companion uses a progress window to tell the user to continue there. A source mismatch on a Literature Note status GET or a `/notify` POST returns a bodyless HTTP 204 (for note status it keeps the existing cache, since a successful status response contains a valid key list). A batch PUT discarded at the Source Id gate returns an HTTP 409 (`SOURCE_MISMATCH_STATUS` in `@zotlit/protocol`), and the Companion tells the user about the mismatch. Request bodies and headers stay the same, so `PROTOCOL_VERSION` stays 9. Accepted limit: an older Companion reads the 409 as a failed response and shows its generic failure message, with no mismatch reason; in all four pairings of old and new versions, an accepted batch returns 204 and shows the handoff. Rejected: a `PROTOCOL_VERSION` bump, because no request body or header changes, no pairing loses a prior result, and a bump would answer HTTP 426 to every request from an older Companion.

## Run and notice boundary

Refuse an invalid Profile selector at the boundary so an explicit choice cannot become Default.

Wait for the Note Index's first full scan before returning Literature Note
keys. If the wait ends because the service stopped, return HTTP 404 so the
Companion keeps its prior status. Returning a partial set as HTTP 200 would
tell the Companion that unscanned notes do not exist.

Keep action constants independent of body imports so the entry can
register them early. Follow Obsidian's one-handler-per-verb convention.
