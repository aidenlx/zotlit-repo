# Zotero's permission window

ZotLit cannot change annotations in Zotero until Zotero gives it permission to edit. The first edit asks in Zotero's own Local API Authorization window. Zotero offers Allow, Always Allow and Deny. ZotLit keeps only Always Allow, after the user confirms in Obsidian. Allow is a one-time grant that ZotLit discards, and Deny leaves the annotation read-only.

## Sub-features

- `permission-window` opens Zotero's Local API Authorization window from the edit request in Obsidian.
- `allow-editing` saves an edit in Zotero after Always Allow and the confirmation in Obsidian.
- `refuse-editing` leaves editing off after Deny.

## How to get to it (user POV)

- Run "ZotLit: Open Zotero annotations" on a PDF, then try to add a tag to an annotation.
- Choose "Allow editing" in the ZotLit notice.

## Driving it with mise run walk

Preconditions:

- Start a paired walk with no saved permission: `mise run walk start --paired --ask-permission`. The secret record of ZotLit has no key, and Zotero holds no authorization.
- Open a PDF and its annotation view: `mise run walk open attachments/rougier-2014.pdf`, then `mise run walk command zotlit:open-annot-view`.
- The annotation `Q8ZR4TDH` has no tags yet.

- **Ask for editing in Obsidian.** Run `mise run walk click '{"role":"button","name":"Add tags","within":"[data-zotero-annotation-key=Q8ZR4TDH]"}'`. A notice says "Select Allow editing in the annotation view or ZotLit settings." with the action "Allow editing". Run `mise run walk click '{"role":"button","name":"Allow editing"}'`.
- **The window in Zotero.** Run `mise run walk zotero look dialog`. Zotero's window "Local API Authorization" lists the buttons "Deny", "Always Allow" and "Allow". Its text says: “ZotLit for Obsidian”, an application running on your computer, wants to modify your Zotero library. Save it with `mise run walk zotero shot permission-window`.
- **Allow with `walk zotero click`.** Run `mise run walk zotero click '{"role":"button","name":"Allow"}'`. Zotero closes the window; ZotLit stays read-only and shows the notice "To edit annotations, choose Always Allow in Zotero." with the action "Allow editing".
- **Grant editable permission.** Run `mise run walk click '{"role":"button","name":"Allow editing"}'` again and `mise run walk zotero click '{"role":"button","name":"Always Allow"}'`. Obsidian shows the dialog "Turn on editing in ZotLit?" with "Turn on editing" and "Keep read-only". Run `mise run walk click '{"role":"button","name":"Turn on editing"}'`. Obsidian shows the notice "You can now edit annotations." The annotation view header no longer shows "Reading only", and `mise run walk eval 'JSON.stringify(app.plugins.plugins.zotlit.services.bridge.runSync(app.plugins.plugins.zotlit.services.annotationRepository.capabilityFor("RGRPDF24")))'` prints `{"kind":"writable"}`.
- **The edit saved in Zotero.** Run `mise run walk click '{"role":"button","name":"Add tags","within":"[data-zotero-annotation-key=Q8ZR4TDH]"}'`, `mise run walk type teaching`, `mise run walk press Enter` and `mise run walk press Escape`. Read Zotero over RDP: `Zotero.Items.getByLibraryAndKey(Zotero.Libraries.userLibraryID,"Q8ZR4TDH").getTags()` prints `[{"tag":"teaching"}]`.
- **After Deny.** Start a new walk with `--paired --ask-permission`, ask for editing the same way, and run `mise run walk zotero click '{"role":"button","name":"Deny"}'`. Zotero closes the window. No notice follows. The annotation view header still shows "Reading only", the same `eval` prints `{"kind":"authorization-required"}`, and the annotation's tags stay `[]`.

## Gotchas

- The refusal button is labelled "Deny", not "Don't Allow".
- Plain "Allow" grants one request only. ZotLit cannot edit with it and asks for "Always Allow".
- After "Always Allow", Obsidian asks for confirmation before it turns editing on.
- After Deny, the card returns to its read-only state; the failed edit writes nothing to Zotero.
