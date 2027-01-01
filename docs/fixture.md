# The Fixture

This guide describes the generated test environment for ZotLit and the commands that maintain it.

## Definition

The Fixture is one disposable test environment. It contains a Zotero data directory, a Zotero profile, and an Obsidian vault.

The Fixture Spec is the committed source of truth for the semantic content of the Fixture. It is in `packages/scripts/lib/fixture/spec.ts`. This repository is public: give the spec and each test fixture only data of a published work, placeholders or invented values. Each build removes the old generated tree and reproduces the environment from this spec.

The Annotation View filter reads three annotated PDFs. `attachments/rougier-2014.pdf` is a linked file in the Fixture Vault, and its Annotations carry the Zotero tags `figure`, `methodology`, and `visualization`, which overlap across the Annotations. The "Research interfaces conference paper" carries one untagged Annotation in two forms: a PDF in Zotero storage, and the linked `attachments/research-interfaces.pdf` in the vault. The filter therefore has a tag vocabulary on the first PDF, and an empty tag vocabulary on the other two.

The [Fixture context glossary](../packages/scripts/GLOSSARY.md) defines the required terms for code and documentation.

## Build the Fixture

Run the build from the workspace root:

```sh
pnpm fixture
```

The generated tree is under `.scratch/acceptance-fixture`:

| Path                                                                    | Content                                                              |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `.scratch/acceptance-fixture/zotero-data`                               | Zotero data directory                                                |
| `.scratch/acceptance-fixture/zotero-data/zotero.sqlite`                 | Generated Zotero database                                            |
| `.scratch/acceptance-fixture/zotero-data/styles`                        | Bundled CSL styles, plus the Fixture Spec's user-installed styles    |
| `.scratch/acceptance-fixture/linked-files`                              | Host-native files for linked-file attachments                        |
| `.scratch/acceptance-fixture/zotero-profile`                            | Zotero profile whose preferences select the generated data directory |
| `.scratch/acceptance-fixture/zt-fixture-vault`                          | Fixture Vault                                                        |
| `.scratch/acceptance-fixture/zt-fixture-vault/.obsidian/plugins/zotlit` | Installed ZotLit development bundle and Fixture settings             |

`.scratch/acceptance-fixture` is a path only. The generated artifact is the Fixture.

Print the three main runtime paths at any time:

```sh
pnpm fixture paths
```

## Mobile Fixture

The Mobile Fixture uses the same generated library and Fixture Vault pages as the desktop Fixture. The Fixture Web API exports the built Zotero database, with its Items, group Libraries, Collections, Notes, Annotations, Attachment records, Citation Keys, and stable dates. It serves these records in place of zotero.org, with Fixture accounts and keys. Attachment files in Zotero storage stay on desktop.

### Start and connect

From the repository root, run:

```sh
pnpm fixture mobile
```

Before copying a phone vault from an existing Fixture, run `pnpm fixture` once to refresh its vault pages, then start the Mobile Fixture. The command builds the Fixture if its database is absent, copies the Fixture Vault to `.scratch/acceptance-fixture/zt-mobile-fixture-vault`, and installs the development builds of ZotLit and the ZotLit Resource Pack in that copy. It starts the Fixture Web API and prints a JSON line with `address`, `key`, and `account`. It also prints the short server address, the absolute phone vault path, and the transfer steps. The primary account is `fixture-reader` (user ID `7700001`), with a fixed Fixture key and access to all four Libraries. Both the account and key stay the same across server restarts.

Keep the command running. The default bind is `0.0.0.0`, with a free port and the first non-loopback IPv4 address in the device URL. Use `--port 8765` for a fixed port and `--advertise` to choose the address in the device URL. If the computer has no LAN address, give an explicit advertised address or select loopback.

