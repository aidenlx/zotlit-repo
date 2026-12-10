# A Profile Match lives in the Profile document

An earlier design put automatic selection in a vault-owned ordered list of rules in `data.json`, each selecting a Profile by ID. We moved it into the Profile document while no rule format had shipped (settings version 9), on three drivers: a reader of a Profile document should see which Items it is for, a shared Profile should be able to carry that declaration, and the declaration should be editable as text by a person, an agent, the Template Workbench, and git, like the rest of the Profile. Under [ADR 0031](0031-a-literature-note-profile-is-its-document.md) the Profile is its document, so the rule list was the one piece of a Profile that lived elsewhere. Spec [#971](https://github.com/aidenlx/zotlit/issues/971) covers this shape.

**The Profile Match is a manifest key.** Each Profile document may carry one `match` key whose value is a Match tree: a Filter Expression string, or an explicit `and` / `or` tree in the shape of an Obsidian Bases `filters` block whose leaves are Match conditions. An absent `match` means the Profile is never selected automatically; a present empty tree matches every Item. The Default Profile carries no `match`, as it carries no bindings, and is the fallback. There is no settings-side list, rule ID, rule order, or separate Library scope: a Library is an ordinary condition, written as `personal` or `group:<groupID>`, and Tags and Collections are referenced by name so a leaf reads the same in any vault. The leaf syntax is recorded in [ADR 0040](0040-match-conditions-test-tags-and-collections-as-list-fields.md) and [ADR 0062](0062-zotlit-owns-filter-expression-language.md).

**Exactly one match selects.** Automatic Profile Selection picks the one Profile whose Profile Match matches the source Item. Two or more matching Profiles are a Selection problem: the picker opens with the candidates and the user chooses. A user who wants precedence writes exclusions. Selection precedence is: the manual choice for the current operation, then a Profile supplied by a command or Companion link, then the Profile Match, then Default. Batches select per Item, and the preview fixes the current selection.

**An unevaluable match is a nonmatch with a diagnostic.** A leaf that names an unknown Collection or group, a leaf outside the contract, or a syntax error makes the Profile's match unevaluable: the Profile is skipped for every Item and its settings row shows the problem. A document that is excluded from the registry — a failed manifest, a colliding ID — is not a Profile and its match is inert; the existing excluded-documents banner is the signal. Configuration errors are visible where the configuration is, and never block new notes.

**The Match tab is the editor.** The settings Profile row shows the match state (Manual only, Automatic, All items, Needs attention) and an Edit profile button that opens the Template Workbench View ([ADR 0044](0044-workbench-ui-is-headless-and-hosts-own-the-look.md), [ADR 0045](0045-the-profile-editor-is-a-dedicated-view-beside-the-markdown-view.md)). Its Match tab edits or removes the `match` key through targeted YAML edits, leaving the rest of the document untouched. The Match tab stays visible and disabled for Default (which carries no Match), and enabled for named Profiles.

**The match travels with the Profile behind a toggle.** Share offers "Include match conditions", ticked by default; the import consent sheet shows the match in words behind an "Import match conditions" checkbox, also ticked. Omitting removes the key from the written file. Whether the names in a shared match mean anything in the recipient's Zotero is the user's concern; ZotLit does not repair references.

## Considered options

- **Keep the ordered list in settings**: one place to inspect, and vault-bound references stay out of the document. Rejected because it is the one Profile fact outside the document, and the boundary it protected dissolves once references are names and sharing is opt-in.
- **Conditions in the document, order in settings**: re-creates the two-home scatter ADR 0031 removed.
- **A `priority` number per manifest**: explicit, but reordering means opening several files, and equal numbers need a tie-break anyway.
- **Unevaluable match stops creation**: rejected because an imported Profile with foreign names would block every new note; a visible row diagnostic serves the same need.
- **Standalone settings modal for editing `match`**: originally planned and retired in favor of the Match tab in the Template Workbench View.

## Consequences

- `profile.selection-rules` leaves the settings schema without a migration; the rule list page, rule IDs, reordering, and per-rule diagnostics go with it.
- Profile deletion no longer warns about rule references; the match dies with the file.

## In-memory Match preview

Store one live top-level Item as a JSON seed validated with `queryItemSeedSchema`. The seed holds no Attachments, Annotations, or Child Notes. Report a filter that needs them as unavailable instead of returning a result from incomplete data.

Evaluate each Match as a Formula using filter truth, so null and an Error Value are false. Preserve an invalid Match's diagnostic and continue evaluating the others.

An empty All group or a true expression matches every Item, while an absent Match makes no claim. A query that cannot read the Item is a failed selection. A Match that cannot evaluate for a returned Item does not hold.

Keep the prepared Profile choice fixed for one creation. If its preview becomes unavailable, ask the user to choose instead of silently substituting a different Profile. A failed Item Match requires a choice. Missing installed CSL styles leave the picker available.

A Companion selection applies to new rows and leaves existing Profile stamps intact. Only an explicit all-new override changes that selection. A manual choice applies to its operation only. Leave the retired `note.last-used-profile` setting unread and unwritten. Execution uses the confirmed path and verifies that the Profile still exists. A deleted Profile or an unresolved choice produces a row failure.

The contextual New Profile dialog returns the Profile and any prepared note write to the current caller. The caller owns the write and uses the previewed path.

Put an unmatched problem between the input and results because the native suggester clears the modal content. Defer dismissal until after the native suggestion callback can deliver its selection. Give the focused Import button its own Enter binding above the modal's binding. Release the button's binding on redraw and close because a replaced button may receive no blur.

### Match controls and ordering

During a pointer reorder, resolve the element under the coordinates if Chromium omits the related target. Capture the drag image before dimming the row.
