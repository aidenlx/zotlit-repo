# An Item Snapshot carries only allow-listed fields

The Item Snapshot exporter spreads every Zotero field and custom field of the selected Item, its related Items, and each annotation's parent Item into the snapshot. Decided in the redaction review on map [#835](https://github.com/aidenlx/zotlit/issues/835): the exporter emits only fields declared in the generated Zotero field schema plus the Item's custom fields, and a test diffs the exported shape against that declaration so a new field is redacted until someone declares it. The `weblink` is the value the note carries, for a personal and a group library alike: the Item Snapshot stays in memory (the Template Workbench preview) or becomes a bundled Sample Item at build time, and no product path writes it to a file that a researcher shares. Annotation text and comments, tag and collection names, attachment file names, the Extra field, and vault-relative link targets stay in, because a template renders them. Absolute paths, attachment contents, child-note bodies, annotation image bytes, and Zotero cache paths never leave, as before.

## Consequences

- Sample Items are regenerated from the allow-listed exporter; the snapshot test that fails on a contract bump also fails on an undeclared field.
- The `unavailable` list covers every root in the snapshot, including standalone annotation roots, and a citation style whose CSL carries no title falls back to its id rather than its file name.
- A template that prints `zt.weblink` previews the same link that the note written in Obsidian holds. The Fixture has no account username, so a bundled Sample Item has a null `weblink`, and a test checks that no Sample Item holds an account segment.

## Snapshot export boundary

Use the generated contract to identify roots and Item-shaped records.
Fail export when the root is unknown so a snapshot cannot pass through
unpruned. Preserve serializer markers as their own shapes. When a field
can be one of several object shapes, combine their declared properties
and still prune the record. On Item-shaped records, also keep the
Zotero fields for the actual Item type, their base-field aliases, and
fields declared by the user's Custom Item Fields. Include declarations
from related Items because they can contribute fields to the note root.

Export the web link as the note builds it, from the account username of
the database. Report redacted values, such as attachment paths, as
unavailable. A Child Note without a vault target
still links to Zotero. Reject disallowed provenance and vault paths.

Keep the snapshot schemas browser-safe: the host-free layer of `notes`
validates its bundled sample Items with them. Keep the Item's filter row
optional so older exports and Items outside the live top-level dataset can
still load.
[Allowlist](../../packages/zotero-reads/src/worker/snapshot/allowlist.ts) · [Snapshot schema](../../packages/zotero-reads/src/contract/snapshot/schema.ts)

When serializing a selected field, keep helper metadata at its original
path. A missing contract entry reports a stale build artifact
separately from an error while evaluating data.
[Field serialization](../../packages/db/src/template-data/serialize.ts)
