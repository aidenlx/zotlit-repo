---
title: Online library
---
# Online library

Each case uses the **Library source** group at the top of **Settings → ZotLit → Zotero**. The online library reads your library from zotero.org into a copy on this device.

Run state: the default `configured` Fixture Vault, built with `pnpm fixture`, with Obsidian open on it and ZotLit Resource Pack installed (`obsidian-vault.ts open` builds and installs it). You need a Zotero API key with read access. In a development build (`pnpm --filter @zotlit/obsidian build:dev`; a release build always uses zotero.org), to use a local fake Zotero API in place of zotero.org, run `app.saveLocalStorage("zotlit-zotero-web-api-url", "<its address>")` in the console before you select the online library; `app.saveLocalStorage("zotlit-zotero-web-api-url", null)` goes back to zotero.org.

## Sync the Fixture with the Mobile engine on desktop

If the Fixture already exists, run `pnpm fixture` once to refresh its vault pages before copying a phone vault. Run `pnpm fixture mobile` from the repository root and keep it running.

Expected: the command builds the Fixture if needed, prints a JSON line with `address`, `key` and `account`, and prints the path to `zt-mobile-fixture-vault`. The account's username is `fixture-reader`. The phone vault contains the ZotLit development build, the ZotLit Resource Pack, and `.obsidian/plugins/zotlit/mobile-fixture-setup.json`. The desktop Fixture Vault has no setup file.

1. Copy the generated phone vault to a separate folder, then open that copy in desktop Obsidian. Enable community plugins if Obsidian asks. Open **Settings → ZotLit → Zotero** without changing the library settings.

Expected: **Zotero online library** is selected, **Zotero API key** shows the `zotlit-mobile-fixture` secret, and the Mobile engine starts its first build. **Online library** shows "Up to date" and accepts the key for the account `fixture-reader`. The setup file is gone.

2. Include all four Libraries in the Library Scope. Open the Library View and search for `流域`.

Expected: My Library, Shared Reading, Lab Archive and Consortium Reading Room are available. Search in Shared Reading finds the Item "长江流域的城市化研究".

3. Open [[citekey-smoke-test]] and [[citation-scan-annotations]]. Also check the following Citation Keys.

- [@sharedReadingAlpha2023]: resolves to the Item in Shared Reading.
- [@duplicateAcross2019]: is ambiguous across Libraries.
- [@nonexistentCitekeyForSmokeTest2099]: is unresolved.
- [@rougierTenSimpleRules2014]: resolves to Ten Simple Rules for Better Figures, and its Annotation with the Quoted Text "Identify Your Message" is available.

4. Stop the command with Ctrl+C and run it again. The command replaces the generated phone vault, but the separate copy stays. In the separate copy, set the address override to the new printed address with `app.saveLocalStorage("zotlit-zotero-web-api-url", "<address>")`, reload, and select **Sync now**.

Expected: the printed key and account remain the same, and the library syncs without a new question about the account.

5. In the separate copy, select **Zotero on this computer**, set the two device overrides to `null` with `app.saveLocalStorage("zotlit-zotero-web-api-url", null)` and `app.saveLocalStorage("zotlit-online-library-root", null)`, and reload Obsidian.

Expected: the source remains **Zotero on this computer** and the two overrides stay cleared. The setup file does not return.

6. In a new, unopened copy of the generated phone vault, replace the ZotLit development build with the release build, leaving the setup file in place. Open this copy in Obsidian.

Expected: the setup file remains in place. The release build does not set the Fixture source, address or secret. The release bundle check also rejects any release bundle that contains the setup file name or the address override key.

## Sync the Fixture on phones and the Android emulator

Use the development builds of ZotLit and ZotLit Resource Pack. For each case, copy the complete phone vault, including its hidden `.obsidian` folder, to a fresh destination. Open it in Obsidian, enable community plugins, and open **Settings → ZotLit → Zotero**. Keep the Fixture command running.

For device setup, file transfer, and inspection of Obsidian, follow `.agents/skills/obsidian-debug-mobile/android.md` or `.agents/skills/obsidian-debug-mobile/ios.md` in the repository.

### Real iPhone and Android phone on Wi-Fi

Connect the computer and both phones to the same Wi-Fi network. Run `pnpm fixture mobile`. By default, the command binds `0.0.0.0` and prints the first non-loopback IPv4 address. To select a different address or a fixed port, replace `192.168.1.20` with the computer's Wi-Fi IPv4 address:

```sh
pnpm fixture mobile --host 0.0.0.0 --port 8765 --advertise 192.168.1.20
```

Expected: the JSON line and the short human-readable address both show `http://192.168.1.20:8765`. With no `--advertise`, the command selects the first non-loopback IPv4 address. If that is a different network interface, use the explicit Wi-Fi address.

On each phone, open the printed address with `/itemTypes` appended in its browser.

Expected: the browser shows `[]`. This checks the network path, but only the first build in Obsidian checks the Mobile Worker's fetch.