| Target                                         | Command and connection                                                                                                                             |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Real iPhone or Android phone on the same Wi-Fi | `pnpm fixture mobile`                                                                                                                              |
| Specific Wi-Fi address                         | `pnpm fixture mobile --host 0.0.0.0 --port 8765 --advertise 192.168.1.20` (use the computer's Wi-Fi address)                                       |
| Desktop Obsidian with the Mobile engine        | `pnpm fixture mobile --host 127.0.0.1`                                                                                                             |
| Android emulator                               | `pnpm fixture mobile` for the LAN address, or `pnpm fixture mobile --advertise 10.0.2.2` for the host's loopback address                           |
| External HTTPS tunnel                          | `pnpm fixture mobile --port 8765 --tunnel https://fixture.example.org` (use the HTTPS origin of a tunnel that forwards to `http://127.0.0.1:8765`) |

With `--advertise 10.0.2.2`, the printed device address works only inside the Android emulator. On the desktop, use `http://127.0.0.1:<port>` for the control page and the `pnpm fixture change` and `pnpm fixture api` commands.

The tunnel is a separate service that you start. The command accepts an HTTPS origin and prints the local forwarding target. Use either `--advertise` or `--tunnel`. On a phone, open `/itemTypes` at the printed device address to check the connection: expect `[]`.

Copy the complete phone vault, including `.obsidian`, to a fresh destination and open it in Obsidian. Use a separate copy on desktop, a shared folder or device storage on iPhone, or `adb push` into an Obsidian vault on Android. Follow the printed transfer steps and the [Android](../.agents/skills/obsidian-debug-mobile/android.md) and [iOS](../.agents/skills/obsidian-debug-mobile/ios.md) device guides. Enable community plugins. Each start of `pnpm fixture mobile` replaces the generated phone vault, so keep a separate copy for changes that must persist.

The phone checks completed a first build over plain HTTP on the LAN on a Pixel 7a (Android 16, WebView 158), an Android 16 emulator, and an iPhone SE (iOS 18.6), all with Obsidian 1.15.1. This is the evidence for the default LAN bind ([phone results](https://github.com/aidenlx/zotlit-repo/issues/532)).

### Change the library and sync state

Open the printed desktop control page in a desktop browser. Use its origin as `<address>` for the commands below. Select a user or group Library and the object key. The control page adds, edits, trashes, restores, and deletes Items, adds, edits, and deletes child Notes and Annotations, and adds, edits, and deletes Collections. Each successful library operation increases that library's version once. Select **Sync now** on the phone to see the change. The controls change the served library; the original Fixture database stays intact.

The command uses the same controls:

```sh
pnpm fixture change <address> <library-type> <library-id> <operation> <key> [fields]
pnpm fixture api <address> <operation>
pnpm fixture change <address> user 7700001 add-item NEWBK222 '{"itemType":"book","title":"New research book"}'
```

Both commands and the control page use the same HTTP control routes under `/__fixture`; the Web API for the phone is read-only.

For attachment files, follow **Choose the attachment file source** in `online-library.md` on desktop and mobile. Check that the choice survives a restart and that group libraries use Zotero storage.

The [online-library Fixture Vault page](../packages/scripts/lib/fixture/vault-pages/online-library.md) has the exact change commands, fields, pause and key cases, and expected sync results. Use the page for a manual check or a recording with the Fixture's generated library.

### Reset and stop

From a second terminal in the same worktree, run:

```sh
pnpm fixture mobile reset
```

Reset reloads both accounts' original libraries and keys, restores the library versions, clears pauses and releases held answers. It keeps the server address and writes a new `.obsidian/plugins/zotlit/mobile-fixture-setup.json` with the reset flag in the generated phone vault. Close Obsidian in the target vault, copy that file to the same path in the target vault, and open the vault again. The development build removes this vault's online library data and account consent, selects the Fixture settings, and starts a first build. Other vaults keep their data.

To end the running server and free its port, run:

```sh
pnpm fixture mobile stop
```

Select **Sync now** on the phone to check the connection failure notice. The last good library remains readable. To start a new session, run `pnpm fixture mobile` again.

## Use the Fixture Vault

`pandoc-export.md` checks **Export note with citations**. Rebuild with `pnpm fixture`, open the page in the Fixture Vault, and follow **Check the export**. The Pandoc engine comes from the ZotLit Pandoc Pack (`zotlit-pandoc`, desktop only). `obsidian-vault.ts open` builds and installs it with the ZotLit Resource Pack and the ZotLit Reader Pack: its default `--install` is `zotlit-resources,zotlit-reader-pack,zotlit-pandoc`, and `--install=` leaves every pack out, so that ZotLit and ZotLit Reader start no feature. Export as HTML with the default citation style: the progress notice ends with the file and style, and the file preserves bold text and the callout body while removing the Obsidian callout marker. The page's separator lines stay separators: the text between them, including text that looks like a Property, stays in the body, and only the opening block is read as Properties. Run the command again and dismiss its dialog: no new output is written. The focused desktop check is `pnpm e2e --project=desktop src/walkthrough.e2e.ts -t 'exports a draft as HTML'`; it stages this committed page in the demo vault and reads the HTML after the completion notice.

`help-links.md` checks three documentation links in the default `configured` Fixture Vault, with no Zotero data needed: the Welcome banner's **Getting started** tile (opened with **ZotLit: Open welcome view**, because a configured vault hides the banner) opening `/learn`, Settings → ZotLit → **Documentation** → **Browse docs** opening `/docs`, and Settings → ZotLit → Citations → **Native Pandoc workflow** → **Pandoc citation workflow** → **Open guide** opening `/docs/how-to/pandoc-citation-workflow`. Follow the page's steps and expected outcomes.

`online-library.md` also contains the Mobile Fixture checks: **Sync the Fixture with the Mobile engine on desktop**, **Sync the Fixture on phones and the Android emulator** (including **The Library View and the quick switcher on a phone** and the manual phone checklist), **Change the served library while it runs**, **Pause the Fixture Web API and change keys**, and **Reset and stop the Mobile Fixture**. Start the [Mobile Fixture](#mobile-fixture), open a copy of the phone vault on the target device, and follow the steps and expected outcomes on the page. The cases check the automatic first build, group Libraries, Items, Citation Keys, Annotations, library changes, pauses, keys, account replacement, reset, stop, the development-only setup, and the Library View and the quick switcher on a phone.

`online-library.md` checks the **Library source** group of Settings → ZotLit → Zotero: the source as a setting of this device with **Reload Obsidian**, the API key as a secret of Obsidian's keychain (the link to create a key, the progress of the first build, the account that Zotero accepted, a rejected key with the last good data), **Sync now**, **ZotLit: Sync Zotero online library** and the sync each 5 minutes while Obsidian has the focus, an export of `zotlit:query` with `output` (the receipt, the same CSV bytes as Zotero on this computer, an existing file kept, a missing folder against an invalid field, and the Mobile engine on desktop), the progress of a long sync in **Online library** and in the Library View with no notice, its wait for a running task, and **Stop sync** in place of **Sync now** and in **More options** of the Library View, search and the **Search index** row during the first download and after a stop, a sync with no network, **Zotero language** (Automatic with the system language, and `01/02/2020` read again after a change), the ZotLit Resource Pack (search and the online library work after the install of the gate, a search component that did not start opens the **Search component** row, and a damaged pack is installed again from its notice), search on desktop (names, years, title words with highlights, CJK title parts, citation and Zotero keys, a slip, one or two letters, a title changed by a sync, a start with no index build), the replica file in Obsidian's user-data folder with its lock while Obsidian runs, **Remove online library data** that keeps the secret in the keychain, the **Online library data** group of **Advanced** (the data of this vault, the folders of vaults that `obsidian.json` no longer lists with their size and date, folders that are not a vault's replica, a vault that `obsidian.json` lists again before **Remove**, an unreadable `obsidian.json`, and the warning of the Mobile engine for each other folder, all in a disposable Obsidian profile that the page names), and a key of another account with **Replace data**. Use the default `configured` Scope Case with ZotLit Resource Pack installed and your own read-only key, or a local fake Zotero API through the device record that the page names.

`startup-restored-views.md` checks the start-up of ZotLit with its views restored: a Library View, a Query File, References and Notes that cite this restore while the Zotero database is still unread, show their loading state, then their content, with no "may be unavailable" message and no start-up warning in the console, and an `obsidian://zotlit/open` link that starts Obsidian opens its literature note. Use the `all` Scope Case, set up the layout the page describes, run **Reload app without saving**, and compare each view with its expected-outcome table.

`zotero-images-in-notes.md` checks what ZotLit writes for the Zotero images and the attachment files that a template prints: **Zotero images in notes** as **Copy into the vault** and as **Link to Zotero’s folder**, each reason of a refusal with its notice, the images that the vault already has, attachment links and paths, the images of a Child Note with **Approved folders**, a batch update, a drag, the previews of the Template Workbench and of the dialogs that create and import a profile, an image of ZotLit 2.2 that a refused write keeps and the next write replaces, a phone or the online library on desktop, and the setting of an earlier version. The note of the Default profile prints no image, so import the sample Profiles `profile-zotero-images.md` and `profile-zotero-file-links.md` first, as **Set up** of the page says. In **Preview a new image**, compare the Workbench and `zotlit:template-check` with an update before the vault has the images. Check a blocked folder, a new folder, a damaged PDF, and a cached image with ZotLit Reader off. Check which component warns about new images with Default, a property, and a Shared Partial. Its section `zotlit:template-check` checks the answer of this command when a text prints an image that the device cannot give: an update and a new note with the sample Profile and with Default, a property that prints the image, and a Shared Partial. To run it, set `syncState` as the section says, then run each command of its table with `obsidian-cli.ts` and compare `ok`, `operation.outcome` and the named check. Use the default `configured` Vault Case with the `all` Scope Case; the phone cases need the [Mobile Fixture](#mobile-fixture). Some cases write to the Fixture database: in a host check, use a [data fork](#write-to-a-data-fork). `pnpm e2e:mobile src/mobile/literature-note.mobile.e2e.ts -t "updates a note that desktop wrote"` covers the kept images and the refusal on Android.

`excerpt-display.md` checks live excerpt display, refresh, reopening, saved-edit replacement, cache clear and the refresh after it, unload, excerpts with ZotLit Reader off and on again, and the prompt for ZotLit Reader on a card that Zotero saved no picture for. Use the `all` Scope Case and follow its action and expected-result table; the saved-edit cases require a Paired Run.

`link-format.md` checks that the links that ZotLit writes to imported images and excerpt images follow Obsidian's **New link format**: a unique name alone, the full path beside a file with the same name, before and after the image is in the vault, the relative and vault-path forms, and the link and the path of a new Literature Note itself, also when its profile gives the folder in another letter case, and the link to a related item without a note, when another note holds its path, the profile has its own note name, or both items get the same name, and the same link in the preview of a shared partial and in `zotlit:template-check`. Use the `all` Scope Case in a fresh vault, set the attachment location that the page gives, and compare the links with its expected-links tables.

`citekey-smoke-test.md` checks both citation pickers in its **Citation search and insertion** section: cited-item priority, main and alternate insertion, a changed destination, unload, a slow index, and closing a pending picker. Use the `all` Scope Case and follow the action and expected-outcome table.

`template-workbench-panels.md` checks the Fields popover and the Preview of the Template Workbench View and the standalone Template Data Explorer: the view opening with the editor only, **Show preview** and its pane-menu settings, the **Fields** action opening one non-modal Fields popover at the right edge at 1200, 960, 760, 560 and 320 pixels, the popover closing from a second select, **Close fields**, Escape and a click outside it with the focus back on **Fields**, the editor and the Preview staying usable while it is open, **Show problem** closing it with the focus on the problem, one Item across the editor tabs, the popover and the Preview from the item row's **Choose item**, **Help** in the view header, the button in the panel header that collapses every section of the popover and the docked panel, the sticky section headers with their icon, count and chevron, a section collapsing and expanding with its count unchanged as a field opens, a search opening every section with a match, a search by template path (`zt.title`, `zt.authors`, `authors.family`) and the "No matching fields" sentence read aloud, field names starting at the section icon with one-line rows, the guide line behind nested rows, and one-line rows at the narrowest docked width, item properties named by their field labels ("Your comment", "Page"), the popover following the editor's root, **Insert field** closing the popover and leaving the cursor after the field, Shift-select and Shift+Enter keeping it open with the focus on the row's **Insert field**, the copy actions, a list field's item count and one-line preview, the chevron after every list of records (Tags opening to name and type) and none after a list of plain values, its property sub-rows with every item's value and no row for one item, the details' numbered values, the list property's path as the list then each item's property, and their **In one line** / **Each item** choice driving the snippet, its result, **Insert** and **Copy**, **Each item** alone for the Citation Template's citations, one Preview list item per item after an **Each item** insert, **Show annotation fields** on the **Annotations** row, the joined and loop snippets in the standalone explorer, no **Insert field** without a cursor in Basic or Source, with the footer and the details saying "Select a place in the template to insert a field." and Ctrl+Enter answering with it, one text in the details, **Copy**, **Insert** and Ctrl+Enter for an Eta Profile and a Properties value, a keyboard insertion in a narrow tab after a search, a field's details opening only on a select of its row, as a popover beside the Fields popover in a wide tab and as a bar of fixed height in a narrow one, with no row moving on hover, **Insert** and **Copy** in the details closing them with their notices, a field chosen with the arrow keys and Enter and inserted with Ctrl+Enter, the selected row's focus ring apart from hover, its name read as its label and value, the selected row never under a section header, Enter moving the focus into the details and Escape bringing it back, the details bar at most half of a short or 200% zoomed panel, the details closing on a select outside them and Escape closing the details, then the search, then the popover, and a field with no value, a resize never opening or closing the popover and the popover following the view's size, the popover closed after a reload, pinning the Fields Panel as a docked column at the left edge of a wide tab with the editor narrower and the focus in its search, inserting and typing beside the docked panel, its resize edge within 240 to 480 pixels and its **Resize fields** pane-menu group, **Fields** hiding and showing it without unpinning it, unpinning it into the popover, the pin disabled with "Widen the view to pin" in a narrow tab and the "Pinned · opens over the editor in narrow views" note, docking again as the tab widens with no popover as it narrows, the pin, hidden state and width after a reload, a field's details beside the docked panel on its right side, the details inside the Template Workbench leaf in the right leaf of a split, the pressed pin's look, Enter on the selected row opening them, Ctrl+Enter inserting with the panel staying docked and no hotkey taking the key, Escape closing the details, then clearing the search, then changing nothing, the export of the root the popover shows, the Preview's resize edge by pointer and keyboard, the Preview after a reload, the Preview under the editor in a narrow tab and back at the right in a wide one with its focus and scroll kept, the Preview's header row and file name staying in view while the preview scrolls beside and under the editor with the tab row over the source only, a tab moved to a window of its own, **Show fields** in the pane menu and the web View menu, the Preview's height handle and the editor's 320-pixel floor with five source lines and nothing cut off, sizing and resetting the Preview from the pane menu's **Resize preview** with each new size read aloud, and the size after a reload, the room the editor keeps however wide the menu, a key or a drag makes the Preview, the reset on a double-click of a handle, the Preview height after a reload, the right-to-left sides with the popover still at the right edge, an error in the text above the managed block showing in **Preview as new note** and not in **Preview as updated note**, which stays available after that failure, a note and a Profile with no managed block, **Preview updated section only** keeping its sentence beside a problem in the note name, **Preview as updated note** turning on and off as the note of the chosen item is created and deleted, `zotlit:template-check` passing when an update skips a faulty body section and reporting `previewed` when only the file name fails, a preview problem in the editor's Problems area, **Show problem** revealing the call in view in a narrow and a wide tab with the Preview kept in place and the reason read aloud, **Edit format** in the annotation box and the Annotation tab's description, the Citation Template and Shared Partial previews, **Open template workbench** showing the Preview with the popover closed, the standalone explorer keeping its own Item beside an editor, and a saved Fields pane restoring as that standalone explorer. Use the `all` Scope Case and follow each case's steps and expected outcome. For the file name case, move the failing expression from the body to `filename` in the Books Profile and run the page’s update command with `BBBB2222`. The focused desktop check is `pnpm e2e --project=desktop src/template-workbench.e2e.ts -t "<case>"`.

`pdf-literature-note.md` checks the literature note controls of a PDF view: the header action, the command and the **More options** entry on a PDF in Zotero's storage folder, the note opening beside the PDF, the same tab coming forward on each later gesture and after a restart, **Create literature note** once the note is gone, and no control on a PDF that no Zotero Attachment keeps. Use the `all` Scope Case and follow its action and expected-result table. The focused desktop check is `pnpm e2e --project=desktop src/library-view-reading.e2e.ts -t 'offers a PDF view'`.

`pdf-reader.md` checks the ZotLit PDF reader on the test PDFs that each build copies to `attachments/pdf-reader/` (`PDF_READER_PDFS` in `packages/scripts/lib/fixture/spec.ts`): the **Open all PDFs** setting on and off, the zoom, the fit, the spread and the theme in **Display** and in **More options** of the tab, the search (its keys, its groups by chapter, its options, "No matches", the sentences with all the words, the recent searches, the bar of a narrow pane, the 1000 cap, a word in the other Chinese script, a sentence over a page end and a sentence past the notes at a page end), the page number with its panel and the line of the progress, the text and PDF annotation context menus, links, the annotation popup, a form field and an auto-linked URL, links with each subpath key, the reading position, spread, back and forward, wheel and arrow-key input, the 14 standard fonts, JBIG2 and JPX images, the password prompt, the dark theme, and Obsidian's own PDF view beside the reader. Turn the setting on first, as the page says. The desktop check is `pnpm e2e --project=desktop src/reader.e2e.ts -t "<case>"` in ZotLit Reader alone, the password prompt included (`-t E-14`).

`pdf-reader-annotations.md` checks ZotLit's Annotations in the ZotLit PDF reader on `attachments/rougier-2014.pdf`: PDFs that ZotLit opens from the Library View, the **Open PDF** command and the Annotation View, which reach the ZotLit PDF reader with **Open all PDFs** off and on, while the file explorer opens Obsidian's own PDF view with the setting off, with the keyboard focus in the reader after a Library View open unless you moved it while the PDF loaded, and a tab that opens behind the Library View while **Always focus new tabs** is off; a highlight on `attachments/form-xobject.pdf`, whose text sits inside a Form XObject and whose Attachment, **Form XObject PDF** (`FRMXPDF2` in `packages/scripts/lib/fixture/spec.ts`), belongs to the preprint Item; links with an Annotation Anchor that land on the Annotation's own page in a new tab, a plain page link after them, the tools (the bar with a mouse, a finger and the keyboard, the edges it stands at, the row of a phone, and the reason that stands beside a dim tool while Zotero answers no other application), the highlight popup, no Annotations on a PDF that no Zotero Attachment keeps, the password prompt, the marks in a pop-out window, the tab after ZotLit is turned off and on, and, with **Open all PDFs** turned off, links with an Annotation or Attachment Anchor and a plain page link, which open the ZotLit PDF reader. Start with the setting off; the first section turns it on part-way, and the last section turns it off again. `pnpm e2e --project=desktop src/zotlit-pdf-reader.e2e.ts -t E-18` checks the ZotLit opens, the case "opens a PDF from the Library View card" in the same file checks the focus and the background tab, "keeps the focus" in `src/reader.e2e.ts` checks the focus that moves away while a PDF loads, and `pnpm e2e --project=paired src/paired-mark-handles.e2e.ts -t E-1` checks that the Form XObject highlight gets the Page Label and Sort Index of Zotero's own reader. The desktop check is `pnpm e2e --project=desktop src/zotlit-pdf-editor.e2e.ts -t "<case>"`; it also covers the links in the tab that already shows the file and in a background tab, a reload after the file changes on disk, links to a second Attachment of one file, which need edits outside the vault, and an annotation link from a tab of Obsidian's own PDF view while the setting is off. It also checks that the popup of a text selection opens in the window of the reader. What each popup offers stays manual.

`pdf-reader-embeds.md` and `pdf-reader-embeds.canvas` check the PDF reader's embeds while **Open all PDFs** is on: an embed one page tall with **Display**, **More options** and the page number, an embed at `#page=2`, an embed of `#height=300`, text selection in Live Preview, the **More options** menu and the link options that it opens, a hover preview at page 3 with the page number as its only part over the page, the embeds after the note moves to a new window, a canvas card whose text drag does not move the card, a static page image in an export to PDF, and Obsidian's own embed and view after the setting turns off. `pnpm e2e --project=desktop src/reader.e2e.ts -t R-3` covers the page in Reading view and Live Preview, the hover preview, the canvas cards and the move to a new window in ZotLit Reader alone, and `pnpm e2e --project=desktop src/reader.e2e.ts -t E-15` covers the Live Preview selection and a real text drag on the canvas card there too; the export to PDF stays manual.

`pdf-reader-theme.md` and `pdf-reader-theme.pdf` check the PDF reader's **Adapt to theme**: the page that follows the theme before the first choice, the page off and on in the light theme, the page after a change to the dark theme with no reload (a dark page, white text, a light blue rectangle, the picture in its own colours and a dark text field), the change back to the light theme, a theme change while the PDF is in a background tab and in a pop-out window, the option turned off in the dark theme, the option kept after a reopen, and a `--pdf-page-background` snippet. Like `pdf-reader-embeds.md`, it needs **Open all PDFs** on. `pnpm e2e --project=desktop src/reader.e2e.ts -t E-13` covers the theme before the first choice, the option off and on, the option kept off in the dark theme after a reload, the change to the dark theme and back, the background tab, the option kept for the next reader, and each change of the theme and of a CSS snippet in the main window and in a pop-out window, in ZotLit Reader alone.

`has-selectors.md` checks the styles that stopped using costly `:has()` selectors: a console snippet that times an insert with ZotLit's stylesheets on and off, plain and with a theme-like rule; the checkboxes and radio buttons of `attachments/pdf-reader/checkboxes.pdf` in the reader, which needs **Open all PDFs** on; the **Edit text** button of an Annotation card on hover, on keyboard focus and while the comment is edited, which needs the Paired Run's Zotero; an invalid Match expression in the Template Workbench, with an item chosen, and in the filter of `query-files/Filter case.zotquery`; the height of the Library View with its card open and closed in a narrow sidebar; and a citation popover that shows only a status line. `pnpm check:bundle` fails a built stylesheet with a costly `:has()` shape; the surfaces stay manual checks.

`pdf-reader-selection-links.md` checks `#selection=` links in the PDF reader when a reader has taken over PDFs: five links that Obsidian's own PDF view reads as the stated text, on `attachments/selection-links/sakimas-song.pdf` page 5, `attachments/rougier-2014.pdf` page 1 and `attachments/selection-links/mock-form.pdf` page 1 (which needs Obsidian's character maps), each with the text it highlights; a link past the end of `sakimas-song.pdf` page 5 that opens page 5 with no highlight; a page whose texts differ between the two views (no Fixture PDF has one, so the Electron renderer test covers it), where links open the page with no highlight and the reader copies page links only; and **Copy link to selection** and **Copy as quote** from the reader, whose links highlight the same text in Obsidian's own PDF view. The Fixture build copies `sakimas-song.pdf` and `mock-form.pdf` into `attachments/selection-links/` for this page. Turn on **Open all PDFs** first. The desktop check, `pnpm e2e --project=desktop src/reader.e2e.ts -t R-2`, opens each link of the first table in both views and copies a link to a selection on two PDFs from the reader into Obsidian's own view; **Copy as quote** stays a manual check.

ZotLit Reader alone runs these PDF reader pages in a vault of its own, with no ZotLit and no Zotero. Open it on a Fixture root of its own with `node packages/scripts/scripts/obsidian-vault.ts --fixture-root <root> open <vault> --plugins zotlit-reader`, after `pnpm exec turbo run build:dev --filter=@zotlit/reader`. **Open all PDFs** (Settings → ZotLit Reader → **Reader**) is on after install, so `pdf-reader-embeds.md`, `pdf-reader-theme.md` and `pdf-reader-selection-links.md` need no setup there: PDFs, embeds, hover previews and canvas cards open in ZotLit Reader. Turn the row off, and a PDF from the file explorer opens in Obsidian's own PDF view; turn it on, and it opens in ZotLit Reader again. Turn ZotLit Reader off in Settings → Community plugins with the row on, and PDFs, embeds and hover previews go back to Obsidian; turn it on again, and ZotLit Reader takes them again. `pnpm e2e --project=desktop src/reader.e2e.ts -t "<case>"` opens this vault itself and runs the case there, one of R-1 to R-5; `-t R-5` checks the row and the plugin turned off and on. `zotlit-reader-open-all-pdfs.md` lists these cases with their expected results; it reads `attachments/pdf-reader/chrome.pdf` and `pdf-reader-embeds.md`.

`zotlit-reader-interop.md` checks ZotLit and ZotLit Reader in the Fixture Vault, which installs ZotLit Reader first and then ZotLit: an Annotation from the Annotation View opens in ZotLit Reader on its page with its mark, and the Annotation View beside the tab, and the tab keeps ZotLit's layer after a window reload with no error. `pnpm e2e --project=desktop src/reader-interop.e2e.ts -t "<case>"` runs one case: these (I-1, I-2), the order and runtime cases (I-3 to I-6, and ZotLit turned off during its start-up), and ZotLit alone (Z-1 to Z-3).

`reader-absent.md` checks ZotLit without ZotLit Reader: the **ZotLit Reader** row on **Settings → ZotLit → Reader** for each state (connected, turned off, not installed, versions that do not work together), Attachments and Annotation links that open in Obsidian's own PDF view, the notice that shows once per vault for each state, the ZotLit Reader step of the Welcome View, an image card that needs ZotLit Reader, **Turn on** from each of these places, also when ZotLit Reader was uninstalled or cannot load, and where **Install** and **Update** lead with BRAT on, off and not installed. The `describe` "ZotLit alone" of `src/reader-interop.e2e.ts` turns ZotLit Reader off and runs Z-1 and Z-2, and Z-3 turns it on from the notice; I-5 turns it off under an open tab.

`resource-pack-pandoc-engine.md` checks the Pandoc Engine, which the ZotLit Pandoc Pack (`zotlit-pandoc`) gives. `obsidian-vault.ts open` builds and installs the packs; `--install=zotlit-resources,zotlit-reader-pack` leaves the Pandoc Pack out. The page lists the **Pandoc engine** row on **Settings → ZotLit → Citations** for each state (ready with the pack's version, pack not installed, pack too old, pack without the entry, pack too new, pack file damaged, and an entry with other bytes than the binary ZotLit accepts at the accepted and a newer version) with the one button that helps, the row's statement of Pandoc's licence with the link to its source, an HTML export of the page with the network off, the export notice with no pack and with a pack that gives no engine, and the formatted citations and references with no pack. `pnpm e2e --project=desktop src/walkthrough.e2e.ts -t 'exports a draft as HTML'` exports without the pack, then after its install; `pnpm e2e --project=desktop src/walkthrough.e2e.ts -t 'without the Pandoc pack'` formats a draft without the pack.

`resource-pack-search-tokenizer.md` checks the Search Tokenizer of the ZotLit Resource Pack (`zotlit-resources`) on desktop. The page lists the **Search component** row on **Settings → ZotLit → Zotero** for each state (ready, with the file that ZotLit writes once to Obsidian's application data folder; a changed file written again; an entry with other bytes; ready on Windows x64 and Windows arm64; a folder that ZotLit cannot write to; and a file that macOS refuses, with the system's own text). With **Zotero database file** as the library source, the page lists the build of the search index, the search for a part of the Chinese title of the Fixture Item `CHNSEG5A` (`长江流域的城市化研究`), and the sentence that search shows in place of results for each state where it cannot answer: a damaged pack, a load that the system refuses, a platform that ZotLit has no search component for, and a search index that is not complete, with the button of each sentence. It also lists the **Search index** row and each search showing the same progress line during a build, the guidance row of **Choose item** in the Template Workbench View, and the Library View that shows an item after a background update with no keystroke. It also gives the commands that write a pack with other bytes for one entry and a pack with no entry. `pnpm --filter @zotlit/plugin-services exec vitest run src/desktop/search-tokenizer/service.test.ts src/desktop/search-tokenizer/search-component.test.ts` runs the row states, and the page or setting that search opens when it cannot answer, below the UI. `pnpm e2e --project=desktop src/query-cli.e2e.ts -t Chinese` runs the search for a word inside the Chinese title with the pack.

`resource-pack-session.md` checks the ZotLit Resource Pack, the ZotLit Reader Pack and the ZotLit Pandoc Pack that Obsidian installs, updates or uninstalls while it runs. `obsidian-vault.ts open` builds and installs the packs; `--install=` leaves them out, and ZotLit and ZotLit Reader then start no feature. For the Resource Pack, the page lists the gate of ZotLit: no pack, a pack of another version, an install that fails, the one button that installs the pack and starts ZotLit again, and a damaged pack. For the Reader Pack, it lists the gate of ZotLit Reader, which does not change ZotLit. For the Pandoc Pack, it lists how the **Pandoc engine** row and the export follow the pack with no restart. `pnpm e2e --project=desktop src/query-cli.e2e.ts -t 'starts no feature'` runs the gate.

`resource-pack-update.md` checks the first start after the update from a version that downloaded the Pandoc engine and the Chinese segmenter. The page gives two console blocks: one makes the device and the vault look as such a version left them (the `zotlit` folder of the origin's private file system and the dismissed install offers), one reads what they hold. It lists that the first start removes the folder and the records and records the cleanup in the vault; that it does so only after the ZotLit Resource Pack is installed; that a later start leaves the device alone; and that the folder stays when it holds an entry ZotLit did not put there. `pnpm e2e --project=desktop src/query-cli.e2e.ts -t 'first start after the update'` runs the cleanup and the later start.

`tools-for-thought.md` checks Template Data Explorer permissions in its **Template Data Explorer permissions** section: Liquid-only actions, enabling and removing JavaScript permission with an open Explorer, separate searches in two leaves, and cleanup after both leaves close.

`literature-note-citation-test.md` checks how **Export note with citations** reads Literature Note wikilinks as citations: a plain wikilink, a repeated source that keeps one reference number, Citation Fragments for a locator, author-in-text, suppress-author, a prefix and suffix, and a locator label, a Citation Run with and without fragments, an ordinary wikilink and an embed that stay links, an alias that changes only what Obsidian shows, a `#cite:` fragment on an ordinary note that stops the export, and a paragraph with both kinds of wikilink. Open the page in the default `configured` Vault Case and export it as for `pandoc-export.md`; each section states its expected result.

`wikilink-display-test.md` checks how Live Preview and reading mode show Literature Note wikilinks as citations: links with no fragment, a note whose Item has no native Citation Key, each Citation Fragment, malformed fragments that show raw, links that stay untouched (an alias, heading and block subpaths, embeds, and links to no Literature Note), reveal on cursor and selection contact, links at boundary positions, in a `%%` comment or left out of the metadata cache, native link gestures, and the refresh after a change in Zotero or in the vault. Turn on Wikilink Citations and **Show formatted citations** with the Pandoc Engine installed, then follow the page: each case gives its expected Pandoc source in inline code, and the **Gating** section names the settings to turn off for the second and third pass.

`wikilink-parity-test.md` checks that a Literature Note wikilink with a Citation Fragment, and a whole Citation Run, render the same citation text as the equal literal Citation Cluster: a single citation, a link with no fragment, a locator with a label, a prefix and suffix, author-in-text, suppress-author, Citation Runs with fragments, mixed modes or no space around the separator, text or a line break that ends a run, works repeated across both syntaxes, the fallbacks while a render is pending and with no Pandoc Engine, and the editor gestures. Turn on Pandoc Citations, Wikilink Citations and **Show formatted citations** with the Pandoc Engine installed, and compare each pair in Live Preview and in reading mode.

`cited-work-node-test.md` checks the Cited Work Node states of the Citation Graph and the Citation Popover with no source: a key of one Item with no Literature Note, whose node creates the note on click; keys that the `partial` Scope Case drops, whose node becomes an unresolved key; and a key that two Items hold, which keeps its cited-work state and offers both Items on click. Use the default `configured` Vault Case with the `all` Scope Case, then select the `partial` Scope Case and compare.

`knowledge-management-survey.md` and `citation-networks-notes.md` are research notes of the graph showcase that the `configured` Vault Case describes. They hold no checks: they cite the personal knowledge management and the citation analysis Items, and the first links to `tools-for-thought.md`, so that the Citation Graph shows the clusters and their cross-links for screenshots and demonstrations. Open the graph view in the default `configured` Vault Case.

### Excerpt-rendering acceptance inputs

Each build copies three generated inputs to
`attachments/excerpt-acceptance/` in the Fixture Vault:

| File                    | Required outcome                                                                                                                                                                                                                                                                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `excerpt-rendering.pdf` | Render image and ink excerpts from the display intent. Its six pages cover rotations 0, 90, 180, and 270; a nonzero CropBox; UserUnit 2; small-point and large multi-path ink geometry; embedded Type3 CJK glyphs; explicit native Text and AcroForm Widget appearance streams; optional content; the maximum pixel budget; and the maximum dimension. |
| `corrupt.pdf`           | Return the explicit unavailable outcome.                                                                                                                                                                                                                                                                                                               |
| `encrypted.pdf`         | Request a password in a PDF reader and return the explicit unavailable excerpt outcome.                                                                                                                                                                                                                                                                |

The End-to-end Run and Paired Run use these files directly. The acceptance
helper clears the derived excerpt cache, records cold rendering time, reads the
same cases from the warm cache, clears the cache again, and proves that a new
render succeeds. It also checks the corrupt and encrypted outcomes. The files
stay outside the Zotero database, so they do not change Item, Attachment, or
Annotation count assertions. The nightly End-to-end Run checks these files in
Obsidian on Linux, macOS and Windows.

`mark-landing-test.md` is generated rather than committed, because it holds real `file://` links and the Fixture learns its own absolute paths only at build time. It walks Mark Landing: an Attachment File Link carrying an Annotation Anchor, the wikilink spelling of the same Anchor, the degradation cases, and the Durable Annotation Link.

`note-path-collisions.md` walks what ZotLit does when a path it creates is taken: an import that skips an existing note, a new Literature Note that takes a random suffix, a new Profile that takes a second name, and a Profile import that takes a second name, keeps a partial or refuses its own file. A Literature Note also takes the suffix when its profile gives the folder in another letter case. Each comes with a variant beside a file whose name differs only in case, with the same outcome on macOS, Windows and Linux. Each case lists its steps and its expected outcome.

When a file differs only in case from the proposed Profile file, use the debugger to record `draft.profile.document`. Create the Profile and compare the recorded name with the new file name in `templates`.

`switch-note-profile.md` checks what the dialog of **ZotLit: Switch literature note profile** offers for Imported Notes in the `configured` Fixture Vault: a checkbox with the count for a note that has one, no checkbox for a note that has none, and a message for a note whose Zotero item is missing. Another case switches the note that has none and checks that no Imported Note changes. The last section moves notes that are in a subfolder when the Profile gives its folders in another letter case than the vault: a Literature Note with a switch, and a Literature Note and an Imported Note with the deletion of their Profile. Open each note that the page names, run the command, and compare the dialog with the expected outcome beside the note.

`query-files/Reading annotations.zotquery` is a Query File with two Annotations views, grouped by Item: "All annotations" shows every Annotation of the Target Libraries, and "Figures" shows the Annotations tagged `figure`. Open it to check the Query File tab.

`literatures/rougierTenSimpleRules2014.md` is the Literature Note the default note template renders: the Zotero and Attachment links, then a managed region whose Annotations are a Query Block. Below the managed region, the note embeds the "This item" view of `query-files/Lab annotations.zotquery`, so one note holds both a Query Block and a Query File embed. Use it to check that an edit in the embed saves to the Query File, and that **Update Note** leaves the embed in place. The build takes the Annotations section from the shipped `content` template, so the note follows the template.

`query-files/Lab overview.md` embeds the whole of `query-files/Lab annotations.zotquery`, and `literatures/rougierTenSimpleRules2014.md` embeds its "This item" view. Open both notes side by side and make a change in one embed: the change saves to the Query File and shows in the other embed.

`query-files/Reading list.zotquery` is a Query File with one Table view of the Items, sorted by title. Open it to expand an Item into its Attachments and Annotations, and to create a Literature Note from the "Literature note" column.

`Long lists/` holds three Query Files over the papers of My Library, one per layout: `Papers.zotquery`, `Table.zotquery`, and `List.zotquery`. Each has views that are flat, grouped, and, for the Table, sized and narrow. `Long lists/Embeds.md` embeds all three in one note, and the Table once more in a folded callout. Build a Stress Build of My Library (see [Create a Stress Build](#create-a-stress-build)) to fill them with thousands of rows. Then use them to check scrolling, a scroll bar drag, and a long embed in a note.

`query-files/Filter case.zotquery` checks how Filter rows treat case. Each view name states its case and its expected result. Open each view, and then open the Filter to see the row that it shows: a text row reads "contains" for `icontains`, and "contains, match case" for a saved `contains`. The Tag views keep exact matches.

`query-files/Formula lab.zotquery` and `query-files/Annotation formulas.zotquery` are for manual checks of the Filter Expression editor: Expression Colors, Syntax Fault underlines, Expression Completion, and the Signature Hint. Formula lab holds 21 Formulas over the Items, each with a Display Name. They use text methods, regular expressions, dates and durations, number rounding with `min` and `max`, `filter`, `map`, and `reduce` with `value`, `index`, and `acc`, `if`, `firstAuthor` members, and Formulas that read other Formulas. Its six views show the Formulas in groups and test nested `and`, `or`, and `not` groups. These groups mix typed condition rows with expression rows, and some conditions read `formula.*`, `vault.*`, or `vault["…"]`. Annotation formulas shows nine Formulas over the Annotations in the List layout. Every view returns rows, and no Formula has a Fault on the Fixture data. Open the filter or a Formula's property page, then try these checks:

- Type `title.` in a condition to see the text methods, or `firstAuthor.` to see the record members.
- Type `tags.filter(` or `tags.reduce(` to see the Signature Hint, then `value.` inside the call to see completion for the lambda parameter.
- Type `formula.` or `vault.` in a condition, or `vault[` or `custom[` to see the quoted keys.
- Change `formula.decade` to `(date.year / 10).floor(` to see the Syntax Fault underline. Change `formula.decadeLabel` to read `formula.nope` to see an unknown-name Fault in the Formula and in the column header.
- Switch a typed row, such as "Year is on or after 1950", to an expression with its `<>` button to see its Expression Colors.

The configured Fixture keeps these source documents in `profile-examples/`, outside the template folder. You can select them with **Choose file…** without adding them to the installed Profiles:

| File                               | Purpose                                                                                                                                                                                                      |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `profile-import-partials.md`       | Profile import example that bundles two Shared Partials. `book-details` is the name the vault already holds under different text, so import asks keep or replace. `reading-log` is new, so import writes it. |
| `profile-zotero-images.md`         | Profile that prints the image of each image and ink annotation, for `zotero-images-in-notes.md`.                                                                                                             |
| `profile-zotero-file-links.md`     | Profile that prints the link and the path of each attachment file, for `zotero-images-in-notes.md`.                                                                                                          |
| `profile-zotero-image-property.md` | Profile that prints an image only in a property, for the `zotlit:template-check` cases of `zotero-images-in-notes.md`.                                                                                       |
| `partial-zotero-image.md`          | Shared Partial that prints the image of an annotation, for the same cases. Use it as a `draft`, not with **Choose file…**.                                                                                   |

Each build writes a minimal saved layout. The first open shows the file explorer and search on the left. The right sidebar shows the Annotations, References, and Notes that cite this tabs, then the Obsidian backlinks and outgoing links tabs. The ZotLit tabs are in this layout only when the build installs the plugin bundle. Obsidian writes its own layout to `workspace.json` while a session runs, so a rebuild is necessary to restore this preset.

Check the host vault before you create, open, or synchronize a Development Vault:

```sh
packages/scripts/scripts/obsidian-vault.ts check
```

When it fails, the error tells what to do.

## Run a Paired Run

A Paired Run opens Paired Zotero and a Development Vault on the same Fixture. Use it to prepare both applications for a manual smoke test on macOS or Windows.

Before you start, complete the host-vault check above.

1. Open a finite Paired Run:

   ```sh
   pnpm fixture open [scope-case] [--purge]
   ```

   The command builds the Obsidian and Zotero extensions in parallel. It then rebuilds the Fixture, synchronizes and opens the Development Vault, and starts Paired Zotero. This order puts the selected HTTP port in the profile before Zotero starts. For an existing Development Vault, it copies the generated `data.json` and reloads ZotLit. It stores the Fixture profile and data-directory Device Overrides in vault-scoped local storage, then verifies that ZotLit opened the Fixture database. It also verifies that the companion loaded in Zotero before it reports readiness. A successful command then exits and leaves both applications open.

2. For a live development session, start a supervised Paired Run:

   ```sh
   pnpm fixture dev [scope-case] [--purge]
   ```

   This command keeps the Obsidian and Zotero watchers running after readiness. Press `Ctrl-C` to stop both watchers and Paired Zotero. The Development Vault stays open in Obsidian. If a watcher or Paired Zotero stops unexpectedly, the command stops the remaining processes and exits with an error.

3. When the check is done, close Paired Zotero and remove the Development Vault:

   ```sh
   pnpm fixture stop
   packages/scripts/scripts/obsidian-vault.ts remove --purge
   ```

   `pnpm fixture open` exits and leaves Paired Zotero running, so close it yourself. The stop command closes the Zotero that holds this Fixture's database open, with or without a Paired Run report. It waits for that instance to release the database, clears the Paired Run report, and names the process it closed, or says that none held the Fixture.

Each Paired Run takes two free TCP ports. It writes the Live Updates port into the Development Vault as `server.port`, and into the Fixture profile as `extensions.zotlit.notify-url`. It writes the Zotero HTTP port into the Fixture profile as `extensions.zotero.httpServer.port`. Zotero uses that HTTP server for Better BibTeX and for the Zotero Local API, which `--local-api` opens. The ready report names both ports. A Paired Run therefore stays clear of the default Live Updates port `9091` and Zotero HTTP port `23119` used by other profiles.

### Trial the Citation Index scan cases

Use the `all` Scope Case. Enable Pandoc Citations, Wikilink Citations, Annotation
Citations, and Show Formatted Citations. Each page gives inputs, expected outcomes, and CLI commands. Inspect the named page's
group in vault-wide answers because other Fixture pages cite the same Items.

| Fixture Vault page               | Purpose                                                                                                                                                                                              |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `citation-only-test.md`          | Run Set citation presentation, confirm a language, cancel a change, and disable ZotLit with the dialog open. The page states the expected note text and dialog state for each case.                  |
| `citation-scan-forms.md`         | Compare Pandoc citation forms, Citation Fragments, and normalised wikilinks across References, Cited By, the popover, CitationText, CLI, and export.                                                 |
| `Scan target.md`                 | Provide an ordinary-space Literature Note target for the no-break-space and trailing-backslash links, as the only Literature Note of the My Library Item `PUBJRNL3` (`marshMarginaliaEvidence2019`). |
| `citation-scan-exclusions.md`    | Check code, math, frontmatter, HTML and Obsidian comments, plus a partially commented Citation Cluster and visible dollar-sign cases.                                                                |
| `citation-scan-annotations.md`   | Compare empty, labelled, whitespace-only, autolink, and embed uses of `PUPR5FG5`, then check source choices and immediate CLI reads after an edit.                                                   |
| `citation-scan-errors.md`        | Compare the reasons References and the CLI give for the declared unknown key, an ambiguous key, and an attachment-only empty link.                                                                   |
| `pandoc-export-scan-pipeline.md` | Run built-in export on a partially commented citation, a callout fence, and a fence on a list-marker line. Expect two Rougier citations.                                                             |
| `pandoc-export-unclosed-math.md` | Check that unclosed display math runs to the end of the note. Expect zero citations and successful built-in export without a failure on either key.                                                  |

Annotation Citation links remain unchanged in export
until Pandoc export has an output form for them; direct Annotation link
rendering is covered by the Annotation citation work. The pages add no Zotero
data.

### Trial the Pandoc export cases

Use these cases to compare the built-in and native export workflows in one Paired Run:

1. Start a clean Paired Run with `pnpm fixture open --purge`.
2. In Obsidian, open **Settings → ZotLit → Citations → Formatting**. Under **Native Pandoc workflow**, select **Save integration files**. Save `zotlit-cite.lua` and `zotlit.yaml` in one workflow folder.
3. In Paired Zotero, export the Items cited by `pandoc-export-success.md` as Better CSL JSON. Save the bibliography as `references.json`. Leave the Item cited by `pandoc-export-missing-bibliography.md` out of this file.
4. Open each note in Obsidian and run **ZotLit: Export note with citations**. Record the output file or the complete failure message.
5. Run native Pandoc for the same note. Use absolute paths and a separate output path for each case:

   ```sh
   pandoc "/absolute/path/to/input.md" --defaults "/absolute/path/to/workflow/zotlit.yaml" --bibliography "/absolute/path/to/references.json" --fail-if-warnings --output "/absolute/path/to/output.docx"
   ```

6. Compare the results with this checklist:

   | Fixture Vault note                      | Built-in result                                                                                                                                    | Native result                                                                                                                                                    |
   | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | `pandoc-export-success.md`              | The export succeeds. Check the repeated source, Citation Fragments, Citation Run, literal citation, bibliography entries, and ordinary vault link. | The export succeeds. Check the same content against the built-in output.                                                                                         |
   | `pandoc-export-error-intent.md`         | The export stops because the `#cite:` target is not a Literature Note.                                                                             | The export stops with `unresolved-citation-intent`.                                                                                                              |
   | `pandoc-export-missing-bibliography.md` | The export succeeds because ZotLit fetches the bibliography item. Check for the Xu citation and bibliography entry.                                | The export stops on the citeproc warning that `xuLiteratureNoteWhose2019` is missing. Add that Item to `references.json`, then check that the next run succeeds. |

Keep Obsidian and Paired Zotero open during this trial. Save the outputs and failure text with the trial result.

### Trial the Zotero Local API

Zotero refuses each request that it reads as browser traffic. A request is browser traffic when its `User-Agent` starts with `Mozilla/`, or when it carries an `Origin` header. Zotero closes the connection, so the caller sees a network failure and no status code. The `Zotero-Allowed-Request` header lifts this refusal. Zotero sends `Access-Control-Allow-Origin` for the bookmarklet origin only, so a renderer `fetch()` from Obsidian's `app://obsidian.md` origin fails the browser's CORS check even when the request reaches the endpoint. Obsidian's `requestUrl()` runs out of the renderer, so the CORS check does not apply to it. In production ZotLit calls the Zotero Local API over the Node HTTP transport in `packages/obsidian-desktop/src/http-client-node.ts`, which sends no `Origin` and no user agent and uses no proxy for a server on this computer, so `requestUrl()` appears in step 4 below as a console-level trial only.

Use this trial to measure both effects on one Fixture:

1. Start a Paired Run with the API open, and record the Zotero HTTP port from the ready report:

   ```sh
   pnpm fixture open --local-api --no-grant-local-api-writes
   ```

2. Read from a terminal. Replace `<port>` with the reported port:

   ```sh
   curl -i -H "Zotero-Allowed-Request: 1" "http://127.0.0.1:<port>/api/users/0/items?limit=1"
   ```

   Record the `Zotero-Server-ID` response header, and the `key` and `version` of the returned Item.

3. In the Development Vault, open the Obsidian developer console and send the same request from the renderer:

   ```js
   await fetch("http://127.0.0.1:<port>/api/users/0/items?limit=1");
   ```

   The renderer sends `Origin: app://obsidian.md`, so Zotero closes the connection and the call fails. Add the `Zotero-Allowed-Request` header and send it again: the request now reaches the endpoint, and the response carries no `Access-Control-Allow-Origin`, so the CORS check fails it.

4. Send the same request through Obsidian's own request path in that console:

   ```js
   await require("obsidian").requestUrl({
     url: "http://127.0.0.1:<port>/api/users/0/items?limit=1",
     headers: { "Zotero-Allowed-Request": "1" },
   });
   ```

   This call succeeds and returns the Items.

5. Request a Write Authorization. Zotero opens its dialog; select **Allow** or **Always Allow**:

   ```sh
   curl -i -X POST \
     -H "Zotero-Allowed-Request: 1" \
     -H "Zotero-Server-ID: <server-id>" \
     -H "Content-Type: application/json" \
     -d '{"appName":"ZotLit Fixture"}' \
     "http://127.0.0.1:<port>/api/local/authorize"
   ```

   The response holds a 32-character `key`. With **Allow**, the response says `"remember": false`, and Zotero spends the key on the first authenticated request, whether that request succeeds or fails. With **Always Allow**, the response says `"remember": true`, and the key stays valid until you clear it. ZotLit keeps only a key from **Always Allow**. A denial answers `403` with `{"denied": true}`. Zotero accepts five dialog requests each minute and answers further requests with `429`.

6. Write with that key. Replace `<item-key>` and `<version>` with the values from step 2:

   ```sh
   curl -i -X PATCH \
     -H "Zotero-Allowed-Request: 1" \
     -H "Zotero-Server-ID: <server-id>" \
     -H "Zotero-API-Key: <key>" \
     -H "Content-Type: application/json" \
     -H "If-Unmodified-Since-Version: <version>" \
     -d '{"title":"Local API write trial"}' \
     "http://127.0.0.1:<port>/api/users/0/items/<item-key>"
   ```

   A successful write answers `204 No Content` with `Last-Modified-Version`, and Zotero shows the new title immediately. A write without a key answers `401`, and a write without `Zotero-Server-ID` answers `428`.

Zotero keeps remembered keys in `zotero-profile/localAPIKeys.json`. Clear them from **Settings → Advanced → Clear Write Authorizations**, or restart the Paired Run with `--no-grant-local-api-writes` to prepare the authorization test state again.

## Vault Cases

A Vault Case is a named, saved Fixture Vault state. The Scope Case selects the saved Library Scope. The Vault Case selects everything else the vault holds: the settings file, the notes, the Profiles, and the template files. The `demo`, `graph`, and `docs` cases also hold only their own Items in the Zotero data.

| Vault Case   | Saved state                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `configured` | Current settings, the Books Profile, generated Literature Notes, and Imported Notes. This is the default. One Literature Note sits in the Books Profile folder and carries the Profile stamp `zotlit-profile: Books (V1StGXR8Z5jd)`; every other note is unstamped and belongs to the default Profile. It also seeds the graph's citation cases. The Fixture writes a Literature Note for My Library Items only, so `cited-work-node-test.md` cites three works without one — one key the `partial` Scope Case keeps, two it drops — and a fourth key that two Items hold, which stays ambiguous. `citation-only-test.md` carries its citation as its only link, and the `rougierTenSimpleRules2014` Literature Note cites a second Literature Note. The graph showcase adds a second citation web for screenshots and demonstrations: ten information-science Items — Bush, Nelson, Garfield, Small, Luhmann, Ahrens, Berners-Lee, Forte, Matuschak, and Engelbart — form three thematic clusters (personal knowledge management, citation analysis, and hypertext) linked by cross-citations and by three research-note vault pages (`knowledge-management-survey.md`, `citation-networks-notes.md`, `tools-for-thought.md`). Engelbart sits in the Shared Reading group and has no Literature Note, so it appears as a Cited Work Node. The vault cells showcase sets a vault property of every type a Bases table shows — text, a resolved, unresolved, and external link, checkbox, number, date, date and time, list, tags, and aliases, with empty and missing values — on seven of these Literature Notes, and records the types in `.obsidian/types.json`; `query-files/Vault cells.base` and `query-files/Vault cells.zotquery` show the same values in a Base and in a Query File's Table, to compare their cells side by side. The template folder also holds `zotlit-citation.md` and `zotlit-partial.book-details.md`. |
| `fresh`      | A vault with no notes, ZotLit installed, and no settings file. This is the new-user path.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `upgrader`   | A ZotLit v2.1 vault: version-9 settings, ejected Legacy Template Files with visible edits, and an edited Managed Frontmatter list.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `demo`       | A researcher's vault for screenshots and walkthroughs. `Papers/` holds the linked PDFs of two demo Items, Rougier et al. 2014 (`rougier2014`) and Ioannidis 2005 (`ioannidis2005`), and `Thesis/` holds a chapter draft that cites them. The vault has no test page, and notes render through the shipped templates. Its template folder holds one Profile document, `zotlit-profile.reading.md` ("Reading notes"), with no match: it adds a `year` property from one JSON-e `$eval`, and one rule that chooses which properties a note gets: a book gets `publisher`, any other item gets `journal`. The demo case also changes the Zotero data: it leaves out every test Item whose title a demo Item repeats (`RUGIER24` and `IANNP5A2`), with the notes, Attachments, and Annotations of those Items, so a title search finds each demo paper once. The demo Annotations are Zotero 10 reader output: a Paired Zotero drew each one with its own highlight, underline, note, and image tools, and the Spec keeps the rows it saved. One Ioannidis highlight, `XTPPV7Q3`, is an External Annotation, so its card in the annotation view shows the lock for screenshots of read-only Annotations. Its PDF does not hold that highlight, so when a Paired Zotero opens the Ioannidis PDF in its reader, Zotero imports the file again and erases the row; the next build restores it. The pages come from `packages/scripts/lib/fixture/demo-pages/`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `graph`      | A researcher's vault for graph view screenshots. Its Zotero data holds only 29 real works on hypertext, citation analysis, and memory and note taking: the ten Items of the `configured` graph showcase, without their test collection and vault properties, and 19 more, such as Licklider 1960, Price 1965, Kleinberg 1999, Clark and Chalmers 1998, and Roediger and Karpicke 2006. Seven research notes in `Projects/`, `Topics/`, and `Reading log/` cite these works and link to one another. `literatures/` holds a Literature Note for each of the 26 works in My Library, in the shape the shipped templates render, with a reading note above the Annotations section; many of these reading notes cite other works, so the graph has edges from one paper to another. Engelbart 1962, Kessler 1963, and Ebbinghaus 1885 sit in the Shared Reading group and have no Literature Note, so each one appears as a Cited Work Node. The vault has no test page and no template folder. `.obsidian/graph.json` saves the global graph as a Citation Graph with author and title labels on, Literature Notes in the ZotLit accent color, and research notes in blue. Sync is disabled. The pages come from `packages/scripts/lib/fixture/graph-pages/`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `docs`       | The shared vault of the docs lessons: a researcher who has just installed ZotLit. It writes no settings file and no Profile document, so ZotLit runs on its defaults and the Default Profile alone, and creating a note asks no Profile question. It holds no Literature Note and no `literatures/` folder, so the Library View shows the welcome banner's setup steps until the first note. The vault carries the demo case's `Papers/` and `Thesis/` pages, and its library is the demo papers plus three papers on reproducible research: Sandve et al. 2013 (`sandve2013`), a PDF in Zotero storage with five annotations in five colours (highlights, one underline, comments, tags); Wilson et al. 2014 (`wilson2014`), a PDF in storage with no annotation; and Munafò et al. 2017 (`munafo2017`), with no PDF. With the demo papers that gives three annotated PDFs, Rougier's image and ink annotations, and the collections "Reproducibility" and "Data visualization". The library holds four notes the reader wrote in Zotero, with no copy in the vault: the child note "Reading summary" on Ioannidis 2005; "Ten rules: what to change in my lab" on Sandve et al., with headings, a list, and Sandve's yellow highlight dragged in from the PDF with its citation; "Practices for our group" on Wilson et al., which cites Sandve; and the standalone note "Chapter 3 plan: reproducible analysis", filed in "Reproducibility", which cites Ioannidis and Munafò. Sandve's annotations are not reader output: each rectangle is the PDF's own line box for the quoted text, so the marks sit on the words. It has no group Library. Sync is disabled and Zotero's UI is English, as in `demo`. Live Updates stay off, as in `fresh`: a lesson that teaches them turns them on in its walk.                                                                                                                            |

The Configured vault's template folder carries the two Template Documents the Template Workbench opens beside a Profile:

| File                             | Content                                                                                                                                                                                                                                       |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `zotlit-citation.md`             | The shipped Citation Template with one visible edit: the alternate branch inserts `cf. ` before the citation, so Shift+Enter and Enter read apart.                                                                                            |
| `zotlit-partial.book-details.md` | The Fixture's Shared Partial. The Books Profile note body calls it with `{% render "book-details" with zt as zt %}`. Delete the file, then create a Literature Note for a book: the create refuses and names the partial, and writes nothing. |

Build the complete Fixture directly in a Vault Case:

```sh
pnpm fixture build --vault-case fresh
```

Name a Vault Case on a Paired Run:

```sh
pnpm fixture open --vault-case upgrader
```

A Paired Run loads ZotLit once in the `docs` vault to point it at the Fixture, and that load saves a settings file. A walk that teaches the first launch disables ZotLit, deletes `.obsidian/plugins/zotlit/data.json`, and enables ZotLit again, as `connect-zotero-to-obsidian.walk.e2e.ts` does; the Device Overrides stay set. Open the case with:

```sh
pnpm fixture open --vault-case docs --local-api
```

Each Vault Case other than the default opens its own Development Vault, `tests/fixture-vault-<worktree-folder-name>-<case>`, so the cases never overwrite one another. Every open seeds the case vault with the bundle from `apps/obsidian/dist-dev`, so a new dev build always reaches the vault. The `select` command changes only the Scope Case; rebuild to change the Vault Case.

## Run the Paired Zotero

Paired Zotero is a real Zotero instance that opens the Fixture profile and data directory: Zotero 11, or Zotero 10 or 9 with `ZOTLIT_PAIRED_ZOTERO=10` or `=9` before the command. The Fixture data comes from Zotero 11, and Zotero 10 opens it as it is. For Zotero 9, the launch first adds the two tables and the column that only Zotero 9 reads (`packages/scripts/lib/fixture/zotero-9.ts`). Build the Fixture first, then launch it:

```sh
pnpm fixture
pnpm fixture zotero
```

A Paired Zotero session can change the generated database. Close Paired Zotero with `pnpm fixture stop` and run `pnpm fixture` to reset the complete Fixture to the Fixture Spec.

For a Zotero with an empty library and no Fixture, run `pnpm zotero-profile open <name>`. Before you start an upgraded Zotero on a profile of your own, `pnpm zotero-profile prepare <profile-dir>` keeps its start page and upgrade banner away.

## Raise the Zotero release of the Fixture

The Fixture starts from the package `@zotlit/pristine-zotero`: the database and the citation styles that the first run of one Zotero release makes. Its `package.json` records the release, the schema versions and the time of that run. `pnpm install` downloads it, and later builds and tests need no network.

To raise the release, make two pull requests, because a package is published only from `next`.

1. In the first pull request, set the release in `packages/scripts/upstream/pristine-zotero/zotero.json`, and add its two checksums to `packages/e2e/container/Dockerfile`. After the merge, the workflow **Publish the pristine Zotero data** starts that Zotero in the Run Container image and uploads the package to `https://packages.zotlit.com/pristine-zotero/<commit SHA>.tgz`.

   The image build also starts that Zotero with the pinned Better BibTeX. Before the merge, build the package on this computer as shown below. If the build stops with "Better BibTeX was not ready", set `PINNED_BETTER_BIBTEX_VERSION` and `BETTER_BIBTEX_SHA256` in `packages/scripts/lib/fixture/paired-zotero.ts` to a Better BibTeX release that supports that Zotero, in the same pull request. If there is no such release yet, stay on the current Zotero until there is one.

2. In the second pull request, set that address in the catalog of `pnpm-workspace.yaml`, run `pnpm install`, and change these declarations:

   | Declaration                 | File                                            |
   | --------------------------- | ----------------------------------------------- |
   | `DEFAULT_ZOTERO_VERSION`    | `packages/scripts/lib/fixture/paired-zotero.ts` |
   | `PRISTINE_SCHEMA_VERSIONS`  | `packages/scripts/lib/fixture/pristine.ts`      |
   | `SUPPORTED_SCHEMA_VERSIONS` | `packages/db/src/queries/schema-version.ts`     |

   `pristine.test.ts` fails when the package comes from another release than `DEFAULT_ZOTERO_VERSION`.

If the upload fails, or to harvest the same release again, start the workflow by hand: `gh workflow run publish-pristine-zotero.yml --ref next`. To build the package on this computer, with Docker, run `node packages/e2e/src/harvest-pristine-zotero.ts --output <folder>`.

Two harvests of one release differ in two random identifiers that Zotero makes and in the recorded time, so the lockfile holds the checksum of the one harvest that the tests use.

## Create a Stress Build

A Stress Build adds a deterministic synthetic corpus to the Fixture for performance work. The default command uses the count declared by the Fixture Spec:

```sh
pnpm fixture stress
```

Pass a non-negative safe integer to set the synthetic Item count:

```sh
pnpm fixture stress 100000
```

For Item Query performance work, fill My Library to an exact Item count. The measured tiers are 10,000, 50,000, and 100,000 Items:

```sh
pnpm fixture stress --library-items 10000
```

The count includes the Fixture Spec Items of My Library, so it must be at least that number. Synthetic Items fill the rest. `--library-items` and an Item count are alternatives: give one of them.

Each query target in the synthetic Items has a rare value (0.1% of the Items), a common value (10%), and a dominant value (60% or more). A query on a rare or common value is selective; a query on a dominant value reads most of the Library:

| Target             | Rare                       | Common                  | Dominant                  |
| ------------------ | -------------------------- | ----------------------- | ------------------------- |
| Tag                | `stress-rare`              | `stress-common`         | `stress-dominant`         |
| Collection         | `Stress Build/Common/Rare` | `Stress Build/Common`   | `Stress Build/Dominant`   |
| Item type          | `thesis`                   | `book`                  | `journalArticle`          |
| `publicationTitle` | `Stress Rare Journal`      | `Stress Common Journal` | `Stress Dominant Journal` |

The first synthetic paper of each filled Library has one PDF Attachment. Its Annotations share the `stress-many-marks` Tag. The mark count is three per 100 Items: 300, 1,500, and 3,000 at the measured tiers. This heavy book supplies the concentrated Relation List case. Its parent paper carries `stress-dominant`, which also supplies the dominant Parent Record case.

Stress Build content uses fixed seeds. Synthetic Zotero Keys use a multiplicative permutation, so key order differs from Item ID order as it does in a real Library. Keys stay unique across the generated input ranges, and the same seed gives the same keys. Rebuild an existing Stress Build to use this key order; earlier builds used ascending keys and could understate the cost of a scan in key order. An ordinary `pnpm fixture` build returns to the committed Fixture Spec size.

## Inspect, discard, or change the Fixture

Use the CLI help as the current reference for data-derived Library, Collection, Item, Note, and collision details. Run the script directly to print help without starting Turbo or rebuilding workspace packages:

```sh
node packages/scripts/scripts/fixture.ts --help
```

## Write to a data fork

A guest of `/obsidian-debug` builds its own Fixture at each start, and Docker removes it at the end: write to the guest's `databasePath` (from [Read the active Zotero paths](../.agents/skills/obsidian-debug/gotchas.md#read-the-active-zotero-paths)) and skip the fork.

For a check that needs database writes in a host check, use a named copy of the built Zotero data. Linked files outside the data directory keep their original paths; use the fork for database and copied-asset writes.

1. Build the Fixture if needed with `pnpm fixture`, then create the fork:

   ```sh
   node packages/scripts/scripts/fixture.ts fork scan-check
   ```

   The command prints the absolute `.scratch/acceptance-fixture/forks/scan-check` path.

2. Hold a Desktop Slot for the app check as the host check of `/obsidian-debug` describes. `zoteroPref` is an Effect service, so read it through the plugin's bridge. Read and save the current Device Override:

   ```sh
   packages/scripts/scripts/obsidian-cli.ts --code '{const s=app.plugins.plugins.zotlit.services;s.bridge.runSync(s.zoteroPref.current).dataDirOverride}' vault=<id>
   ```

3. Point the plugin at the printed fork path:

   ```sh
   packages/scripts/scripts/obsidian-cli.ts --code '{const s=app.plugins.plugins.zotlit.services;s.bridge.runSync(s.zoteroPref.setDataDir("<absolute fork path>"));"set"}' vault=<id>
   ```

4. Write to `<absolute fork path>/zotero.sqlite` and run the app check. Keep the database handle closed between writes and plugin reads.
5. Restore the saved override with `s.bridge.runSync(s.zoteroPref.setDataDir(<previous value>))`, using `null` if that was the saved value. Restore it in the cleanup path even when the check fails.
6. Close any database handle on the fork and remove it:

   ```sh
   node packages/scripts/scripts/fixture.ts fork --remove scan-check
   ```

Rebuilding or discarding the Fixture also removes its forks. Restore the previous override before either operation.
