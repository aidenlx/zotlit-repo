---
title: Zotero images in notes
---
# Zotero images in notes

A note has the same text on each device for the same library and settings. When a device cannot give an image or a file path that the text prints, ZotLit writes nothing and a notice names what is missing and what to do. These cases check both values of **Zotero images in notes**, each reason of a refusal, a phone, and an image of ZotLit 2.2.

## Set up

Run state: the default `configured` Vault Case with the `all` Scope Case, with ZotLit Resource Pack and ZotLit Reader on. Zotero is closed, except in **Files that Zotero downloads**.

The note of the Default profile prints a Query Block and no image. Its annotation template can still print images. Use the two sample Profiles:

1. Run **ZotLit: Import profile…** and select **Choose file…**. Import `profile-examples/profile-zotero-images.md`, then `profile-examples/profile-zotero-file-links.md`.
2. In **Settings → ZotLit → Attachments**, check that **Zotero images in notes** is **Copy into the vault** and **Attachment folder** is empty.
3. Open the note of the paper, run **ZotLit: Switch literature note profile**, select **Zotero images** and confirm. The switch changes only `zotlit-profile`: the text changes at the next update.

"The paper" is Ten Simple Rules for Better Figures, with its note `literatures/rougierTenSimpleRules2014.md`. It has one image annotation on page 2 and two ink annotations on page 1, all in `attachments/rougier-2014.pdf`. "The start state" is this note on **Zotero images**, before its first update, with no file `zotlit-excerpt-…` in the vault. To go back to it, delete these files and the image lines of the note.

"Update the note" is **ZotLit: Update literature note** in the note of the paper. "The refusal" below is a notice with the title "Could not update the literature note.": the note keeps its text and the vault gets no image file. Undo the change of a case before the next one.

`<data>` is the Zotero data folder that `pnpm fixture paths` prints. A case with SQL changes `<data>/zotero.sqlite` of the Fixture, for example with `sqlite3`: on a host, use a data fork (`docs/fixture.md`, **Write to a data fork**).

## Copy into the vault

Begin each case at the start state, and update the note after the change.

| Change before the update | Expected result |
| --- | --- |
| In a file manager, rename `attachments/rougier-2014.pdf`. | The refusal says "These files are not in Zotero’s folder on this computer. Find or restore each one in Zotero, then try again:" and lists "Image on page 1" and "Image on page 2". |
| Keep a copy of `attachments/rougier-2014.pdf`, put `attachments/excerpt-acceptance/corrupt.pdf` in its place, and select **Clear cache** for **Clear excerpt image cache** in the settings. | The refusal says "ZotLit could not draw these images from the PDF. Open each one in Zotero and check the marked area, then try again:" with the same two pages. |
| Turn off ZotLit Reader in **Settings → Community plugins**, and clear the excerpt image cache. | The refusal says "ZotLit Reader draws these images, and it is not available. Install it, update it or turn it on in Settings → Community plugins, then try again:" with the same two pages. |
| Set **Attachment folder** to `attachments/rougier-2014.pdf/images`, a folder that cannot exist. | The refusal says "ZotLit could not save these images in the attachment folder. Check the folder and the free space, then try again:" with the same two pages. |
| `update itemAttachments set syncState = 1 where itemID = 47`: Zotero has a newer PDF to download. | The refusal says "Zotero has a newer version of these files to download. Sync Zotero, then try again:" with the same two pages. |
| The same, and rename `attachments/rougier-2014.pdf`. | The refusal says "Zotero has not downloaded these files to this computer. Open each one in Zotero, then try again:" with the same two pages. |
| The same `syncState = 1` with the PDF in its place, and add `user_pref("extensions.zotero.sync.storage.enabled", false);` to `prefs.js` of the Fixture's Zotero profile, then reload Obsidian. | Zotero syncs no files for this library, so the local PDF is the current one: the note holds the three images. |
| None. | The note holds three embeds of `zotlit-excerpt-….webp`, and each shows its image. The three files are in the attachment folder. |

Then keep the note with its three images, and update it again:

| Change before the update | Expected result |
| --- | --- |
| Set `syncState = 1` as above. | The refusal says that Zotero has a newer version to download, because the image of the vault can be old. The three links and files stay. |
| Rename `attachments/rougier-2014.pdf`. | The note is updated. The links stay the same, and the vault gets no new image: the note uses the files of the vault. |
| Rename the PDF, and delete the three image files. | The note is updated. The links stay as they are, so the note is right again when a vault sync brings the files. |
| Delete the three image files. | The three files are back with the same names, and the links stay the same. |