- iPhone: copy the printed phone vault to a synced folder such as iCloud Drive/Obsidian. Wait for the files to sync, then open the vault on the iPhone. Allow local network access if iOS asks.
- Android phone: create a fresh vault in `Documents` through Obsidian to give the app access to the folder. With USB debugging enabled, copy the contents of the printed phone vault into that folder with `adb push` as the Android device guide describes. Reload Obsidian.

Expected on each phone: **Zotero online library** is selected, the first build starts without manual key or address settings, and **Online library** becomes "Up to date" for account `fixture-reader`. Open the Library View and the citation cases in the desktop Mobile engine check above. The same Items and Citation Keys resolve.

Record the following in the results of each phone check, including failures: platform and OS version, Obsidian version, printed address, browser result, first-build result, and any error in **Online library**. If the browser succeeds but the first build fails, repeat with the HTTPS tunnel case below. Use `--host 127.0.0.1` to listen only on loopback.

The initial plain-HTTP checks completed a first build on a Pixel 7a (Android 16, WebView 158), an Android 16 emulator, and an iPhone SE (iOS 18.6), with Obsidian 1.15.1 on each. See the results on ticket 532.

### External HTTPS tunnel

Use an existing HTTPS tunnel that forwards to `http://127.0.0.1:8765`. Replace the example origin with the tunnel's assigned HTTPS origin:

```sh
pnpm fixture mobile --port 8765 --tunnel https://fixture.example.org
```

Expected: the printed device URL is the HTTPS origin, and the local forwarding target is `http://127.0.0.1:8765`. The setup file carries that same HTTPS origin. Open `/itemTypes` at the printed HTTPS address on the phone; then transfer a fresh phone vault and repeat the first build on each phone. The browser shows `[]`, and the first build completes as in the Wi-Fi case. Record each result. An HTTP origin or a tunnel URL with a path is rejected.

### Android emulator

Run `pnpm fixture mobile` to use the LAN address, or `pnpm fixture mobile --advertise 10.0.2.2` to reach the host's loopback interface. Transfer the phone vault as for a real Android phone. The `10.0.2.2` address works only inside the emulator. On the desktop, use `http://127.0.0.1:<port>` for the control page and the `pnpm fixture change` and `pnpm fixture api` commands.

Expected: the printed address uses the LAN address or `10.0.2.2`, according to the command. The first build completes with the same account and library as on a real phone.

### The Library View and the quick switcher on a phone

Use a phone vault after its first build, with **Online library** "Up to date" and no ZotLit account signed in. `pnpm --filter @zotlit/e2e mobile src/mobile/library-view.mobile.ts` builds the plugins, then runs steps 1, 2, 4 and 5 on the Android emulator with a library of its own. To add a paper in steps 3 and 6, select the personal library and run the command from the repository root as in **Change the served library while it runs**, then select **Sync now** on the phone.

1. Run **ZotLit: Open Zotero library**.

Expected: the Library View lists the papers of My Library under **Recent**. No welcome banner shows, and the view has no **Welcome & help** button. The search box does not have the focus, so the on-screen keyboard stays closed until you tap the search box.

2. Tap the row of As We May Think, which has a Literature Note. Then tap the row of Alpha of the personal library, which has no Literature Note and no PDF.

Expected: the Reading Card shows each paper that you tap. For As We May Think, it shows **Open literature note**. For Alpha of the personal library, it shows no note button, because a phone cannot write a Literature Note, and no **Open PDF**.

3. Add a paper with a PDF that Zotero storage does not hold:

```sh
pnpm fixture change <address> user 7700001 add-item NEWBK226 '{"itemType":"journalArticle","title":"A paper whose PDF is not uploaded"}'
pnpm fixture change <address> user 7700001 add-item NEWAT226 '{"itemType":"attachment","parentItem":"NEWBK226","linkMode":"imported_file","title":"Full Text PDF","contentType":"application/pdf","filename":"paper.pdf"}'
```

Tap the row of A paper whose PDF is not uploaded, then tap **Open PDF** in the Reading Card.

Expected: the Reading Card shows **Open PDF** and no note button. After **Open PDF**, a notice says "Zotero storage does not hold the file of this attachment. It can be a linked file, a file that Zotero syncs through WebDAV, or a file that Zotero has not uploaded yet." and offers **Open on zotero.org**. The notice is the same with or without ZotLit Reader in the vault.

4. Run **ZotLit: Open literature note quick switcher**, type `preprint`, and tap A preprint whose Venue is its repository, which has no Literature Note.

Expected: the quick switcher closes. The Library View opens, selects the preprint and shows it in the Reading Card. No notice says that a Literature Note needs the desktop app.

5. Run **ZotLit: Open literature note quick switcher** again, type `as we may`, and tap As We May Think.

Expected: the Literature Note of As We May Think opens.

6. Add a paper with five authors:

```sh
pnpm fixture change <address> user 7700001 add-item NEWBK225 '{"itemType":"journalArticle","title":"A paper with five authors","date":"2026","creators":[{"creatorType":"author","firstName":"Ada","lastName":"Lovelace"},{"creatorType":"author","firstName":"Charles","lastName":"Babbage"},{"creatorType":"author","firstName":"Grace","lastName":"Hopper"},{"creatorType":"author","firstName":"Alan","lastName":"Turing"},{"creatorType":"author","firstName":"Emmy","lastName":"Noether"}]}'
```

