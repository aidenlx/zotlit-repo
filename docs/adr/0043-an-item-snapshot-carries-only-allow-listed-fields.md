# An Item Snapshot carries only allow-listed fields

The Item Snapshot exporter spread every Zotero field and custom field of the selected Item, its related Items, and each annotation's parent Item into the snapshot. Decided in the redaction review on map [#835](https://github.com/aidenlx/zotlit/issues/835): the exporter emits only fields declared in the generated Zotero field schema plus the Item's custom fields, and a test diffs the exported shape against that declaration so a new field is redacted until someone declares it. The `weblink` is the value the note carries, for a personal and a group library alike: the Item Snapshot stays in memory (the Template Workbench preview) or becomes a bundled Sample Item at build time, and no product path writes it to a file that a researcher shares. Annotation text and comments, tag and collection names, attachment file names, the Extra field, and vault-relative link targets stay in, because a template renders them. Absolute paths, attachment contents, child-note bodies, annotation image bytes, and Zotero cache paths never leave, as before.

## Consequences

- The `unavailable` list covers every root in the snapshot, including standalone annotation roots, and a citation style whose CSL carries no title falls back to its id rather than its file name.
- A template that prints `zt.weblink` previews the same link that the note written in Obsidian holds. The Fixture has no account username, so a bundled Sample Item has a null `weblink`, and a test checks that no Sample Item holds an account segment.

## Snapshot export boundary

Fail export when the root is unknown so a snapshot cannot pass through
unpruned. On Item-shaped records, also keep the
Zotero fields for the actual Item type, their base-field aliases, and
fields declared by the user's Custom Item Fields. Include declarations
from related Items because they can contribute fields to the note root.

Report redacted values, such as attachment paths, as
unavailable. A Child Note without a vault target
still links to Zotero. Reject disallowed provenance and vault paths.

Keep the snapshot schemas browser-safe: the host-free layer of `notes`
validates its bundled sample Items with them. Keep the Item's filter row
optional so older exports and Items outside the live top-level dataset can
still load.