## Link to Zotero’s folder

Set **Zotero images in notes** to **Link to Zotero’s folder**. **Attachment folder** goes away. Begin each case at the start state, and update the note after the change.

| Change before the update | Expected result |
| --- | --- |
| Rename `<data>/cache/library/FDRFQ7C2.png`. | The refusal says "Zotero has not saved an image of these annotations. Open the PDF in Zotero, then try again:" and lists "Image on page 2" only. |
| Rename `attachments/rougier-2014.pdf`. | The note is updated: a link needs only the image that Zotero saved. |
| Turn off ZotLit Reader. | The note is updated: ZotLit draws no image for a link. |
| None. | The note holds three embeds of `file://…/cache/library/<annotation key>.png` in `<data>`, and each shows its image. The vault gets no image file. |

Set **Copy into the vault** again and update the note: the three links become `zotlit-excerpt-….webp` again.

## Links and paths of attachment files

Switch the note of the paper to **Zotero file links**, and update it with each library source and setting. After the cases, switch it back to **Zotero images** and update it.

| Library source | Expected result |
| --- | --- |
| **Zotero on this computer**, with **Copy into the vault** and then with **Link to Zotero’s folder** | The same line both times: a `file://` link to `rougier-2014.pdf`, and its path on this computer. |
| **Zotero online library**, as in **Another device** below | The refusal says "These files are not on this device. Write or update the note on the computer that has your Zotero data folder:" and lists `rougier-2014.pdf`. |

## Imported notes

The Child Note "Reading notes on the personal alpha" of Alpha of the personal library holds three saved images. The third one, after the words "Saved snapshot", is `<data>/storage/FRZN2345/snapshot.png`. Before each case, delete the imported note in `zotero_notes/` and each `…-snapshot.png` in the vault. Then run **ZotLit: Import child notes from Zotero** in `literatures/AAAAAAAA.md` and import this note. A refused import ends with "1 failed", and the dialog lists the reason under **Failed**.

| Setting and change before the import | Expected result |
| --- | --- |
| Copy, no change. | The note is in `zotero_notes/` and shows its three images. The attachment folder holds `SNAP2345-snapshot.png`, `SNAP3456-snapshot.png` and `FRZN2345-snapshot.png`. |
| Link, no change. | The note shows its three images from `file://…/storage/<attachment key>/snapshot.png`, and the vault gets no image file. |
| Copy, then link, with `FRZN2345/snapshot.png` renamed. | No note and no image file both times. The reason is "These files are not in Zotero’s folder on this computer. …" and lists `snapshot.png` once. |
| Copy, with the file renamed and `update itemAttachments set syncState = 1 where itemID = 84`. | No note. The reason is "Zotero has not downloaded these files to this computer. …". |
| Copy, with the file in its place and `syncState = 1`. | No note. The reason is "Zotero has a newer version of these files to download. …". |
| Copy, with `snapshot.png` copied to `linked-files/` of the Fixture and `update itemAttachments set linkMode = 2, path = '<absolute path of the copy>' where itemID = 84`. | No note. The reason is "ZotLit may not copy from the folder of these files. Add the folder in Settings → ZotLit → Attachments → Approved folders, then try again:" and names `snapshot.png` with its folder. |
| The same, after **Approved folders → Add folder** with that folder. | The note shows its three images. |
| Take back the approval. Make a symbolic link to `linked-files/`, set `path` to `snapshot.png` through this link, and add the folder by the link. | **Approved folders** shows the real path of `linked-files/`, and the note shows its three images. |
| Take back the approval. Make a new folder with a symbolic link to `linked-files/` in it, set `path` to `snapshot.png` through this link, and add the new folder. | No note. The reason is the one for a folder that is not approved, and names `snapshot.png` with the link. After you add the folder by the link too, the note shows its three images. |

## Preview a new image

Use **Copy into the vault**. Begin each case at the start state. Open the note of the paper and run **ZotLit: Open template workbench**. Select **Show preview**, then **More options → Preview as updated note**. From the repository root, run `node packages/scripts/scripts/obsidian-cli.ts vault=<vault name> zotlit:template-check mode=update key=RUGIER24 output=all`. Neither preview should create a folder or write an image.

