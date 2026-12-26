---
title: The packs installed, updated and uninstalled while Obsidian runs
---
# The packs installed, updated and uninstalled while Obsidian runs

Use this page in the Fixture Vault (`docs/fixture.md` → **Use the Fixture
Vault**), opened with `obsidian-vault.ts open`, which builds and installs the
ZotLit Resource Pack, the ZotLit Reader Pack and the ZotLit Pandoc Pack. Do every step in one session:
no step needs a restart of Obsidian.

Choice models are estimated in [@Hensher2011].

ZotLit starts no feature without ZotLit Resource Pack, and ZotLit Reader none
without ZotLit Reader Pack. The Pandoc Pack is optional, and only the references and the export need it.

| Pack | Plugin folder in `.obsidian/plugins/` | Build folder |
| --- | --- | --- |
| ZotLit Resource Pack | `zotlit-resources` | `apps/resources/dist-dev` |
| ZotLit Reader Pack | `zotlit-reader-pack` | `apps/reader-pack/dist-dev` |
| ZotLit Pandoc Pack | `zotlit-pandoc` | `apps/pandoc-pack/dist-dev` |

An edit of a pack file in the vault folder raises no report. To make Obsidian
report an edited file as an update, run this in the developer console after
the edit. It reloads each pack that is installed:

```js
for (const id of ["zotlit-resources", "zotlit-reader-pack", "zotlit-pandoc"]) {
  const manifest = app.plugins.manifests[id];
  if (manifest) await app.plugins.loadManifest(manifest.dir);
}
app.plugins.didChange();
```

These are the two steps that end Obsidian's own install of a plugin. A
development build has a version with no release, so a download of a pack from
its **Install** button ends with a message of Obsidian. To let the button
install the build folders, run this in the console first, with the path of the
repository as `<repo>`:

```js
app.plugins.installPlugin = async (_repo, _version, { id }) => {
  const folder = { "zotlit-resources": "resources", "zotlit-reader-pack": "reader-pack", "zotlit-pandoc": "pandoc-pack" }[id];
  const dir = `.obsidian/plugins/${id}`;
  await require("fs").promises.cp(`<repo>/apps/${folder}/dist-dev`, `${app.vault.adapter.basePath}/${dir}`, { recursive: true });
  await app.plugins.loadManifest(dir);
  app.plugins.didChange();
  return true;
};
```

A reload of Obsidian removes this change.

## ZotLit Resource Pack

| Action | Expected result |
| --- | --- |
| Uninstall ZotLit Resource Pack in **Settings → Community plugins**. | ZotLit starts again at once, with no feature: its commands and views are gone. ZotLit Reader goes on. One notice, **ZotLit needs ZotLit Resource Pack to start**, says that the pack is not installed, and has the button **Install**. |
| Open **Settings → ZotLit**. | The page has the row **ZotLit Resource Pack**, with the same sentence and button, and the **Advanced** page. |
| Before the console change above, select **Install**. | Obsidian says that it could not install the pack. The notice says so too, and has the button **Try again**. |
| Run the console change, then select **Try again** in the row of the settings. | The settings stay on the page of ZotLit, which shows all its settings. The commands and views are back. A search for `流域` in the Library View finds `长江流域的城市化研究`. |
| In `.obsidian/plugins/zotlit-resources/manifest.json`, change the version to `0.0.1`, and run the first console lines. | ZotLit starts no feature. The notice says that ZotLit was updated and needs the pack of its version, that `0.0.1` is older, and has the button **Update**. |
| Select **Update**. | ZotLit starts its features. The manifest has the version of ZotLit again. |
| Change the version to `99.0.0`, and run the first console lines. | The notice says that the pack is newer than this version of ZotLit can use, asks you to update ZotLit, and has the button **Install** to go back to the pack of ZotLit. Select it. |
| Change a letter in the long line of the `search-tokenizer-<os>-<arch>` entry for this computer in `main.js` of the pack (line 1 states the order of the entries). Turn ZotLit off and on, then search for `流域`. | ZotLit starts. The search and the **Search component** row say that ZotLit Resource Pack is damaged. The notice **Check ZotLit Resource Pack** has the button **Install again**. |
| Select **Install again**. | ZotLit starts again, and `流域` finds `长江流域的城市化研究`. |
| Turn another community plugin off and on. | ZotLit goes on: the open views stay as they are. |

## ZotLit Reader Pack

