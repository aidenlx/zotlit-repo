# An Item Snapshot carries only allow-listed fields

The Item Snapshot exporter spread every Zotero field and custom field of the selected Item, its related Items, and each annotation's parent Item into the snapshot. Decided in the redaction review on map [#835](https://github.com/aidenlx/zotlit/issues/835): the exporter emits only fields declared in the generated Zotero field schema plus the Item's custom fields, and a test diffs the exported shape against that declaration so a new field is redacted until someone declares it. The `weblink` is the value the note carries, for a personal and a group library alike: the Item Snapshot stays in memory (the Template Workbench preview) or becomes a bundled Sample Item at build time, and no product path writes it to a file that a researcher shares. Annotation text and comments, tag and collection names, attachment file names, the Extra field, and vault-relative link targets stay in, because a template renders them. Absolute paths, attachment contents, child-note bodies, annotation image bytes, and Zotero cache paths never leave, as before.

## Snapshot export boundary

Keep the snapshot schemas browser-safe: the host-free layer of `notes`
validates its bundled sample Items with them.