Expected: in **Recent**, the row of A paper with five authors shows "Lovelace, Babbage, Hopper et al. · 2026". Each row of Ten Simple Rules for Better Figures, which has three authors, shows "Rougier, Droettboom, Bourne" with no "et al.". Tap the new row: the Reading Card names all five authors, "Ada Lovelace, Charles Babbage, Grace Hopper, Alan Turing, Emmy Noether".

7. Make a new copy of the phone vault and delete its folder `.obsidian/plugins/zotlit-resources`. Open the copy and run **ZotLit: Open Zotero library**.

Expected: the Library View shows "Your library is not ready", then "ZotLit Resource Pack is not installed. Install it from Community plugins. You do not need to turn it on.", and **Open settings**. **Open settings** opens **Settings → ZotLit → Zotero**.

### Manual phone checklist

Do the following checks on a real iPhone and Android phone. Use the detailed cases on this page for the actions and fields. Record the results for each device separately.

- [ ] Open the generated phone vault on Wi-Fi (or through the HTTPS tunnel). The first build completes without manual configuration; the setup file is removed, the account is `fixture-reader`, and **Search index** is Ready.
- [ ] Check the four Libraries, the Shared Reading title and the Citation Keys in **Sync the Fixture with the Mobile engine on desktop**. The same Items and Annotations resolve on the phone, including the ambiguous and unresolved Citation Key cases. Open the existing Literature Note for Ten Simple Rules for Better Figures and check that its Item resolves.
- [ ] Follow **Change the served library while it runs**. After each change, check the library version in the desktop browser and sync the phone. New and edited Items, trash and restore, deletions, child Notes and Annotations, and Collection changes are visible as specified in the table. Record a short video of a change arriving on the phone if the check is for a recording.
- [ ] Follow **Pause the Fixture Web API and change keys**. Backoff, 429 and 503 show the wait in **Online library**; held answers show progress. Release the answers to finish the sync. A revoked key leaves the last good data readable, and a second account offers **Replace data**.
- [ ] Follow **The Library View and the quick switcher on a phone**. The view opens with the keyboard closed, a tapped row shows in the Reading Card, a quick switcher tap shows a paper with no Literature Note in the Library View and opens the note of a paper with one, Open PDF shows its notice, and a row with more than three authors ends with "et al.".
- [ ] Follow **Reset and stop the Mobile Fixture**. Reset and transfer the new setup file; the next start builds the original library again. Stop the server; the next sync reports a connection failure and the last good data stays readable.

## Change the served library while it runs

Start `pnpm fixture mobile` as above. Connect the phone (or the Mobile engine on desktop) to the printed address and key. In a desktop browser open the printed desktop control page. Select the personal library (`fixture-reader`). After each button, check that the displayed library version increases by one, then select **Sync now** on the phone.

| Case | Action in the control page | Expected after sync |
| --- | --- | --- |
| Add an Item | Use key `NEWBK222`, fields `{"itemType":"book","title":"New research book"}`, and **Add item**. | Item search finds New research book. |
| Edit fields | On `NEWBK222`, use `{"title":"Revised research book","creators":[{"creatorType":"author","firstName":"Ada","lastName":"Reader"}],"tags":[{"tag":"reading"}]}` and **Edit item**. | Search finds Revised research book by title or author; the Item has the reading tag. |
| Trash and restore | On `NEWBK222`, select **Trash item**, sync, then **Restore item** and sync. | The Item goes away from normal search when trashed and comes back when restored. |
| Add a child Note | Use key `NEWNT222`, fields `{"itemType":"note","parentItem":"RUGIER24","note":"<p>New reading note</p>"}`, and **Add item**. | The Item Ten Simple Rules for Better Figures has a new child Note. |
| Edit and delete a child Note | Edit `NEWNT222` with `{"note":"<p>Revised reading note</p>"}`, sync, then select **Delete item and children** and sync. | The revised text arrives, then the Note goes away. |
| Add a child Annotation | Use key `NEWANN22` and the Annotation fields below, then **Add item**. | The Annotation view of Ten Simple Rules for Better Figures shows the new Quoted Text. |
| Edit and delete a child Annotation | Edit `NEWANN22` with `{"annotationComment":"Revised comment"}`, sync, then select **Delete item and children** and sync. | The new comment arrives, then the Annotation goes away. |
| Change a Collection | Add `NEWCL222` with `{"name":"New reading list"}` and **Add collection**. Edit `NEWBK222` with `{"collections":["NEWCL222"]}`. Edit `NEWCL222` with `{"name":"Revised reading list"}`. Sync after each write. | The Collection appears, contains Revised research book, then shows the new name. |
| Delete a Collection | On `NEWCL222`, select **Delete collection**. | The Collection goes away; Revised research book stays in the library. |
| Delete an Item with children | Add `NEWNT223` with `{"itemType":"note","parentItem":"NEWBK222","note":"<p>Child of the new book</p>"}` and sync. Delete `NEWBK222` with **Delete item and children**. | The book and its child Note go away. |
| Invalid change | Try **Edit item** on the deleted `NEWBK222`. | The page reports an error; the library version stays the same. |