| Action | Expected result |
| --- | --- |
| Uninstall ZotLit Reader Pack in **Settings → Community plugins**. | ZotLit Reader starts again with no feature, and ZotLit goes on. One notice, **ZotLit Reader needs ZotLit Reader Pack to start**, has the button **Install**. |
| Open **Settings → ZotLit Reader**. | The page has the row **ZotLit Reader Pack**, with the same sentence and button. |
| Run the console change, then select **Install**. | ZotLit Reader starts its features, and a PDF of the vault opens in it. |
| Change the version in `.obsidian/plugins/zotlit-reader-pack/manifest.json` to `0.0.1`, and run the first console lines. Then uninstall ZotLit Resource Pack too. | Each plugin shows its own notice, and each button installs the pack of that plugin only. |

## ZotLit Pandoc Pack

Keep the **References** Sidebar open on this page, and the **Pandoc engine**
row on **Settings → ZotLit → Citations**.

| Action | Expected result |
| --- | --- |
| With the pack installed, read the row and the Sidebar. | The row says **Ready, from ZotLit Pandoc Pack** and the version. The Sidebar holds the formatted reference of Hensher 2011, with no banner. |
| Uninstall ZotLit Pandoc Pack in **Settings → Community plugins**. Open the Citations page again. | The row says ZotLit Pandoc Pack is not installed, and has the button **Install**. The Sidebar shows the plain list and the banner **Format these references**. ZotLit goes on. |
| Run the console change of the first section, then select **Install**. | The row says **Ready** again. The banner goes and the reference is formatted. |
| With the row open, change `"compat":1` on line 1 of the pack file to `"compat":2`, and run the first console lines. | The open row changes to "too new", and asks you to update ZotLit. Its button opens the page of ZotLit. The Sidebar shows the warning banner **The Pandoc engine is unavailable** with the same sentence. |
| Change the value to `"compat":0` and run the first console lines. | The open row changes to "too old", with the button **Update**. |
| Restore `"compat":1`, change one letter in the long line after the index of the pack file, and run the first console lines. | The row says that ZotLit Pandoc Pack is damaged, with the button **Install again**. |
| Restore the pack file (run the build and the first console lines). Run **ZotLit: Export note with citations** as HTML. | The row says **Ready**. The export completes: the engine started from the restored pack. |
| Edit the pack file to `"compat":2` and do not run the console lines. | The open row keeps its status. Close and open the settings page: the row then shows "too new". |

## The notice of ZotLit Pandoc Pack

The notice **Check ZotLit Pandoc Pack** has the sentence and the button of the
row. It stays until you close it. It shows one time for each state of the
pack, when a render of citations or references needs the engine: this page in
reading view, the **References** Sidebar, a Template Workbench preview. To
start the cases again in a vault that showed them, run
`app.saveLocalStorage("zotlit-pandoc-pack-notices", null)` in the console.

| Action | Expected result |
| --- | --- |
| Clear the record. Uninstall ZotLit Pandoc Pack. Open this page with the **References** Sidebar. | One notice says that ZotLit Pandoc Pack is not installed, with the button **Install**. |
| Close the notice. Open another note with citations, and restart Obsidian. Open this page again. | No second notice for this state, in this session or the next one. |
| Start Obsidian with no Pandoc Pack and with no note open. | No notice. |
| With no Pandoc Pack, run **ZotLit: Export note with citations**. | The export shows its own notice each time. It adds no second notice. |
| Make the pack "too new" (`"compat":2` on line 1 of its file, then the first console lines) and open the **References** Sidebar. Then make it "too old" (`"compat":0`), then damaged. | One new notice for each state, with the sentence and the button of the row. |

The desktop check `pnpm e2e --project=desktop src/query-cli.e2e.ts -t 'starts no feature'`
runs the uninstall, the version of another pack, the failed install, the
install and the damaged pack for ZotLit Resource Pack, and
`pnpm e2e --project=desktop src/reader.e2e.ts -t 'R-0'` runs the gate of ZotLit Reader.
The unit suites `packages/plugin-shell/src/obsidian/pack-gate.test.ts` and
`pack-gate-state.test.ts` cover each state of the gate for both plugins, and
`pack-binary.test.ts`, `pack-repair.test.ts` and `pack-row.test.ts` in
`packages/plugin-services/src/obsidian/managed-binary/` cover the Pandoc Pack.