| Change before the previews | Expected result |
| --- | --- |
| Set **Attachment folder** to `attachments/rougier-2014.pdf/images`. | Workbench names pages 1 and 2 and says ZotLit cannot save the images. The CLI reports `zotero-files-refused` and `failed` for the body. Update the note and check that the notice names the same pages and reason. |
| Set **Attachment folder** to `locked/images`. Create `locked` in the vault and remove your write permission for that folder. | Both previews and the update give the same refusal as above. Restore write permission. |
| Set **Attachment folder** to `new/images`, where `new` does not exist. | Workbench keeps the links and warns that the preview did not try to draw or save the images on pages 1 and 2. The CLI returns `"ok": true` and `operation.outcome` is `previewed`. Both `checks.body` and `checks.annotations` have status `not-checked` and list the pages in `warnings` with code `excerpt-images-unchecked`. Update the note. It shows three images. Repeat both previews. The warnings are gone and both components pass. |
| Keep a copy of the paper's PDF, replace it with `attachments/excerpt-acceptance/corrupt.pdf` and clear the excerpt image cache. | Workbench and the CLI give the same warnings as for `new/images`. The CLI returns `"ok": true` and `previewed`. The update says ZotLit could not draw the images on pages 1 and 2. Restore the PDF. |
| After a successful update, return to the start state without clearing the cache. Turn off ZotLit Reader. | Both previews give the same warnings as for `new/images`. The CLI returns `"ok": true` and `previewed`. The update copies the cached images. Turn ZotLit Reader back on. |
| At the start state with a writable attachment folder, add `profile=default` to the CLI command. | The CLI returns `"ok": true` and `previewed`. The body passes. Only `checks.annotations` is `not-checked`. Its `warnings` list names the image on page 2 and both ink annotations on page 1. |
| With the same start state, add `draft=<vault>/profile-examples/profile-zotero-image-property.md` to the original CLI command. Replace `<vault>` with the absolute path of the vault. | The CLI returns `"ok": true` and `previewed`. Only `checks.body` is `not-checked`. Its `warnings` list names page 1 for the image in the property `cover`. |
| With the same start state, replace `mode=update key=RUGIER24` with `document=partial:zotero-image root=annotation key=FDRFQ7C2 draft=<vault>/profile-examples/partial-zotero-image.md`. | The CLI returns `"ok": true`. The status of `checks.partial` is `not-checked` and its `warnings` list names page 2. |

## Many notes at once, drag and preview

Use **Copy into the vault**, with the note of the paper on **Zotero images** and its three images in the vault. Then set `syncState = 1` for the PDF (`itemID = 47`) as above. Each refusal below says "Zotero has a newer version of these files to download. Sync Zotero, then try again:".

| Action | Expected result |
| --- | --- |
| Run **ZotLit: Create or update all literature notes**. | The dialog ends with "1 failed", and its details give the reason, "Image on page 1" and "Image on page 2" for the paper. The note of the paper keeps its text, and each other note is updated. |
| Drag the image card of page 2 from the Annotation View into an ordinary note. | The ordinary note stays the same. The notice gives the reason and "Image on page 2". |
| With the note of the paper open, run **ZotLit: Open template workbench** and select **Show preview**. In **More options** of the preview, select **Preview as new note**, then **Preview as updated note**. | Under "Preview needs attention", both previews name the same reason and pages as the notice of a real write. The vault gets no image file. |
| With the note of the paper open, run **ZotLit: Switch literature note profile** and select **New profile…**. Enter a name, and set **How the note looks** to **Copy from zotlit-profile.zotero-images.md**. Cancel the dialog after the check. | The dialog names the same reason and pages, and its preview shows the three lines with no image. |
| With the note of the paper open, run **ZotLit: Switch literature note profile**, select **From text or file…**, and choose a copy of `profile-examples/profile-zotero-images.md` with another `id` and `name`: a Profile that the vault has gives no preview. Cancel the dialog after the check. | The dialog names the same reason and pages. |
| Undo `syncState`, and show the two Workbench previews again. | Both previews show the three images with no reason of a refusal. |

## `zotlit:template-check`

Use **Copy into the vault**, with the note of the paper on **Zotero images** and its three images in the vault. Then set `syncState = 1` for the PDF (`itemID = 47`) as above. From the repository root, run `node packages/scripts/scripts/obsidian-cli.ts vault=<vault name> zotlit:template-check output=all` with the arguments of each row. `<vault>` is the absolute path of the vault folder. "The reason" is "Zotero has a newer version of these files to download. Sync Zotero, then try again:", with the code `zotero-files-refused`.

