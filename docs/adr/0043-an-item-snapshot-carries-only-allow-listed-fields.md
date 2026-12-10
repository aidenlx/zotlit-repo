# An Item Snapshot carries only allow-listed fields

The Item Snapshot exporter spread every Zotero field and custom field of the selected Item, its related Items, and each annotation's parent Item into the snapshot. The redaction review on map [#835](https://github.com/aidenlx/zotlit/issues/835) decided that the exporter emits only the fields that the generated Zotero field schema declares, plus the Item's custom fields, so a field that Zotero adds later stays out until someone declares it. Annotation text and comments, tag and collection names, attachment file names, the Extra field, and vault-relative link targets stay in, because a template renders them.

## Consequences

- Absolute paths, attachment contents, child-note bodies, annotation image bytes, and Zotero cache paths never leave.
- An export with a root that the Template contract does not declare fails, so no snapshot passes through unpruned.
