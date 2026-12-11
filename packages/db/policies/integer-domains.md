# Zotero integer domains

Zotero stores enum-like domains as raw integers (`itemAttachments.linkMode`, `itemTags.type`, `creators.fieldMode`).

- Define the int-to-name map in `src/lib/zt-*.ts` (`ANNOT_TYPE`, `LINK_MODE`, etc.). Export the key type and name type (`LinkMode` / `LinkModeName`).
- Apply the raw key type at the schema boundary: `integer().$type<...>()` in `drizzle/schema.ts`. For a domain with no key type, add its `zt-*` module.
- Export a `<domain>ToName` converter that returns `<Name> | "unknown"` and logs a warning through `logLibrary` on unknown values.
- Query models carry the raw typed integer. Template-facing helpers resolve via the converter.
