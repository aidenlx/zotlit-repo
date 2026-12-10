# Annotation locks come from the Zotero database, apart from the Editing Capability

Zotero's reader locks an Annotation that is External or that another user created in a group library (`annotations.js`: `readOnly = isExternal || !isAuthor`), but the Local API does not enforce this: a write to an External Annotation succeeds, and a PATCH to another user's Annotation fails as a bare `500`. So ZotLit applies the lock itself, as a Locked Annotation with a Lock Reason, apart from the Editing Capability: the capability describes the connection to an Attachment and changes with probes and authorization, while a lock is a fixed fact about one Annotation. A verb acts only when both allow it. ZotLit reads the lock facts from the Zotero database also when the Local API is the Annotation Source, because Zotero's item JSON carries neither `annotationIsExternal` nor the creator; the facts sit beside the record set, so the Annotation Source stays atomic ([ADR 0034](0034-the-annotation-source-is-atomic-per-attachment.md)).

## Considered Options

- **A value of the Editing Capability for each Annotation** (rejected): mixes a fixed fact of one Annotation into a connection state of an Attachment.
- **A ZotLit Companion endpoint that returns Zotero's own `readOnly`** (rejected): exact, but makes a correct edit gate depend on an optional install.

## Consequences

- The rule follows Zotero's reader verb by verb.
- Unknown facts mean not locked, also where the database was never read for the Attachment.
