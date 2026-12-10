# Opening an Attachment in Obsidian's reader carries the item ID, not the path

The Companion's "Open PDF in Obsidian" sends ZotLit's own action, `obsidian://zotlit/open-attachment`, with the Zotero item ID and the Source Id, and the plugin resolves the file path on the Obsidian side. A Public URI Link is permanent and can be embedded, so an absolute path in it is a fact of one device that goes stale, and the Source Id is the gate that aims the action at the configured install.

## Considered Options

- **Obsidian's built-in `obsidian://open?file=file:<abs>`**: works, but puts a device path in a permanent link and has no Source Id.
- **A ZotLit action that carries a path**: keeps the Source Id, but keeps the stale path, and Zotero would resolve paths that `@zotlit/db` already resolves.

## Consequences

- A file outside the vault opens through the `file:` prefix of `Vault.getFileByPath`, which Obsidian does not document, so an Obsidian update can break it; the open then fails with a notice, not with a wrong file.
- An Attachment inside the vault opens by its vault-relative path, because the vault's file map and the PDF annotation editor key a file by that path.