Use these fields for the Annotation:

```json
{
  "itemType": "annotation",
  "parentItem": "RGRPDF24",
  "annotationType": "highlight",
  "annotationText": "A new passage",
  "annotationComment": "A new comment",
  "annotationColor": "#ffd400",
  "annotationPageLabel": "1",
  "annotationSortIndex": "00000|000000|00000",
  "annotationPosition": "{\"pageIndex\":0,\"rects\":[[0,0,1,1]]}"
}
```

Select a group Library, find a Collection key in the object-key suggestions, and use **Edit collection** with a new name. Expected: the group Collection changes with the next sync, and the personal library version stays the same.

The command uses the same operations. With the personal library selected, run from the repository root (replace `<address>` with the origin of the printed desktop control page):

```sh
pnpm fixture change <address> user 7700001 add-item NEWBK223 '{"itemType":"book","title":"Added from the command"}'
```

Expected: the command prints a JSON object with the new `version`. Refresh the browser page to find the key, then sync the phone to find Added from the command.

## Pause the Fixture Web API and change keys

Start the Mobile Fixture and connect the phone as above. Wait for **Online library** to show "Up to date". Open the printed desktop control page in a desktop browser. In **Web API pauses and keys**, select `fixture-reader`. Use 30 seconds for each pause. Select **Sync now** on the phone immediately after each of the first three buttons. Wait for the sync to finish before the next case.

| Case | Action in the control page | Expected on the phone |
| --- | --- | --- |
| Backoff | Select **Backoff (next answer)**. | Zotero asked ZotLit to wait. The sync continues at the specified time, then shows "Up to date". |
| Key rate limit | Select **429 (selected key)**. | **Online library** shows the same wait. ZotLit retries after 30 seconds and finishes the sync. |
| Address unavailable | Select **503 (any key)**. | **Online library** shows the same wait. ZotLit retries after 30 seconds and finishes the sync. |
| Held answers | Select **Hold answers**, then select **Sync now**. Wait at least 2 seconds. | Sync progress shows while the server holds the answers. Searches use the last good data. |
| Release answers | Select **Release answers**. | The waiting sync finishes; "Up to date" appears. |
| Invalid control | Enter `0` seconds and select **Backoff (next answer)**. | The control page reports an error. The next sync has no new pause. |
| Revoke key | Select **Revoke key**, then **Sync now**. | "Zotero did not accept this API key. Check the key, or create a new one." The last good library stays readable. |
| Restore key | Enter the original key from the command output and select **Add key**. Select **Sync now**. | The key is accepted for `fixture-reader` and the sync finishes. |
| Change account | Select `fixture-other-reader` in the control page. Copy its key into a new secret in Obsidian's keychain. In **Zotero API key** select that secret. Select **Sync now** if needed. | "This API key belongs to another Zotero account. Replace the data on this device to use the new account." **Replace data** appears. The first account's data stays readable. |
| Replace data | Select **Replace data** and confirm. | The second account downloads its personal library. The old group Libraries are absent, and ZotLit accepts the key for `fixture-other-reader`. |

The same operations are available from the repository root. Replace `<address>` with the origin of the printed desktop control page and `<key>` with the Fixture key. The state lists both accounts and their active keys; the second account's fixed key is `f17e00000000000000000002`.

```sh
pnpm fixture api <address> state
pnpm fixture api <address> backoff --seconds 30
pnpm fixture api <address> rate-limit --key <key> --seconds 30
pnpm fixture api <address> unavailable --seconds 30
pnpm fixture api <address> hold
pnpm fixture api <address> release
pnpm fixture api <address> revoke-key --key <key>
pnpm fixture api <address> add-key --user-id 7700001 --key <key>
```

Expected: each command prints the control state as JSON. The same responses and notices occur as for the control page. The controls apply to the next matching answer, except **Hold answers**, which stays active until release.

## Reset and stop the Mobile Fixture

1. With the Mobile Fixture running, make a library change and sync the phone vault. In a second terminal, run `pnpm fixture mobile reset`.

Expected: the server stays at the same address. The control page shows the original Fixture library and versions. Both accounts have their original Fixture keys and libraries, and any pauses or held answers are cleared. The command writes a new `.obsidian/plugins/zotlit/mobile-fixture-setup.json` in the generated phone vault.

2. Close Obsidian in the phone vault. If you use a separate copy of the vault, copy the new setup file into the same path in that copy. Open the phone vault again.

Expected: ZotLit selects the Fixture key, starts a first build, and shows the original library without the temporary change. The setup file goes away. On another reload the library is already built. Other vaults' online library data stays in place.

3. Run `pnpm fixture mobile stop` in the second terminal, then select **Sync now** in the phone vault.

Expected: the server command ends and its port is free. **Online library** reports that it cannot connect, and the last good library stays readable.

## The source is a setting of this device

1. Open **Settings → ZotLit → Zotero**.

Expected: **Library source** shows **Zotero on this computer**, and its description says that the choice is stored on this device only. The Zotero database rows and the **Sync with Zotero** group show as before. No other row of the group shows.

