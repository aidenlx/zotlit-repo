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
- The settings reference page documents the per-Profile match row instead of an automatic selection list, and `apps/obsidian/GLOSSARY.md` uses Profile Match, Match tree, and Match condition.

## In-memory Match preview

Use Item Query's planner, evaluator, and first-fault diagnostic for a Filter Expression on an in-memory Item. The preview uses the Items vocabulary without Query Context or Formulas. A caller can supply a Query Clock. Otherwise it uses the instant and time zone of that call.

Store one live top-level Item as a JSON seed validated with `queryItemSeedSchema`. Keep its Library identity, present field values, complete source custom-field vocabulary, and Collection paths. The vocabulary distinguishes an absent value from a field the source does not define. The seed holds no Attachments, Annotations, or Child Notes. Report a filter that needs them as unavailable instead of returning a result from incomplete data.

Evaluate Profile Matches for multiple Items in one typed query over their Libraries. A literal list of Indexed Keys selects the requested Items. Evaluate each Match as a Formula using filter truth, so null and an Error Value are false. Preserve an invalid Match's diagnostic and continue evaluating the others.

Plan the stored Filter Tree using the Items vocabulary. An empty All group or a true expression matches every Item, while an absent Match makes no claim. A query that cannot read the Item is a failed selection. A Match that cannot evaluate for a returned Item does not hold.

Keep the prepared Profile choice fixed for one creation. If its preview becomes unavailable, ask the user to choose instead of silently substituting a different Profile. A failed Item Match requires a choice. A unique Match does not. Citation and Companion entry points can create directly from an explicit choice. Run a New Profile dialog on the same fiber as the picker so an interrupt closes it. Create from the path the dialog showed. Missing installed CSL styles leave the picker available.

In a batch, retain each new row's selection origin so a fallback only changes the rows that need it. Include all overlap candidates when offering a shared fallback. A Companion selection applies to new rows and leaves existing Profile stamps intact. Only an explicit all-new override changes that selection. A manual choice applies to its operation only. Leave the retired `note.last-used-profile` setting unread and unwritten. Re-render row details after a choice so the user sees the current Profile, reason, and path. Execution uses the confirmed path and verifies that the Profile still exists. A deleted Profile or an unresolved choice produces a row failure. [Batch update runner](../../packages/notes/src/desktop/note-feature/update-batch.ts)

The contextual New Profile dialog returns the Profile and any prepared note write to the current caller. The caller owns the write and uses the previewed path. Settings can open the same dialog without a source Item or note preview.

Let the picker return a New or Import request for the caller to open in its own fiber. Use the same effective Profile details in picker and embedded target rows. Put an unmatched problem between the input and results because the native suggester clears the modal content. Defer dismissal until after the native suggestion callback can deliver its selection. Give the focused Import button its own Enter binding above the modal's binding. Leave Escape and the arrows with the modal. Release the button's binding on redraw and close because a replaced button may receive no blur. [Profile picker](../../packages/notes/src/desktop/profile/profile-picker.ts)

Cancel concurrent Match editor reads when their view unmounts, before the
view registry's idle expiry.

[Match data tests](../../packages/template-workbench/src/obsidian/view/match-data.test.ts)

### Match controls and ordering

The Profile Match writes through its document controller and master history. The same condition controls serve Query View Filters. The caller owns saved rows and accepted field kinds, and confirms whether a proposed edit was stored. A saved filter that differs from the edited rows replaces their local state. After adding a condition, focus its kind control.

Let a host override part classes for its own layout. Keep short fixed choices in a native select and use the searchable plugin select for long or extensible lists. Search keywords stay separate from the display label. Offer values from the Libraries in the current dataset. Show a field path beside its label as in the Bases picker. Preserve the predicate label where possible and let its value move to another line when the row narrows.

During a pointer reorder, resolve the element under the coordinates if Chromium omits the related target. Capture the drag image before dimming the row. Position the drop indicator beside the row without moving the list, which also serves the Properties ordering control.

Test Match independently of the Preview mode. Supply vocabulary from all
Libraries in the pinned snapshot. Each caller uses its mount's runner so
closing it cancels the associated read. Evaluate a Sample Item from its
seed in memory and a real Item through the same ZotLit Query path used by
Profile selection. Attach diagnostics to the condition when a span exists.

For desktop Match coverage, use a real Item and its ZotLit Query
result. A blank Match has one placeholder row. A named-condition
diagnostic marks its own row after editor layout. A Syntax Fault
needs no Item query. Mod+Z in an expression updates the Match,
while Mod+Z in a select search updates only the search input.
