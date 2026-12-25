---
title: Resource Pack and Pandoc Pack installed, updated and uninstalled while Obsidian runs
---
# Resource Pack and Pandoc Pack installed, updated and uninstalled while Obsidian runs

Use this page in the Fixture Vault (`docs/fixture.md` → **Use the Fixture
Vault**), opened with `obsidian-vault.ts open`, which builds and installs the
ZotLit Resource Pack and the ZotLit Pandoc Pack. Do every step in one session:
no step needs a restart of Obsidian.

Choice models are estimated in [@Hensher2011].

Each pack gives different binaries:

| Pack | Plugin folder in `.obsidian/plugins/` | Build folder | What it gives on this page |
| --- | --- | --- | --- |
| ZotLit Resource Pack | `zotlit-resources` | `apps/resources/dist-dev` | The **Search component** row on **Settings → ZotLit → Zotero**, and the search for `流域` in the Library View. |
| ZotLit Pandoc Pack | `zotlit-pandoc` | `apps/pandoc-pack/dist-dev` | The **Pandoc engine** row on **Settings → ZotLit → Citations**, the formatted list and the banners of the **References** Sidebar, and the export. |

ZotLit reads a pack again when Obsidian reports that it installed, updated
or uninstalled that pack. An edit of a pack file in the vault folder raises
no report. To make Obsidian report an edited file as an update, run this in
the developer console after the edit. It reloads each of the two packs that
is installed:

```js
for (const id of ["zotlit-resources", "zotlit-pandoc"]) {
  const manifest = app.plugins.manifests[id];
  if (manifest) await app.plugins.loadManifest(manifest.dir);
}
app.plugins.didChange();
```

These are the two steps that end Obsidian's own install of a plugin. Each pack
keeps its own record of the notices it showed. To start the notice cases again
in a vault that showed them, run this in the console:

```js
app.saveLocalStorage("zotlit-resource-pack-notices", null);
app.saveLocalStorage("zotlit-pandoc-pack-notices", null);
```

## The status follows the pack

Keep the **References** Sidebar open on this page. Keep **Settings → ZotLit**
open: the **Search component** row is on the Zotero page, and the **Pandoc
engine** row is on the Citations page.

| Action | Expected result |
| --- | --- |
| With the two packs installed, read the two rows and the **References** Sidebar. | The **Search component** row says **Ready, from ZotLit Resource Pack** and the version. The **Pandoc engine** row says **Ready, from ZotLit Pandoc Pack** and the version. The Sidebar holds the formatted reference of Hensher 2011, with no banner. |
| Uninstall ZotLit Resource Pack in **Settings → Community plugins**. Open the Zotero page again. | The **Search component** row says ZotLit Resource Pack is not installed. A search for `流域` in the Library View finds nothing, and says to install ZotLit Resource Pack. The Sidebar keeps the formatted reference with no banner, and the **Pandoc engine** row stays **Ready**. |
| Copy `apps/resources/dist-dev` back to `.obsidian/plugins/zotlit-resources` and select **Reload plugins** in **Settings → Community plugins** (or install the pack from the community plugin browser when it is listed there). | The **Search component** row says **Ready** again. A search for `流域` finds `长江流域的城市化研究`. |
| Uninstall ZotLit Pandoc Pack in **Settings → Community plugins**. Open the Citations page again. | The **Pandoc engine** row says ZotLit Pandoc Pack is not installed. The Sidebar shows the plain list and the banner **Format these references**, which asks you to install ZotLit Pandoc Pack. The **Search component** row stays **Ready**, and `流域` finds `长江流域的城市化研究`. |
| Copy `apps/pandoc-pack/dist-dev` back to `.obsidian/plugins/zotlit-pandoc` and select **Reload plugins** (or install the pack from the community plugin browser when it is listed there). | The **Pandoc engine** row says **Ready** again. The banner goes and the reference is formatted. |
| With the **Pandoc engine** row open, change `"compat":1` on line 1 of the Pandoc Pack file to `"compat":2`, and run the console lines. | The open row changes to "too new", and asks you to update ZotLit. Its button opens the page of ZotLit. The Sidebar shows the warning banner **The Pandoc engine is unavailable** with the same sentence. The **Search component** row stays **Ready**. |
| Change the value to `"compat":0` and run the console lines. | The open row changes to "too old", and asks you to update ZotLit Pandoc Pack. Its button opens the page of ZotLit Pandoc Pack. |
| Restore `"compat":1`, change one letter in the long line after the index of the Pandoc Pack file (its only entry, `pandoc-engine`), and run the console lines. | The **Pandoc engine** row says that ZotLit Pandoc Pack is damaged. The **Search component** row stays **Ready**: its entry is in the other pack. |
| Restore the Pandoc Pack file. In the Resource Pack file, change the first letter of the long line of the `search-tokenizer-<os>-<arch>` entry for this computer (line 1 states the order of the entries), and run the console lines. Search the Library View for `流域`. | The **Search component** row says that ZotLit Resource Pack is damaged. `流域` finds nothing, and the Library View says that the pack is damaged. The **Pandoc engine** row stays **Ready**, and the Sidebar keeps the formatted reference. |
| Restore that letter and run the console lines: the same version, repaired. Search for `流域`. | The **Search component** row says **Ready**. `流域` finds `长江流域的城市化研究`, with no restart. |
| Restore the two pack files (run the builds and the console lines). Run **ZotLit: Export note with citations** as HTML. | The two rows say **Ready**. The export completes: the engine started from the restored Pandoc Pack. |
| Turn another community plugin off and on. | The rows, the Sidebar and the search stay as they are. |
| Edit the Pandoc Pack file to `"compat":2` and do not run the console lines. | The open rows keep their status. Close and open the settings page: the **Pandoc engine** row then shows "too new". |

