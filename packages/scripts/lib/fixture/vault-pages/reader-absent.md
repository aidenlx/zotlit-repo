---
title: ZotLit without ZotLit Reader
---
# ZotLit without ZotLit Reader

Use this page in the Fixture Vault (`docs/fixture.md` → **Use the Fixture
Vault**). ZotLit opens PDFs in ZotLit Reader when it is on. Without it, ZotLit
opens them in Obsidian's own PDF view and tells you once how to get the
annotation tools.

Each row says whether ZotLit Reader is on, off or removed; set that in
**Settings → Community plugins** first. To see the notice again,
run `app.saveLocalStorage("zotlit-reader-fallback-notices", null)` in the
developer console.

| Action | Expected result |
| --- | --- |
| Open **Settings → ZotLit → Reader** with ZotLit Reader on. | The first row, **ZotLit Reader**, says it is connected and has no button. |
| Turn ZotLit Reader off, then open **Settings → ZotLit → Reader**. | The row asks you to turn on ZotLit Reader. Select **Turn on**: ZotLit Reader turns on, the row says it is connected, and the button goes away. ZotLit Reader is still on after you reload Obsidian. |
| Remove ZotLit Reader, with BRAT installed and on, then open **Settings → ZotLit → Reader**. | The row asks you to install ZotLit Reader. **Install** opens BRAT's dialog to add a plugin, with `aidenlx/zotlit-reader` filled in. Select **Add plugin** there: BRAT installs ZotLit Reader, turns it on and shows its own settings. Open **Settings → ZotLit → Reader** again: the row says it is connected. |
| Remove ZotLit Reader, with BRAT not installed or turned off. Select **Install** in the row, in the notice after **Open PDF**, on an image card of the Annotation View, and in the ZotLit Reader step of the Welcome View. | Each opens the docs page **Read PDFs in ZotLit Reader** in the browser, at the steps to install it with BRAT. |
| Leave that row open, turn BRAT on, then select **Install** again. | BRAT's dialog opens, with `aidenlx/zotlit-reader` filled in. |
| With a ZotLit Reader that is too old for this ZotLit, and BRAT on, open **Settings → ZotLit → Reader**. | The row says the two versions do not work together and asks you to update ZotLit Reader. **Update** opens BRAT's dialog with `aidenlx/zotlit-reader` filled in. Select **Add plugin** there: BRAT installs the newest ZotLit Reader again and reloads it, also when BRAT already had it in its list. With BRAT off, **Update** opens the docs page. |
| With a ZotLit Reader that is too new for this ZotLit, open **Settings → ZotLit → Reader**. | The row asks you to update ZotLit. **Update** opens ZotLit's page in the community plugin browser. |
| With ZotLit Reader off, select **Open PDF** on the Rougier paper in the Library View. | The PDF opens in Obsidian's own PDF view. One notice says the PDF opened in Obsidian's PDF view, with a **Turn on** button. No error shows in the developer console. Select **Turn on**: ZotLit Reader turns on, and the next **Open PDF** opens the PDF in it. |
| Turn ZotLit Reader off, then select **Open PDF** again. | The PDF opens in Obsidian's PDF view, and no notice shows. |
| Open the Annotation View and click the page chip of the image Annotation on page 2 of the Rougier paper (`attachments/rougier-2014.pdf`). | The PDF opens in Obsidian's PDF view on page 2. |
| With ZotLit Reader on, open that Annotation, then turn ZotLit Reader off with the tab open. Click the page chip again. | ZotLit logs no error. The PDF opens in Obsidian's PDF view on page 2, and the notice shows if it did not show for "turned off" before. |
| Open the Welcome View (**Welcome & help**) with ZotLit Reader off. | The setup steps end with **ZotLit Reader**, which says to turn it on and has a **Turn on** button. Select **Turn on**: ZotLit Reader turns on, and the step is done and says **Connected**. |
| With ZotLit Reader off, show an image Annotation that has no picture yet in the Annotation View. | The card says that the image needs ZotLit Reader and has a **Turn on** button. Select it: ZotLit Reader turns on, and the card shows the image. |
| With that card in view and ZotLit Reader off, uninstall ZotLit Reader in **Settings → Community plugins**. | The button of the card changes from **Turn on** to **Install**. |
| Replace the text of `main.js` of ZotLit Reader with `throw new Error("broken")` while it is off, then select **Turn on**. | Obsidian says that it could not load the plugin. The **Turn on** button stays. |
