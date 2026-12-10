# Imported Notes render under Profiles with explicit stamps

Spec [#865](https://github.com/aidenlx/zotlit/issues/865) kept Imported Notes outside the Profile system (one global folder; "Profiles for Imported Notes" out of scope). The [#876](https://github.com/aidenlx/zotlit/issues/876) grilling overturned that: an Imported Note is created and re-imported under a Literature Note Profile, and the Profile — not vault-global settings — supplies its import folder, colored-highlights and annotations-as-template behavior, display-layer citation style, and annotation template.

**Explicit stamps, no implicit inheritance.** Every Imported Note carries the same `zotlit-profile` system frontmatter stamp as a Literature Note. Because side-effect imports do not exist ([ADR 0079](0079-the-literature-note-body-is-the-users-and-rendering-has-no-side-effects.md)), the stamp is written once at creation from an explicit import: an item-attached note copies the parent's Literature Note stamp, and a standalone note (or an attached note whose item has no Literature Note) gets the default Profile. The stamp is re-emitted on every whole-body overwrite. After creation, writes follow the stamp: changing the item's Profile changes nothing about its Imported Notes, and an absent stamp means the default Profile, never "ask the parent." The considered alternative — a dynamic chain (own stamp → parent's stamp → default) resolved at every write — was rejected as too implicit: a note's behavior could change because a _different_ note was edited. The interactive Profile switch on a Literature Note may offer "also switch this item's imported notes" as an opt-in; headless surfaces follow stamps, and no import surface accepts an explicit Profile parameter.

**The default Profile is the one inheritance root.** Profile bindings widen to five sparse keys (literature folder, citation style, import folder, colored highlights, annotations-as-template); a Profile that leaves one unset inherits from the default Profile, whose total bindings record lives in settings while every other Profile's sparse bindings live in its document's manifest ([ADR 0031](0031-a-literature-note-profile-is-its-document.md)). The vault-global settings keys behind all five retire through a silent settings-shape migration on load — users configure note behavior in exactly one place. The import folder applies at create time only; re-import overwrites in place and never relocates a file.

**The annotation template lives in the Profile document.** Each Profile document carries a required final Annotation Section that replaces the global `annotation` slot and supplies all annotation rendering under its Profile (drag-insert resolves the annotation's parent item's stamped Profile; Annotation Paragraph subsuming uses the Imported Note's Profile); see [ADR 0035](0035-profile-annotation-section.md). The annotation template became required in the [#880](https://github.com/aidenlx/zotlit/issues/880) grilling. A Profile without a document exists only as the un-ejected default (`zotlit-profile.default.md`, [ADR 0031](0031-a-literature-note-profile-is-its-document.md)).

ADR 0001 stands: Imported Notes are mirrors with whole-body overwrite — the Profile parameterizes the conversion, not the update contract. Decided in [#876](https://github.com/aidenlx/zotlit/issues/876) on map #835.

## Child Note conversion

Use schema 6 or later for linked Zotero marks. Use Plain HTML conversion when the marker is missing or invalid. Report a known version below the minimum with a legacy-format callout.

Leave nested paragraphs in their original lists, quotes, or table cells so a callout does not break their structure. Link an unavailable excerpt with its Durable Annotation Link so it works across devices.

Pass pre-rendered callout Markdown as an encoded attribute because Turndown collapses whitespace in DOM text.

Replace accepted paragraphs before the image rule runs, so it cannot copy a storage image that the callout replaces. Use a zero-width placeholder in the detached document's sentinel to pass Turndown's blank-node check. Keep declined or blank callouts on the inline path so their original content survives. Limit blank-run normalization to the rendered callout so the source body's code and math blocks retain significant whitespace.

A malformed Annotation payload keeps the converted text. A valid mark with a missing attachment reference keeps its formatting without a backlink.

Keep the Profile's own citation style separate from its effective binding so the note's style stamp records only an override. When a note moves between Profile folders, preserve the part of its path under the source folder. Use the filename alone when the source Profile is unknown or the note is outside its folder.

Ask for consent before moving or stamping the note family, including the option to apply the Profile to Imported Notes. A Profile made in the picker joins the plan. A switch changes the stamp for the next update. Removing the stamp selects Default. Finish the move, stamping, and rollback even if the caller is interrupted. On failure, restore stamps in reverse write order, including the failed write because it may have reached the vault, then restore the path.

When a Companion request omits a Profile, accept an existing note with its current stamp. An explicit Default is a real selection and conflicts with a different stamp.