## The notice

The notice has the title **Check ZotLit Resource Pack** or **Check ZotLit
Pandoc Pack**, for the pack that does not give the binary. It has the sentence
of that pack's state and the button **Open in Community plugins**. It stays
until you close it. It shows when a feature needs a binary that its pack does
not give. A render of citations or references (this page in reading view, the
**References** Sidebar, a Template Workbench preview) needs ZotLit Pandoc
Pack. A search on desktop needs ZotLit Resource Pack.

| Action | Expected result |
| --- | --- |
| Clear the notice records (console lines above). Uninstall ZotLit Pandoc Pack and keep ZotLit Resource Pack. Open this page with the **References** Sidebar. | One notice, **Check ZotLit Pandoc Pack**, says that ZotLit Pandoc Pack is not installed. Its button opens the page of ZotLit Pandoc Pack (`obsidian://show-plugin?id=zotlit-pandoc`). |
| Close the notice. Open another note with citations, and restart Obsidian. Open this page again. | No second notice for this state, in this session or the next one. |
| Also uninstall ZotLit Resource Pack. Search the Library View for `流域`, then search again. | One notice, **Check ZotLit Resource Pack**, says that ZotLit Resource Pack is not installed. Its button opens the page of ZotLit Resource Pack (`obsidian://show-plugin?id=zotlit-resources`). The second search shows no second notice. |
| Start Obsidian with no pack and with no note open, and do not search. | No notice. |
| With no ZotLit Pandoc Pack, run **ZotLit: Export note with citations**. | The export shows its own notice each time. It adds no second notice. |
| Clear the records. With no pack and with all panes closed, search the Library View for `Hensher`, then for `流域`. | `Hensher` shows the notice of ZotLit Resource Pack once. `流域` shows no second notice. |
| Install the two packs. Make the Pandoc Pack "too new" (`"compat":2` on line 1 of its file, then the console lines) and open the **References** Sidebar. Then do the same to the Resource Pack file and search for `流域`. | For each pack, one new notice says that the pack is too new and asks you to update ZotLit. Its button opens the page of ZotLit (`obsidian://show-plugin?id=zotlit`). |
| Make each pack "too old" (`"compat":0`), then damaged (one letter changed in the long line of its entry). Each time, do a render for the Pandoc Pack and a search for `流域` for the Resource Pack. | One new notice for each pack and state, with the sentence of that state. Each button opens the page of the pack that the notice names. |
| With the two packs ready, search for `流域` and open the **References** Sidebar. | No notice. |

The desktop check `pnpm e2e --project=desktop src/query-cli.e2e.ts -t 'during the session'`
runs the update to a pack that is too new, the uninstall, the install of a
damaged pack and its repair with the same version, with the row open, the row's button for ZotLit's page, the search
in each state, and one notice for each state. The unit suites
`pack-binary.test.ts`, `pack-notice.test.ts` and `pack-row.test.ts` in
`packages/plugin-services/src/obsidian/managed-binary/`,
`packages/plugin-services/src/obsidian/item-lookup/service.test.ts` and
`apps/obsidian/src/services/citations/render-cache.test.ts` cover each state.
