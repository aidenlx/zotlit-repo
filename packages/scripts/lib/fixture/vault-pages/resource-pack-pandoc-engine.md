---
title: Pandoc engine from the Pandoc Pack
---
# Pandoc engine from the Pandoc Pack

Use this page in the Fixture Vault (`docs/fixture.md` → **Use the Fixture
Vault**), opened with `obsidian-vault.ts open`. That builds and installs the
ZotLit Pandoc Pack, a plugin for desktop only, and leaves it turned off, the
state the pack works in. The **Pandoc engine** row is in **Settings → ZotLit →
Citations**, under **Formatting**.

Choice models are estimated in [@Hensher2011].

The row reads the pack each time it is shown: close and open the Citations page
after each change of the pack. A render or an export reads the pack when it
first asks for the engine. To change the pack file, edit
`.obsidian/plugins/zotlit-pandoc/main.js` in the vault folder; to restore
it, run the build and open the vault again. To remove the pack, uninstall it
in **Settings → Community plugins**. Run commands A and B of the page
`resource-pack-search-tokenizer.md` from `apps/pandoc-pack`, which has
`@zotlit/resource-pack`, with the path of the Pandoc Pack file as `<pack>`.
The page `resource-pack-session.md` has the cases in which Obsidian installs,
updates or uninstalls the pack while it runs, and the notice.

## The row

| Action | Expected result |
| --- | --- |
| Open **Settings → ZotLit → Citations** with the pack installed and turned off. | The row says **Ready, from ZotLit Pandoc Pack** and the pack's version. It has one button, **Open in Community plugins**, which opens the page of ZotLit Pandoc Pack (`obsidian://show-plugin?id=zotlit-pandoc`). |
| Read the row's description. | It says that ZotLit Pandoc Pack redistributes Pandoc under the GNU General Public License, version 2 or later. The link **Pandoc source code** goes to `https://github.com/jgm/pandoc`. |
| Remove the pack, then open the row. | The row says ZotLit Pandoc Pack is not installed, with the button **Install** and the size of the download. |
| Select **Install**. | Obsidian downloads the pack and the row says **Ready**. The version of a development build has no release: use the console change of the page `resource-pack-session.md` to install the build folder. |
| In the pack file, change `"compat":1` on line 1 to `"compat":0`. Open the row. | The row says the installed pack is too old, with the button **Update**. |
| Change the value to `"compat":2`. Open the row. | The row says the installed pack is too new and asks you to update ZotLit. **Open in Community plugins** opens the page of ZotLit (`obsidian://show-plugin?id=zotlit`). |
| Restore `"compat":1`, then change one letter in the last long line of the file. Open the row. | The row says ZotLit Pandoc Pack is damaged, with the button **Install again**. |
| Write a pack that has no `pandoc-engine` entry (command B on the page `resource-pack-search-tokenizer.md`). Open the row. | The row says the installed pack is too old, with the button **Update**. |
| Write a pack whose `pandoc-engine` entry holds other bytes than the binary ZotLit accepts (command A on that page, with `pandoc-engine` as the entry), at the version that ZotLit accepts: the `version` of `pandoc-engine` under `packEntries` in `apps/pandoc-pack/package.json`. Open the row. | The row says ZotLit Pandoc Pack is damaged, with the button **Install again**. |
| Write the same pack at version `99.0`. Open the row. | The row says the installed pack is too new and asks you to update ZotLit. |

## The export, with the network off

| Action | Expected result |
| --- | --- |
| With the pack installed, turn the network off. Open this page and run **ZotLit: Export note with citations**. Choose **HTML** and select **Export**. | The completion notice names `resource-pack-pandoc-engine.html` and the style. The file is next to this page and holds the formatted citation of Hensher 2011. Nothing is downloaded. |
| With no pack, run **ZotLit: Export note with citations**. | No dialog opens. The notice "The built-in export needs ZotLit Pandoc Pack." says that ZotLit Pandoc Pack is not installed. Its button **Install** installs the pack, and the next export runs. |
| With a pack that is too old, too new or damaged, and not yet read in this session, run the export and select **Export**. | The dialog opens. After **Export**, the notice names ZotLit Pandoc Pack and gives the sentence of that state, the same as on the row. A second run gives the notice with no dialog. |
| With a pack that is too new, select **Open in Community plugins** in that notice. | Obsidian opens the page of ZotLit (`obsidian://show-plugin?id=zotlit`), the plugin to update. For the other states the button installs the pack. |

## References and the Template Workbench preview

| Action | Expected result |
| --- | --- |
| With the pack installed, open the **References** Sidebar on this page. | The list holds the formatted reference of Hensher 2011. No banner shows. |
| With no pack, open the **References** Sidebar on this page. | The list is the plain list. The banner **Format these references** asks you to install ZotLit Pandoc Pack. Its button **Install** installs the pack, and the list is formatted. |
| Close the banner with its close button. Open another note, then this page again. | The banner stays closed until Obsidian restarts. |
| With a pack that is too old, too new or damaged, read the page in reading view, then look at the **References** Sidebar. | The warning banner **The Pandoc engine is unavailable** gives the sentence of that state. **Open settings** shows the **Pandoc engine** row. |
| With no pack, open a Literature Note template in the Template Workbench with a citation in its preview. | The citation stays as written. The hint asks you to install ZotLit Pandoc Pack. **Open settings** shows the **Pandoc engine** row. |

The desktop checks: `pnpm e2e --project=desktop src/walkthrough.e2e.ts -t 'exports a draft as HTML'`
exports without the pack, then after its install, and
`pnpm e2e --project=desktop src/walkthrough.e2e.ts -t 'Pandoc pack'` covers
the preview hint with no pack and the preview after the pack comes back. The unit suite
`apps/obsidian/src/services/citations/pandoc-export-register.test.ts` covers the
export notice. Each refusal of the pack is in ZotLit's
log under `pandoc` → `engine`, with its reason.