2. Select **Zotero online library**.

Expected: **Reload to apply** shows with **Reload Obsidian**. **Zotero API key**, **Zotero language** and **Remove online library data** show. **Online library** does not show yet. Search and citations still read the Zotero database file.

3. Select **Reload Obsidian**, and open the page again.

Expected: **Reload to apply** is gone. **Online library** says "Select the secret with your Zotero API key to sync your library." The Zotero database rows and the **Sync with Zotero** group are hidden. `data.json` of the plugin holds no source choice.

## The key is a secret of Obsidian's keychain

1. In **Zotero API key**, select **Create a key on zotero.org**.

Expected: the browser opens `https://www.zotero.org/settings/keys/new`.

2. In the secret control of **Zotero API key**, create a secret and paste the key into it.

Expected: the first build starts. **Online library** shows "Downloading items and collections: … so far…" until each library has counted its items, then "Downloading items and collections: … of …", then "Updating your library: … of … Searches wait until the update is done.", then "Up to date. Last sync: <date and time>." and "Zotero accepted this key for the account <your user name>." `data.json` holds no key and no secret name. **Settings → Keychain** lists the secret.

3. Change the value of the secret in **Settings → Keychain** to an invented key, then select **Sync now**.

Expected: "Zotero did not accept this API key. Check the key, or create a new one. Your notes use the data of the last sync: <date and time>." Search still finds your items.

4. Put the real key back in the secret and select **Sync now**.

Expected: "Up to date. Last sync: <date and time>."

## Sync

1. In Zotero, change the title of an item. In Obsidian, run **ZotLit: Sync Zotero online library**.

Expected: no notice shows while the sync runs, and the notice "Zotero online library synced." shows when it ends. The search finds the item by its new title.

2. Change one more title in Zotero. Keep Obsidian in front and keep using it.

Expected: after Zotero syncs the change, the search finds the new title in less than a minute with no action. In the DevTools network log, the one WebSocket to `wss://stream.zotero.org` shows a `topicUpdated` frame, and then the requests of one sync go to `api.zotero.org`.

3. Change a title, then move Obsidian to the background, or leave it with no key, mouse or touch input, for more than 15 minutes. Then bring Obsidian to the front and click in it.

Expected: no request goes to `api.zotero.org` while you are away. The sync runs when you come back.

4. Turn off the network and select **Sync now**.

Expected: "ZotLit cannot connect to zotero.org. It tries again at the next sync. Your notes use the data of the last sync: <date and time>."

## A long sync shows its progress

Use a large library for these cases, or hold the answers of a local fake Zotero API.

1. With an up-to-date library, change the title of one item in Zotero and select **Sync now**.

Expected: the sync ends within 2 seconds. No notice shows until "Zotero online library synced.".

2. Select **Remove online library data**, select **Remove**, then select the secret with your key again.

Expected: no notice shows while the sync runs. **Online library** shows "Downloading items and collections: … so far…", and its button says **Stop sync**. When each library has counted its items, the line becomes "Downloading items and collections: … of …"; the total does not change after that. The numbers grow until the download ends. During the download, a search in ZotLit (the search dialog, `[@` in the editor, the search box of the Library View) shows "Downloading your Zotero library: … of …. Search starts when the download is complete." where the results would be, with the same numbers as **Online library**, and **Search index** says "Waits for the download of your library.". Then **Online library** shows "Updating your library: … of …" and "Searches wait until the update is done.", and its button says **Sync now** and is dimmed. The button is available again when the sync ends.

3. Use a key that reads your personal library and a group. Change nothing in your personal library. In the group, add enough items for a sync longer than 2 seconds, then select **Sync now**.

Expected: **Online library** shows "Downloading items and collections: … of …" as soon as the group download starts. The personal library counts as 0 and does not hold back the total.

4. Start a search in ZotLit while **Online library** says "Updating your library".

Expected: the search shows its results after the update ends, from the complete new library.

5. Run a long task, for example **Update all literature notes**, then change a title in Zotero and select **Sync now**.

Expected: when the download ends while the task runs, **Online library** says "Waiting for a running task to finish…". The update starts after the task ends.

6. Remove the online library data again, select the secret, and select **Stop sync** in **Online library** during the download.

Expected: no notice shows. **Online library** says "You stopped the sync. ZotLit continues it at the next sync." in normal text. A search shows the same sentence with **Open settings**, which opens **Online library**.

7. Select **Sync now**.

Expected: the download goes on from the items that came in before the stop, so it ends sooner than in step 2. **Online library** shows "Up to date. Last sync: <date and time>." and search finds your items.

8. Remove the online library data again, select the secret, and select **Stop sync** at the moment the download ends.

Expected: the update goes on. The button says **Sync now** again and is dimmed, and **Online library** shows "Updating your library: … of …". No failure notice shows. The sync ends with "Up to date. Last sync: <date and time>." and search finds your items.

9. Open the Library View, on desktop and on a phone. Change the title of an item in Zotero, hold the answers of the local fake Zotero API, and select the sync icon in the view's header.