| Arguments | Expected result |
| --- | --- |
| `mode=update key=RUGIER24` | `"ok": false`, and `operation.outcome` is `refused`. `checks.body` gives the reason with "Image on page 1" and "Image on page 2", as the notice of a real update does, and `checks.annotations` gives the reason for each image. `outputs.body` still shows the three lines, with no image. |
| `mode=update key=RUGIER24 profile=default` | `"ok": false`, but `operation.outcome` is `previewed`, because the note of this Profile prints no image. `checks.body` passes. `checks.annotations` gives the reason for each image, because an insert or a drag of that text is refused. |
| `mode=create key=RUGIER24 profile=FixtureImgs1` | `"ok": false`, with no `operation`. `checks.body` gives the reason with the same two pages, and `checks.annotations` gives it for each image. |
| `mode=create key=RUGIER24 profile=default` | `"ok": false`, with no `operation`. `checks.body` passes, and `checks.annotations` gives the reason for each image. |
| `mode=update key=RUGIER24 draft=<vault>/profile-examples/profile-zotero-image-property.md`, whose only image is in the property `cover` | `"ok": false`, and `operation.outcome` is `refused`. Only `checks.body` fails: it gives the reason with "Image on page 1". |
| `mode=create` with the same `key` and `draft` | `"ok": false`, with no `operation`. Only `checks.body` fails, with the same reason and page. |
| `document=partial:zotero-image root=annotation key=FDRFQ7C2 draft=<vault>/profile-examples/partial-zotero-image.md`, a Shared Partial that prints the image of the annotation on page 2 | `"ok": false`. `checks.partial` gives the reason with "Image on page 2". `outputs.partial` is `Image: ` with no image. |
| Undo `syncState`, and run each command again. | Each answer has `"ok": true`. For `mode=update`, `operation.outcome` is `previewed`. |

## Files that Zotero downloads

With Zotero open, ZotLit asks Zotero for a file that Zotero marked to download, and then writes the note. Use a Paired Run with the same settings and Profiles as above, **Copy into the vault**, and the start state of the paper.

Zotero needs a storage that has the file. Run this in Zotero under **Tools → Developer → Run JavaScript**, with **Run as async function** on. It moves the file out of the library, marks it to download, lets the library know its md5 as after a sync, and lets the HTTP server of Zotero answer as the file storage after five seconds. Change `key`, `answer` and `old` as each case says. `old` is the path of another picture, which then is the older version of the file on this computer. Each run begins again from the file that it kept.

