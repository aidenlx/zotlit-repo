# A Literature Note Profile is its document

Spec [#865](https://github.com/aidenlx/zotlit/issues/865) shipped a Literature Note Profile in two homes: a settings record in `data.json` (ID, label, a pointer to the document, five sparse bindings) and the Literature Note Template document it pointed at (body, blocks, filename rule, Managed Frontmatter, and a dead `profileDefaults` suggestion of folder and citation style). The [#913](https://github.com/aidenlx/zotlit/issues/913) sharing prototype made the cost concrete: a Profile cannot be sent as one thing, and two vaults holding the same document have nothing that says it is the same Profile. Decided in [#916](https://github.com/aidenlx/zotlit/issues/916) on map [#835](https://github.com/aidenlx/zotlit/issues/835), before the record format shipped to any user — `main` is still at settings version 9 — so correctness and simplicity won over compatibility.

**The Profile is the document.** Every `zotlit-profile.<slug>.md` in the template folder is a Literature Note Profile; nothing registers, points at, or installs one, and a file that arrives by any route (paste, sync, git, drag) is a Profile the moment it is there. The manifest carries the Profile ID (`id`, the same twelve-character Nano ID as before, minted at creation and never authored), the label (`name`), and the five bindings as flat top-level keys (`folder`, `citationStyle`, `importFolder`, `importColoredHighlights`, `importAnnotationsAsTemplate`); `profileDefaults` is removed. The filename is `zotlit-profile.` plus the normalized label, with the ID appended only on collision, and it carries no identity: renaming keeps the Profile, dropping the prefix removes it from the registry. A duplicated Profile is a file copy that mints a fresh ID; a file that arrives with an ID the vault already holds is a second edition of that Profile, never a new one. Two labels may repeat — the ID disambiguates — but a file whose manifest fails validation, or either file of a colliding ID pair, is not a Profile: it is excluded from the registry and diagnosed in place, and its notes hit the unknown-Profile backstop, on the same principle as an unknown stamp — an ID ZotLit cannot trust is not resolved.

**The default Profile is the one settings record.** Its total bindings stay in `data.json` as the settings a new user expects to find in the settings tab; its look is the built-in template until the user ejects `zotlit-profile.default.md`, whose manifest carries the reserved `id: default` and no bindings (bindings there are a validation error). Existence of that file _is_ the ejected state — `data.json` keeps no document pointer at all. ADR 0027's sparse-over-total-root inheritance is unchanged; only the root's home is named. A sender is expected to leave folder keys unset so a shared file lands notes in the recipient's default folders, and the import preview shows folder and style as editable before anything is written.

**The file is the editor.** The settings tab keeps the Profile list, the default Profile's binding rows, and Open / Duplicate / Delete actions; editing any other Profile means editing its file, in keeping with [Obsidian ADR 0017](../../apps/obsidian/docs/adr/0017-workbench-mutates-frontmatter-config-vault-files-stay-agent-edited.md)'s line that vault files stay user- and agent-edited. A new `ProfileService` is the registry — fed by `TemplateService`'s document events filtered on the prefix, owning Profile resolution, create, duplicate, and delete-as-move, and refusing every resolution until the folder scan completes, so a note operation that runs earlier cannot misreport a Profile as unknown. The Pack install/revert service and its `note.template-pack-installs` records are deleted; the partial-bundling export survives as a pure function for the sharing prototype to reuse or drop.

## Considered options

- **Keep the two homes, handle sharing and sync at the import seam** ([#913](https://github.com/aidenlx/zotlit/issues/913)'s prototype): changes no format, but manages the symptoms and leaves two identically labelled rows that nothing can tell apart.
- **A per-vault override layer over the file** for the recipient-owned folder keys: re-creates the scatter it would fix; sparse-by-default sharing makes the format itself carry "the folder is the recipient's".
- **The default Profile as a file too, written on first load**: one model for every Profile, but a plugin-created file every user gets and a settings tab that edits YAML — rejected while the settings tab is the new user's door.

## Consequences

- The v9→v10 settings migration and the legacy converter ([#903](https://github.com/aidenlx/zotlit/issues/903)'s read-only window and prompted one-shot conversion are untouched) target the file format directly; the converter writes `zotlit-profile.default.md`. `note.profiles`, `note.template-pack-installs`, and the default's `document` pointer are removed rather than migrated; dev and Fixture vaults are rebuilt.
- In-vault overwrites bypass the refuse-on-user-edit gate the Pack service had; the second-edition consequences dialog at the import seam is the remaining guard, and [#913](https://github.com/aidenlx/zotlit/issues/913) decides what that seam is.
- [#914](https://github.com/aidenlx/zotlit/issues/914)'s create dialog writes a file; duplicate is a file copy; "duplicating Default is where a document first hits disk" dissolves — every non-default Profile is a file from birth. The Workbench keeps inspect commands for Profiles; an agent edits the file directly.

## Manifest ranges and pack operations

Keep unrelated source bytes during manifest edits and validate related key changes together so removed fields cannot leave an orphaned alias.

Plan writes by comparing the language and exact source of each stored partial. Leave matching files alone, ask before replacing different content, and treat unreadable known content as a conflict. Exact-name resolution and case-insensitive filesystems can disagree. The vault detects case-only conflicts and keeps the transport copy when a new file is refused.

Compare a Profile save with the exact source revision the caller loaded. Check the revision inside the live editor or vault rewrite and refuse if the file changed or disappeared. Create the Default document only when the caller expected it to be absent. When ejecting or duplicating Default, include the Managed Frontmatter currently in settings so it preserves the user's fields.

A Share sheet freezes the Profile's identity, effective bindings, and available partials once for both Copy and Save. Include the reserved Citation Template when the Profile calls it, because a document that carries partials renders with those partials alone. [ADR 0136](0136-a-document-that-carries-partials-renders-over-the-vault-partials.md) changes this rule: such a document renders over the vault's Shared Partials and Citation Template. Import uses the recipient's Citation Template. Drop a transport entry once it is answered by the unpacked or existing Shared Partial. Keep entries that cannot become a Shared Partial file so the Workbench can report them.

Refresh Profile consumers when the Template service publishes a new snapshot because bodies and partials can change independently of the manifest. Subscribe to the note's stamp by path, since it can change independently of the Profile registry and Obsidian file objects are cyclic.

A Profile write already owned by the service can finish while the dialog stops waiting.

Import opens the same consent sheet for a new or existing Profile ID. It can read the clipboard or a selected file, and reports an unreadable or empty source. Defer source-picker dismissal by one microtask because the native suggester closes before it delivers the selected source.

Leave a differing existing partial in place until the researcher consents to replace it.

A destination dialog keeps its user close action disabled during the Profile write. Scope teardown can dismiss the dialog while the admitted write finishes.

Keep the target revision fixed while the researcher changes their Match or conflicting partial choices. Use those same choices for the preview and the write. Keep the Profile ID length in the localized validation message aligned with the ID rule.

The editor locates Managed Blocks, Annotation calls, and Shared Partial calls directly in the source. Those regions stay available while the draft is invalid, so the editor can still show the boxes where the reader is working.
