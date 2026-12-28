# Zotero's permission window

ZotLit cannot change annotations in Zotero until Zotero gives it permission to edit. An edit before that stays on this computer, and its card asks for the permission. The button "Allow editing" opens Zotero's own Local API Authorization window, and the permission sends all the edits that wait. Zotero offers Allow, Always Allow and Deny. ZotLit keeps only Always Allow, after the user confirms in Obsidian. Allow is a one-time grant that ZotLit discards, and Deny leaves the edits on this computer.

## Sub-features

- `permission-window` opens Zotero's Local API Authorization window from the edit request in Obsidian.
- `allow-editing` saves the edits that wait in Zotero after Always Allow and the confirmation in Obsidian.
- `refuse-editing` keeps the edits on this computer after Deny.

## How to get to it (user POV)

- Run "ZotLit: Open Zotero annotations" on a PDF, then add a tag to an annotation.
- Choose "Allow editing" on the card, in the popup of the mark, or in the notice that shows when neither of them is on screen.

## Driving it with mise run walk

Preconditions:

- Start a paired walk with no saved permission: `mise run walk start --paired --ask-permission`. The secret record of ZotLit has no key, and Zotero holds no authorization.
- Open a PDF and its annotation view: `mise run walk open attachments/rougier-2014.pdf`, then `mise run walk command zotlit:open-annot-view`.
- The annotation `Q8ZR4TDH` has no tags yet.

- **Edit in Obsidian.** Run `mise run walk click '{"role":"button","name":"Add tags","within":"[data-zotero-annotation-key=Q8ZR4TDH]"}'`, `mise run walk type teaching`, `mise run walk press Enter` and `mise run walk press Escape`. The card shows the tag "teaching" and says "Not saved in Zotero" and "ZotLit has no permission to edit this Zotero library." Run `mise run walk click '{"role":"button","name":"Allow editing"}'`.
- **The window in Zotero.** Run `mise run walk zotero look dialog`. Zotero's window "Local API Authorization" lists the buttons "Deny", "Always Allow" and "Allow". Its text says: “ZotLit for Obsidian”, an application running on your computer, wants to modify your Zotero library. Save it with `mise run walk zotero shot permission-window`.
- **Allow with `walk zotero click`.** Run `mise run walk zotero click '{"role":"button","name":"Allow"}'`. Zotero closes the window; the card keeps the edit, and ZotLit shows the notice "To edit annotations, choose Always Allow in Zotero." with the action "Allow editing".
- **Grant editable permission.** Run `mise run walk click '{"role":"button","name":"Allow editing"}'` again and `mise run walk zotero click '{"role":"button","name":"Always Allow"}'`. Obsidian shows the dialog "Turn on editing in ZotLit?" with "Turn on editing" and "Keep read-only". Run `mise run walk click '{"role":"button","name":"Turn on editing"}'`. Obsidian shows the notice "You can now edit annotations." The card no longer says "Not saved in Zotero", and `mise run walk eval 'JSON.stringify(app.plugins.plugins.zotlit.services.bridge.runSync(app.plugins.plugins.zotlit.services.annotationRepository.capabilityFor("RGRPDF24")))'` prints `{"kind":"writable"}`.
- **The edit saved in Zotero.** Read Zotero over RDP: `Zotero.Items.getByLibraryAndKey(Zotero.Libraries.userLibraryID,"Q8ZR4TDH").getTags()` prints `[{"tag":"teaching"}]`, with no second edit.
- **After Deny.** Start a new walk with `--paired --ask-permission`, edit and press "Allow editing" the same way, and run `mise run walk zotero click '{"role":"button","name":"Deny"}'`. Zotero closes the window. No notice follows. The card keeps the tag and still asks, the same `eval` prints `{"kind":"writable","missing":"no-write-access"}`, and the annotation's tags in Zotero stay `[]`.

## Gotchas

- The refusal button is labelled "Deny", not "Don't Allow".
- Plain "Allow" grants one request only. ZotLit cannot edit with it and asks for "Always Allow".
- After "Always Allow", Obsidian asks for confirmation before it turns editing on.
- After Deny, the card keeps the edit and asks again; nothing goes to Zotero.
- Zotero takes 5 permission requests in one minute. A press after that shows the notice "Too many permission requests" with the time to wait.
