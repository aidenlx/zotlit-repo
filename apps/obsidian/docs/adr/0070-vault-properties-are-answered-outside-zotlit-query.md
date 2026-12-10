# Vault properties are answered outside ZotLit Query, and `limit` counts the rows the researcher sees

A Query View property `vault.<name>` is the value of the frontmatter key `<name>` on the Item's Literature Note. The plugin answers vault properties from the vault, and `@zotlit/item-query` never reads them, because the engine reads the Zotero database in a worker and has no access to the vault's metadata cache. ZotLit Query applies the filter, the sort and the limit itself, so the Query View plans a vault sort or a vault filter before the engine runs, and `limit` counts the rows that the researcher sees.

## Considered Options

- **A vault dataset or field inside `@zotlit/item-query`**: a second data source and a new request shape in the engine for one plugin feature.
- **Sort or filter the returned rows after the engine runs**: the engine has already applied `limit`, so "the first 20 unread" would show fewer than 20 rows, or the wrong 20.

## Consequences

- Opening an editor does not create a note.
