# The Annotation Source is atomic per Attachment

The annotation repository reads an Attachment's Annotations from one Annotation Source at a time: the Zotero Local API while Zotero answers the capability probe, otherwise the Zotero DB through the database service. The switch is capability-driven, never per request, and a read result carries its source internally while both surfaces present one continuous collection ([ADR 0047](0047-annotation-reading-is-continuous-and-editing-is-an-added-capability.md)). The two record sets never join — the prototype's projection of Zotero Local API fields onto DB rows keyed by Indexed Key, which dropped every remote-only row, is not carried forward. Zotero stores item and library `clientVersion` in its database and the read model includes those versions, yet database reading remains a read-only adapter by design; writes always use the Zotero Local API. Reads on the Zotero Local API need no key, so an unauthorized session still reads from it; authorization gates writes alone. Both partitions live in one query-core cache behind the repository, and the DB partition is dropped wholesale on every database refresh.

## Considered Options

- **Project remote fields onto DB rows** (rejected): an Annotation created in Obsidian is missing until SQLite catches up, and a stale DB row can carry a live version number, which is exactly the mix a `412` conflict cannot untangle.
- **Per-request fallback** (rejected): two adjacent Attachments could render from different sources, and one list could show a card the other cannot edit, with nothing to explain why.
- **One source per moment, replaced atomically** (chosen): a record set is either wholly from the writable Local API or wholly from the read-only DB adapter, and the source travels with the result internally so write gates and caches know which partition it came from.

## Consequences

- A write while the source is the Zotero DB (or on a record without an object version) is refused with a typed `db-source` failure before any request, because database reading is a read-only adapter by design.
- Consumers learn of a switch through the repository's own change event and re-read; nothing patches a list in place. Refresh keeps the published result until a complete replacement is ready ([ADR 0047](0047-annotation-reading-is-continuous-and-editing-is-an-added-capability.md)).
- The Zotero DB partition may be older than the Zotero Local API partition it replaces; source handoff preserves acknowledged writes and waits for a compatible database revision instead of merging a "best of both" ([ADR 0047](0047-annotation-reading-is-continuous-and-editing-is-an-added-capability.md)).