Expected: no notice covers the view's header. The icon turns, and the line under the heading shows the line of **Online library**. During the download, **More options** shows **Stop sync** with the same line under it. Select it: the line goes away, and **Online library** says "You stopped the sync. ZotLit continues it at the next sync.".

## Export a query

Run each command from the repository root with the Obsidian CLI client, `node packages/scripts/scripts/obsidian-cli.ts vault=<vault name> zotlit:query …`, while the online library is up to date. `<folder>` is an existing folder outside the vault.

1. Run `zotlit:query limit=all output=<folder>/online.json`.

Expected: the answer has `"ok": true` and a `file` with the path, the format `json` and a byte count equal to the size of `<folder>/online.json`, and no rows. The file holds the rows of your library, and `identity.source.kind` is `web-api`. The folder holds no file that ends in `.zotlit-partial`.

2. Run `zotlit:query limit=all format=csv output=<folder>/online.csv`, then select **Zotero on this computer** in **Library source**, reload, and run `zotlit:query limit=all format=csv output=<folder>/local.csv` with the same Zotero data.

Expected: both answers have `"ok": true` and the format `csv`. `online.csv` and `local.csv` hold the same bytes. Select **Zotero online library** again and reload.

3. Run the command of step 1 again.

Expected: `output-error`, and `<folder>/online.json` keeps its content.

4. Run `zotlit:query limit=all output=<folder>/missing/online.json`, then `zotlit:query fields='["notAField"]' output=<folder>/missing/online.json`.

Expected: the first answers `output-error` with the message of the system. The second answers `unknown-field`: the invalid field wins against the missing folder. No file appears.

5. In a development build, run `app.saveLocalStorage("zotlit-online-library-root", "web")` in the console, reload, and run `zotlit:query limit=all format=tsv output=<folder>/web.tsv`.

Expected: the Mobile engine on desktop writes the file too, with `"ok": true` and the format `tsv`. Run `app.saveLocalStorage("zotlit-online-library-root", null)` and reload to go back.

## Zotero language

1. Open **Zotero language**.

Expected: the first option is "Automatic (<the first language of your system>)", for example "Automatic (British English)" on a system set to English (United Kingdom). The other options are the languages of Zotero by name.

2. In Zotero, set the date of an item to `01/02/2020`. Sync. Select **English (United States)**, then wait for the build.

Expected: **Online library** shows the download again. The item's date reads 2 January 2020 in its literature note.

3. Select **British English** and wait for the build.

Expected: the download runs again, and the date reads 1 February 2020.

## Resource Pack

1. Uninstall ZotLit Resource Pack and reload Obsidian. Run **ZotLit: Insert citation** and type the title of an item, then open a literature note of an item.

Expected: on desktop, **Online library** still shows "Up to date", and literature notes, citations and Query Views read your items. The search lists no item. Where the results would be, it says "To search your library on this device, ZotLit needs the search component of ZotLit Resource Pack." with the button **Open in Community plugins**, which opens the pack's page. The notice of the Resource Pack shows once. In the editor, `[@` followed by a title word shows one row with the same sentence and button; select it, or press `Enter`: the pack's page opens and nothing is inserted. The search box of the Library View shows the same sentence and **Open in Community plugins** in place of the list.

2. Install the pack again (from **Open in Community plugins**, or with `obsidian-vault.ts open`) with no reload, then type the title again in **ZotLit: Insert citation**, and type `[@` with a part of a Chinese title in a note.

Expected: the search finds the item, with no reload of Obsidian. The ZotLit log says "The online library starts again with the Search Tokenizer". Select the item in the `[@` list: the note holds its citation key.

3. Write a pack that is too new for this ZotLit (command A of `resource-pack-search-tokenizer.md`, with the `compat` number of the index raised by one), reload Obsidian, and type a title word in **ZotLit: Insert citation**, after `[@`, and in the Library View.

Expected: each place says "ZotLit Resource Pack is too new for this version of ZotLit. Update ZotLit." with **Open in Community plugins**, which opens the page of ZotLit. A pack that is too old says "Update ZotLit Resource Pack."; a damaged pack says to uninstall and install it again. Install the correct pack afterward.

4. On macOS, quit Obsidian, mark the search component file as downloaded (`resource-pack-search-tokenizer.md`, last case), start Obsidian, and type a title word in **ZotLit: Insert citation**, after `[@`, and in the Library View.

Expected: each place says "Search could not start. The Search component row in ZotLit's settings says why." with **Open settings**, which opens **Settings → ZotLit → Zotero** at the **Search component** row and its reason. Remove the mark afterward.

5. In a development build, run `app.saveLocalStorage("zotlit-online-library-root", "web")` in the console and reload Obsidian. This runs the Mobile engine on desktop.

Expected: **Online library** says "ZotLit Resource Pack is not installed. Install it from Community plugins. You do not need to turn it on."

6. Install it again.

Expected: the online library starts with no reload, and **Online library** shows "Up to date". Run `app.saveLocalStorage("zotlit-online-library-root", null)` and reload to go back to the desktop engine; that engine downloads the library again into its own file.

## Search the online library on desktop

Use the online library on desktop with ZotLit Resource Pack installed and an up-to-date library. Type each search in **ZotLit: Insert citation**, and use items of your own library in place of the examples.

