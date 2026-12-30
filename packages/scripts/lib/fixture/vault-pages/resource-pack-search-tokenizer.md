---
title: Search component from the Resource Pack
---
# Search component from the Resource Pack

Use this page in the Fixture Vault (`docs/fixture.md` → **Use the Fixture
Vault**) on desktop, opened with `obsidian-vault.ts open`. That builds and
installs the ZotLit Resource Pack and leaves it turned off. The **Search component** row is in
**Settings → ZotLit → Zotero**, under **Search**, below **Search index**.
Mobile has no such row.

ZotLit writes the search component of this computer to the `zotlit/bin`
folder of Obsidian's application data folder: on macOS
`~/Library/Application Support/obsidian/zotlit/bin/`, on Linux
`~/.config/obsidian/zotlit/bin/`, on Windows `%APPDATA%\obsidian\zotlit\bin\`.
The file name is its SHA-256 with `.dylib`, `.so` or `.dll`. Change the file only while Obsidian is closed.
On macOS, the folder also holds the Native Addon, a `.node` file.
ZotLit starts no feature without the pack, or with the pack of another
version: the page `resource-pack-session.md` has these cases.

| Action | Expected result |
| --- | --- |
| Remove the `zotlit/bin` folder, turn ZotLit off and on, then open **Settings → ZotLit → Zotero**. | The row says **Ready.** The folder holds the search component, named by the SHA-256 of `search-tokenizer-<os>-<arch>` for this computer: its line in `packages/search-tokenizer/libraries/SHA256SUMS`, the Tokenizer Build that the pack carries. |
| Note the modified time of the file, then close and open the Zotero page, and open a second vault with ZotLit. | The row says ready in both vaults. The file has the same modified time: ZotLit wrote it once. |
| Close Obsidian. Change one byte of the file (for example `node -e "const f=process.argv[1],b=require('fs').readFileSync(f);b[4096]^=255;require('fs').writeFileSync(f,b)" <file>`), then open the vault. | The row says ready. The file has the bytes of the pack again, with a new modified time. |
| Write a pack whose entry for this computer holds other bytes, at the version that ZotLit accepts (command A below, with `search-tokenizer-<os>-<arch>` and the version of the pack, `version` in `apps/resources/package.json`). Turn ZotLit off and on, then open the row. | The row says ZotLit Resource Pack is damaged. The notice **Check ZotLit Resource Pack** has the button **Install again**. No new file is in `zotlit/bin`. |
| On Windows x64 or Windows arm64, remove the `zotlit/bin` folder, turn ZotLit off and on, then open the row. | The row says **Ready.** The folder holds one file, named by the `sha256` of `search-tokenizer-win32-x64` (or `search-tokenizer-win32-arm64`) with `.dll`. |
| Close Obsidian. Remove the `zotlit/bin` folder and put a file named `bin` in its place in `zotlit`, then open the vault and the row. | The row says that ZotLit could not save the component in the `zotlit/bin` folder, asks you to make sure that files can be saved there and to restart Obsidian, and shows the system's text. Remove the file `bin` afterward. |
| On macOS, close Obsidian, mark the file as downloaded (`xattr -w com.apple.quarantine "0081;00000000;Safari;" <file>`), then open the vault and the row. | macOS can ask about the file; select **Cancel**. The row says that this computer did not let ZotLit load it, and shows the system's text, which names the file with `.dylib` and says `library load disallowed by system policy`, not "no such file". Remove the mark with `xattr -d com.apple.quarantine <file>`. |

With **Zotero database file** as the library source, ZotLit keeps the search
index of the database in `zotlit/<vault ID>/zotero-search.sqlite` of the same
application data folder.

| Action | Expected result |
| --- | --- |
| With the pack installed, close Obsidian, remove `zotero-search.sqlite`, open the vault, open a note and type `[@` and two letters of a title at once. | Until the index is built, the suggester shows one row "Preparing search of your Zotero library: … of … items done." and no results. The count grows as the build continues. When the build ends, the results show with no keystroke. Do the same in **Insert citation** and in the Library View search box: each shows the line, then its results. |
| Type a part of a Chinese title of the Fixture Library, such as `城市`. | The paper is in the results. |
| Change the title of an item in Zotero, then search for a word of the new title. | The item with the new title shows, with no "Preparing search" line. |
| Close and open the vault with no change in Zotero, then search. | The results show at once, with no line. |
| Close Zotero. Put an older copy of `zotero.sqlite` (a backup) in the Zotero data directory, start Zotero, then search. | The line can show while ZotLit checks every item. The results then agree with the restored library: an item added after the backup is not found. |
| Change one letter in the long line of the entry for this computer, turn ZotLit off and on, then search. | Search shows no results and the sentence that ZotLit Resource Pack is damaged. The **Search index** row and the **Search component** row show the same text. The notice **Check ZotLit Resource Pack** has the button **Install again**. |
| On macOS, mark the file as downloaded (the last case of the table above), open the vault, then search. | Search shows no results and the sentence "Search could not start. Open settings to see why.", with **Open settings**, which opens the **Search component** row. |
| On a computer that this version of ZotLit has no search component for (a platform with no library in `packages/search-tokenizer/libraries/SHA256SUMS`), search. | Search shows no results and the sentence "This version of ZotLit has no search component for …. Update ZotLit when a newer version is available.", which names the platform, with **Open in Community plugins**, which opens the ZotLit page. The **Search index** row shows the same sentence and button. |
| With the pack installed, close Obsidian, remove `zotero-search.sqlite`, open the vault, open **Settings → ZotLit → Zotero**, and keep the **Search index** row in view while you search from `[@`, **Insert citation**, the Library View, and **Choose item** in the Template Workbench View. | The row and each search show the same "Preparing search of your Zotero library: … of … items done." line, and the count grows in both. The row then says **Ready.** at the moment the searches show their results. |
| In the Template Workbench View, select **Choose item** while the index builds, then type a title word. | The chooser lists one row with the "Preparing search" line in place of papers. When the build ends, the row is replaced by the paper with no keystroke. |
| With the Library View open on a search that finds nothing, change the title of an item in Zotero to hold the searched word. | When the update of the search index ends, the item shows in the Library View with no keystroke. |
| Close Obsidian. Remove `zotero-search.sqlite` and make a folder of the same name in its place, then open the vault and search. | Search shows no results and the sentence "Search is not ready. Open settings to see why.", with **Open settings**. **Open settings** opens the **Search index** row, which says that the index did not start and shows the reason. Remove the folder afterward, and restart Obsidian: search shows results again. |

Run the two commands from `apps/resources`, with the path of the pack file in
the vault as `<pack>`:

```sh
# A: an entry with other bytes than the accepted binary, at the version of the last argument
node -e "Promise.all([import('@zotlit/resource-pack/writer.ts'),import('@zotlit/resource-pack/sha256.ts')]).then(async([w,h])=>{const bytes=new TextEncoder().encode('not wasm');require('fs').writeFileSync(process.argv[1],await w.writePack({entries:[{name:process.argv[2],bytes,sha256:await h.sha256Hex(bytes),upstreamVersion:process.argv[3]}]}))})" <pack> <entry> <version>
# B: a pack with one entry, named another-entry
node -e "Promise.all([import('@zotlit/resource-pack/writer.ts'),import('@zotlit/resource-pack/sha256.ts')]).then(async([w,h])=>{const bytes=new TextEncoder().encode('not wasm');require('fs').writeFileSync(process.argv[1],await w.writePack({entries:[{name:process.argv[2],bytes,sha256:await h.sha256Hex(bytes),upstreamVersion:'1.0.0'}]}))})" <pack> another-entry
```

The unit suite
`packages/plugin-services/src/desktop/search-tokenizer/service.test.ts` covers
each of these states, the reuse of the file and its rewrite, and the tokens of
`packages/search-tokenizer/fixtures/smoke.json` after the load. Each failed
start is in ZotLit's log under `managed-binary` → `search-tokenizer`.
`packages/plugin-services/src/desktop/search-tokenizer/search-component.test.ts` covers the
page or setting that search opens when it cannot answer.
