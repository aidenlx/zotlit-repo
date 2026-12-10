# Editing requires a Remembered Authorization; Zotero's Allow leaves ZotLit read-only

Zotero's write dialog offers Allow, Always Allow and Deny, and ZotLit cannot hide Allow. Allow issues a key that Zotero uses up on the first authenticated write, so it pays for one request: it cannot serve a group action, which sends one request for each Annotation, and supporting it needed its own capability state and save rules. ZotLit therefore discards Allow's key and asks for Always Allow. When the researcher closes Zotero's dialog, Zotero records Always Allow and sends a remembered grant, so ZotLit saves a remembered grant only after the researcher confirms it in Obsidian.

## Considered Options

- **Keep Allow's key and use it for the next write** (previous): no lasting grant, but separate state and save rules, and no group actions.
- **Ask Zotero again at once after Allow**: opens Zotero's dialog with no action in Obsidian, against [ADR 0038](0038-write-authorization-starts-only-from-a-user-gesture.md), and Zotero allows five prompts a minute.
- **Use up the refused key with a write made to fail**: depends on the order of Zotero's internal checks.
- **Trust `remember: true`** (previous): turns on editing for the grant that Zotero sends when the dialog is closed.

## Consequences

- A discarded key stays in Zotero's key store: an unused key has no expiry, and the Local API cannot revoke it; Zotero's **Clear** removes it. The key permits only writes to a database that each local process can already read ([ADR 0037](0037-a-remembered-authorization-is-a-per-device-secret-bound-to-the-zotero-server-id.md)).