1. Type a surname (`kahneman`), a surname and a year (`kahneman 1979`), and the first words of a title (`prospect theo`).

Expected: the item is in the first rows. The matched title words are highlighted, the whole word also for an unfinished last word (**Prospect** and **Theory**).

2. Type a part of a Chinese, Japanese or Korean title, for example `京大` for 東京大学の歴史, or one character of it.

Expected: the item is listed, and only the typed characters are highlighted.

3. Type a citation key or its start (`kahneman1979`), then a Zotero key in capital or small letters (`ABCD2345`).

Expected: the item with that citation key is first; a Zotero key gives that item alone.

4. Type a surname with one wrong, missing, extra or swapped letter (`tverksy`, `kahnemann`).

Expected: the item is listed, when no word starts with the typed letters. A slip in the first letter finds nothing.

5. Type one or two letters (`c`, `th`).

Expected: the list shows only items with a word that starts with these letters, newest change first.

6. Change the title of an item in Zotero, select **Sync now**, and type a word of the new title.

Expected: the search finds the item by its new title as soon as **Online library** says "Up to date", and no longer by a word that only the old title had. An item that you move to the trash in Zotero is not found after the sync.

7. Quit and start Obsidian.

Expected: search answers at once; the ZotLit log shows no build of the search index. After an update of ZotLit Resource Pack that changes the search component, the first start builds the index once (a few seconds for a large library), and searches wait for it.

## Search the online library on Mobile

Use the online library on Obsidian Mobile with ZotLit Resource Pack installed. On desktop, a development build runs the Mobile engine after `app.saveLocalStorage("zotlit-online-library-root", "web")` in the console and a reload; `null` in place of `"web"` goes back. Type each search in **ZotLit: Insert citation**.

1. Repeat steps 1 to 5 of "Search the online library on desktop" with the same items.

Expected: each search gives the same list in the same order as on desktop, with the same highlighted title parts. A part of a Chinese, Japanese or Korean title finds the item.

2. Open the vault of a phone that synced its online library with an earlier ZotLit, update ZotLit and ZotLit Resource Pack, and type a surname at once.

Expected: until the build ends, the search shows "Preparing search of your Zotero library: … items done. Results appear when it is finished." in place of results, and the count grows. Obsidian stays open. **Search index** in **Settings → ZotLit → Zotero** shows the same line with the same count; when the build ends it says "Ready." and the search lists the items with no keystroke. Later searches answer at once, also after a restart of Obsidian.

3. Keep the earlier ZotLit Resource Pack and update ZotLit only.

Expected: the online library does not start. **Online library** says "ZotLit Resource Pack is too old for this version of ZotLit. Update ZotLit Resource Pack." **Search index** and each search say the same sentence with **Open in Community plugins**, which opens the pack's page. With a pack that is too new, they ask you to update ZotLit, and the button opens the ZotLit page.

## Where the library is stored on desktop

1. After the first build, open Obsidian's user-data folder (on macOS `~/Library/Application Support/obsidian`) and the folder `zotlit/<vault ID>` in it. The vault ID is the key of this vault in `obsidian.json` there.

Expected: the folder holds `zotero-replica.sqlite`. The vault folder holds no copy of the library, so a vault sync tool never copies it.

2. While Obsidian runs, open `zotero-replica.sqlite` in another SQLite tool.

Expected: the tool says that the database is locked. Quit Obsidian and open it again in the tool: it opens, with the items of your library.

3. Open a second vault that also uses the online library.

Expected: a second `zotlit/<vault ID>` folder appears for that vault. Each vault searches only its own library.

The status text for a replica file whose checkpoint failed after a good sync has no case here: a tester cannot make that checkpoint fail by hand, so the unit tests of the sync status cover the choice of the text.

## Remove online library data

1. Select **Remove online library data**.

Expected: a dialog "Remove online library data?" says that the copy of the library leaves this device, that ZotLit stops using the API key, and that the key stays in Obsidian's keychain.

2. Select **Remove**.

Expected: **Online library** says "Select the secret with your Zotero API key to sync your library." The secret control is empty. **Settings → Keychain** still lists the secret. Search finds no item. No request goes to zotero.org until you select a secret again. On desktop, the `zotlit/<vault ID>` folder of this vault is gone, with no replica file left, and the folders of other vaults stay as they were. When you select the secret again, the next sync creates the folder again.

## Online library data of other vaults

The **Online library data** group of **Settings → ZotLit → Advanced** removes the data that vaults leave on this device. It shows also while this vault reads Zotero on this computer.

1. Open **Settings → ZotLit → Advanced**, and select **Remove the data of this vault**.

Expected: the same dialog "Remove online library data?" as on the Zotero page. **Cancel** changes nothing. **Remove** does the same as **Remove online library data**.

Steps 2 to 6 change files in Obsidian's user-data folder, so they run in a disposable Obsidian profile and never in your own. Use a new profile for each run. Quit Obsidian. On macOS, run `P=".scratch/obsidian-cleanup-$(date +%Y%m%d-%H%M%S)"; echo "$P"; open -na Obsidian --args --user-data-dir="$PWD/$P"` from the repository root (on Linux and Windows, start Obsidian with `--user-data-dir` and a new folder in `.scratch/`). Open the Fixture Vault in this Obsidian with **Open folder as vault**, install ZotLit Resource Pack, and select the online library and your key as in the cases above. In steps 2 to 6, `P` is the folder that the command printed, and each step removes only what it creates.