```js
const key = "FRZN2345";
const answer = 302;
const old = "";
const item = Zotero.Items.getByLibraryAndKey(Zotero.Libraries.userLibraryID, key);
const name = item.attachmentFilename;
const kept = PathUtils.join(Zotero.getTempDirectory().path, `kept-${key}`);
const folder = Zotero.Attachments.getStorageDirectory(item).path;
const file = PathUtils.join(folder, name);
if (!(await IOUtils.exists(kept))) await IOUtils.copy(await item.getFilePathAsync(), kept);
await IOUtils.makeDirectory(folder, { ignoreExisting: true });
await IOUtils.remove(file, { ignoreAbsent: true });
if (old) await IOUtils.copy(old, file);
const md5 = (path) => Zotero.Utilities.Internal.md5Async(path);
await Zotero.DB.queryAsync("UPDATE itemAttachments SET linkMode = 0, path = ?, syncState = 1, storageHash = ? WHERE itemID = ?", [`storage:${name}`, old ? await md5(file) : null, item.id]);
await Zotero.DB.queryAsync("REPLACE INTO syncCache (libraryID, key, syncObjectTypeID, version, data) VALUES (?, ?, 3, ?, ?)", [item.libraryID, key, item.version, JSON.stringify({ key, version: item.version, data: { key, md5: await md5(kept) } })]);
await item.reload(["primaryData"], true);
const origin = `http://127.0.0.1:${Zotero.Prefs.get("httpServer.port")}`;
Zotero.Prefs.set("api.url", `${origin}/storage/`);
Zotero.Sync.Runner.apiKey = "fixture-key";
if (!Zotero.Users.getCurrentUserID()) await Zotero.Users.setCurrentUserID(1);
const user = Zotero.Users.getCurrentUserID();
const { HttpServer } = ChromeUtils.importESModule("chrome://remote/content/server/httpd.sys.mjs");
const files = new HttpServer();
files.registerFile("/file", Zotero.File.pathToFile(kept));
files.start(-1);
Zotero.Server.Endpoints[`/storage/users/${user}/items/${key}/file`] = class {
  supportedMethods = ["GET"];
  allowRequestsFromUnsafeWebContent = true;
  async init(_request) {
    await Zotero.Promise.delay(5000);
    return [answer, {
      "Zotero-File-Modification-Time": "1700000000000",
      "Zotero-File-MD5": await md5(kept),
      "Zotero-File-Compressed": "No",
      Location: `http://127.0.0.1:${files.identity.primaryPort}/file`,
    }, ""];
  }
};
return file;
```

In each case with `FRZN2345`, and in the cases before `RGRPDF24`, import the Child Note as in **Imported notes**. "The notice" is "Zotero is downloading a file for this note…" with **Cancel**.

| Case | Expected result |
| --- | --- |
| `FRZN2345`, `answer = 302`. | The notice shows for about five seconds and goes away. Then the note is there with its three images, and the file is back in `<data>/storage/FRZN2345/`. |
| The same, and select **Cancel** in the notice. | The notice goes away. No note and no new image in the vault, and the reason is "You cancelled the download of the files, so ZotLit did not write to the note." Zotero goes on: after five seconds the file is in `<data>/storage/FRZN2345/`, and the next import gives the note with no notice. |
| `FRZN2345`, `answer = 302`. Run **ZotLit: Import all child and standalone notes**, select **Import notes**, and select **Cancel** in the notice of the download. | The dialog goes on with the other notes, and they are there after it. It lists the Child Note as failed with the reason of the case before. **Cancel** in the dialog itself stops the notes that did not begin. |
| `answer = 404`. | The notice, then no note. The reason is "These files are not in Zotero’s folder on this computer. …", because the storage does not have the file. Zotero then takes its mark away, so the next import gives no notice and the same reason. |
| `answer = 302`, with `old`. | The notice, then the note shows the new image, not the one of `old`. |
| `answer = 404`, with `old`. Import the Child Note, import it again, then reload Obsidian and import it a third time. | The notice the first time only. No note each time, and the reason is "Zotero has a newer version of these files to download. …". |
| After the last case, run `await Zotero.DB.queryAsync("DELETE FROM syncCache WHERE key = 'FRZN2345'")` in Zotero, as after an upload of the attachment without a change. Reload Obsidian and import the Child Note. | No notice, no note and the same reason: ZotLit remembers that it refused these bytes. |
| `answer = 302`, with `void Zotero.Sync.Runner.downloadFile(item);` above the `return` of the script: Zotero itself downloads the file. Import at once. | The same as in the first case, and Zotero asks the storage one time. |
| After the first case, run the script again with `answer = 302`. Open the imported note and run **ZotLit: Overwrite imported note**. | No notice of a download. The note is written again with the image that the vault has. |
| `answer = 403`. | The notice, then no note. The reason is "Zotero has not downloaded these files to this computer. …". |
| `answer = 302`, and turn off ZotLit in **Tools → Plugins** of Zotero. An earlier version of the Companion gives the same result. | No notice. No note, and the same reason as for 403. |
| `RGRPDF24`, `answer = 302`. Update the note of the paper. | The notice, then the note holds its three images. |
| `RGRPDF24`, `answer = 302`. Show **Preview as updated note** in the Template Workbench. | No notice: a preview downloads nothing. "Preview needs attention" names "Zotero has not downloaded these files to this computer. …". |
| `RGRPDF24`, `answer = 302`. Update the note of the paper on **Zotero file links**. | No notice: a link needs no file. The line links to the PDF in `<data>/storage/RGRPDF24/`, where Zotero puts the file when it downloads it. |
| `FRZN2345`. Put another picture at the path that the script returns, and run `await Zotero.DB.queryAsync("UPDATE itemAttachments SET syncState = 0 WHERE itemID = 84"); await Zotero.Items.get(84).reload(["primaryData"], true);` in Zotero. Do the same with 3 and with 5. | No notice. The note shows the other picture, and the file in `<data>/storage/FRZN2345/` stays: these states mark a file that was changed on this computer. |
| `FRZN2345`, `answer = 500`. Keep this case for the end: Zotero itself tries again for up to an hour, and each import waits for that download. | The notice for one minute, then the same reason as for 403. |

## An image of ZotLit 2.2

ZotLit 2.2 gave an image another file name. A write replaces such an image in the notes and puts it in the trash, and only after the note is written.

1. Use **Copy into the vault**. In **Settings → ZotLit → Imported notes**, turn on **Render annotations from template**. Import "Reading notes on the personal alpha" as above, or run **ZotLit: Overwrite imported note** in it.

Expected: the note holds two `zotlit-excerpt-….webp` and one `FRZN2345-snapshot.png`.

2. Give the image of page 2 its ZotLit 2.2 name, and link it from a second note. Run this in the developer console with your `<data>`:

```js
{
  const data = "<data>";
  const { bridge, librarySource } = app.plugins.plugins.zotlit.services;
  const { serverID } = await bridge.runPromise(librarySource.reads.DatabaseIdentity({}));
  const keys = ["RGRPDF24", "FDRFQ7C2"];
  const sha = (value) => require("crypto").createHash("sha256").update(JSON.stringify(value)).digest("hex");
  const image = app.vault.getFiles().find(({ name }) => name.startsWith(`zotlit-excerpt-${sha(["zotero", "user", ...keys])}`));
  const old = `zotlit-excerpt-${sha([data, ["zotero", serverID], 1, ...keys])}-${"a".repeat(64)}.png`;
  const note = app.vault.getMarkdownFiles().find(({ path }) => path.startsWith("zotero_notes/") && path.includes("personal alpha"));
  await app.vault.process(note, (text) => text.replaceAll(image.name, old));
  await app.vault.rename(image, image.path.replace(image.name, old));
  await app.vault.create("Second note with the old image.md", `![[${old}]]\n`);
}
```

Expected: both notes show the image under its name that ends in `aaaa.png`.

3. Rename `<data>/storage/FRZN2345/snapshot.png` and delete `FRZN2345-snapshot.png` from the vault. Run **ZotLit: Overwrite imported note** in the imported note.

Expected: a notice with the title "Could not overwrite the imported note." lists `snapshot.png` as not in Zotero’s folder. Both notes still link the `aaaa.png` file, and it is still in the vault. A new `zotlit-excerpt-….webp` can be in the attachment folder; no note links it.

4. Put `snapshot.png` back in `<data>/storage/FRZN2345/` and run **ZotLit: Overwrite imported note** again.

Expected: both notes link the new `zotlit-excerpt-….webp` and show it. The `aaaa.png` file is in the trash.

## Another device

A phone has no Zotero data folder. Desktop Obsidian with **Zotero online library** has none for ZotLit either, so both give the same results.

1. On the computer, use **Copy into the vault** and keep the note of the paper on **Zotero images** with its three images. Copy the note, the images and the template folder into the phone vault of the Mobile Fixture (`online-library.md`), and open that vault with the online library up to date: on a phone, or in desktop Obsidian.
2. Change the title, select **Sync now**, and run **ZotLit: Update literature note** in the note:

```sh
pnpm fixture change <address> user 7700001 edit-item RUGIER24 '{"title":"Ten Simple Rules, revised"}'
```

Expected: the note has the new title. Its three image links are the same as on the computer, and the vault has no new image.

3. Add an image annotation, sync, and update the note again:

```sh
pnpm fixture change <address> user 7700001 add-item NEWMG222 '{"itemType":"annotation","parentItem":"RGRPDF24","annotationType":"image","annotationComment":"","annotationColor":"#ffd400","annotationPageLabel":"3","annotationSortIndex":"00002|000000|00000","annotationPosition":"{\"pageIndex\":2,\"rects\":[[100,200,300,400]]}"}'
```

Expected: the refusal says "These files are not on this device. Write or update the note on the computer that has your Zotero data folder:" and lists "Image on page 3" only.

4. Set **Link to Zotero’s folder** and update the note.

Expected: the same refusal lists pages 1, 2 and 3: a link needs the data folder.

A phone downloads no PDF to draw an image. So a PDF in Zotero Storage over 20 MiB, and a PDF with no MD5 in the online library, have no reason of their own: a new image of each gives the notice of step 3. The PDF of step 3 is a linked file with no MD5. The Fixture has no PDF over 20 MiB.

## The setting of an earlier version

Quit Obsidian. In `.obsidian/plugins/zotlit/data.json`, set `"__VERSION__"` to `11` and remove `"attachment.zotero-images"`.

| Line to add to `data.json` | Expected result after Obsidian starts |
| --- | --- |
| `"attachment.import": false` | **Zotero images in notes** is **Link to Zotero’s folder**. |
| `"attachment.import": true` | It is **Copy into the vault**. |
| None | It is **Copy into the vault**. |