2. Create the folder `P/zotlit/0e2e00000000dead` with a file of about 2.5 MB named `zotero-replica.sqlite`. Create a file of about 10 MB at `P/large.bin`, and in `P/zotlit/0e2e00000000dead` a symbolic link `linked.bin` to it. Also create:
   - `P/zotlit/backups` with a copy of `zotero-replica.sqlite`;
   - `P/zotlit/1e2e00000000beef` with a small file named `notes.txt`;
   - `P/zotlit/3e2e00000000f00d` with a small file named `notes.txt` and a symbolic link `zotero-replica.sqlite` to `P/large.bin`;
   - a symbolic link `P/zotlit/2e2e00000000cafe` to the `zotlit/<vault ID>` folder of this vault.

   Close and open **Settings → ZotLit → Advanced**.

Expected: **Online library data of other vaults** says that vaults that you removed from Obsidian can leave their online library data on this device. The list shows only `0e2e00000000dead`, with "2.5 MB, last changed" and the date of the file: the linked `large.bin` adds nothing to the size. `backups` (not a vault ID), `1e2e00000000beef` (no replica file), `3e2e00000000f00d` (its replica file is a link), `2e2e00000000cafe` (a link) and the vault IDs of `P/obsidian.json` do not show.

Next to `0e2e00000000dead`, select the delete button. Expected: a dialog "Remove the online library data of 0e2e00000000dead?" says that ZotLit deletes the copy that a removed vault left. **Cancel** keeps the folder. Select the delete button again and **Remove**: the folder goes away, and the list no longer shows it. `P/large.bin`, the library of this vault and the folder that the link points to stay as they were. To finish the step, delete `P/zotlit/backups`, `P/zotlit/1e2e00000000beef`, `P/zotlit/3e2e00000000f00d`, the link `P/zotlit/2e2e00000000cafe` and `P/large.bin`.

3. Create `P/zotlit/0e2e00000000dead/zotero-replica.sqlite` again, and close and open **Settings → ZotLit → Advanced** so that the list shows it. Make a copy of `P/obsidian.json` named `P/obsidian.json.step3`. In `P/obsidian.json`, add `"0e2e00000000dead":{"path":"/tmp/restored","ts":0}` to `vaults`. Then select the delete button next to `0e2e00000000dead` and **Remove**.

Expected: a notice says that ZotLit did not remove 0e2e00000000dead, because a vault of Obsidian can still use it. The folder stays. To finish the step, move `P/obsidian.json.step3` back to `P/obsidian.json` and delete `P/zotlit/0e2e00000000dead`.

4. Make a copy of `P/obsidian.json` named `P/obsidian.json.step4`, replace the content of `P/obsidian.json` with `{"vaults":[]}`, and close and open **Settings → ZotLit → Advanced**.

Expected: **Online library data of other vaults** says in a warning color that ZotLit could not read the list of vaults of Obsidian, so it shows no folder to remove. The list shows no folder and has no delete button. The ZotLit log holds the reason. To finish the step, move `P/obsidian.json.step4` back to `P/obsidian.json`.

5. In a development build, run `app.saveLocalStorage("zotlit-online-library-root", "web")` in the console of the Fixture Vault, and reload it. This runs the Mobile engine on desktop. In the same Obsidian, create a second vault in `P/second-vault` with **Create new vault**. Copy the folders `.obsidian/plugins/zotlit` and `.obsidian/plugins/zotlit-resources` of the Fixture Vault into `P/second-vault/.obsidian/plugins/`, then in the second vault turn on community plugins and turn on ZotLit and ZotLit Resource Pack. Run `app.saveLocalStorage("zotlit-online-library-root", "web")` in the console of the second vault and reload it. Select the online library with the same key, wait until it is up to date, and close that vault's window. Open **Settings → ZotLit → Advanced** in the Fixture Vault.

Expected: **Online library data of other vaults** warns that a vault on this device that still uses a folder downloads its online library again at its next sync. The list shows the pool folder of the second vault with the size of its pool files and their newest change, and no other folder of ZotLit such as `language-pack`. The dialog of its delete button says the same warning, and that the vault keeps its Zotero API key. After **Remove**, open the second vault: it downloads its library again at its next sync, with no new question about the account.

6. Run `app.saveLocalStorage("zotlit-online-library-root", null)` in the console of the Fixture Vault and reload it to go back to the desktop engine.

Expected: the online library works as before. The disposable profile stays in `.scratch/`, which git ignores; the next run uses a new one.

## Another account

1. Select a secret with the key of another Zotero account, then select **Sync now**.

Expected: "This API key belongs to another Zotero account. Replace the data on this device to use the new account." **Use the new account** shows with **Replace data**.

2. Select **Replace data**.

Expected: the download of the other account's library starts, and **Use the new account** goes away when it is up to date.
