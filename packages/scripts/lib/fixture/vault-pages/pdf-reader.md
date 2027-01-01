---
title: ZotLit PDF reader
---
# ZotLit PDF reader

These checks open the test PDFs in `attachments/pdf-reader/` in the ZotLit PDF
reader. First go to **Settings → ZotLit Reader → Reader** and turn on **Open
all PDFs**. Then select each link below. Turn the setting off again at the end.

The desktop check, `pnpm e2e --project=desktop src/reader.e2e.ts -t "<case>"`, covers each
table below in ZotLit Reader alone, with its own **Open all PDFs** setting
(`-t R-5`) and the password prompt (`-t E-14`). The theme colours,
a wrong password, **Cancel** and the comparison of the two views stay manual.

## The setting

| Action | Expected result |
| --- | --- |
| With the setting off, open `chrome.pdf` from the file explorer. | It opens in Obsidian's own PDF view, with the toolbar of Obsidian. |
| Turn the setting on, then open `chrome.pdf` from the file explorer again. | It opens in the ZotLit PDF reader: the pages fill the tab, with **Display** at the lower right. |
| Open [[pdf-reader-embeds]]. | Its embeds, its hover preview and its canvas card show the ZotLit PDF reader (see that page). |
| Turn the setting off. | PDFs that you open next open in Obsidian's own PDF view. A ZotLit PDF reader tab that is still open stays as it is. |

## Display

Open [[chrome.pdf]] and select **Display**. The panel stays open while you
choose. On a phone it is a sheet at the lower edge.

| Action | Expected result |
| --- | --- |
| Select **Zoom out** and **Zoom in**, then the percentage between them. | The page changes behind the panel. The percentage goes back to the width of the page. |
| Select **Fit width**, **Whole page** and **Fit height**. | The page fits each, and the choice is marked. |
| Make the pane narrower than 500 pixels. | The panel stands over a bar at the lower edge, and it has no choice of pages. |
| Turn **Adapt to theme** on, then change the theme of Obsidian. | The page follows the theme, and the panel takes the new colors. |
| Close the panel with **Close**, `Escape`, **Display** or a press on the page. | It closes. After `Escape`, the focus is on **Display**. |

## More options of the tab

Open [[chrome.pdf]].

| Action | Expected result |
| --- | --- |
| In **More options** of the tab, select **Fit width**, **Whole page**, **Fit height**, **Two-page (odd)**, **Two-page (even)** and **Single page**. | The pages fit the width, then the whole page, then the height, then show two by two, starting with page 1 and then with page 2, then one by one. |
| In the light theme, select **Adapt to theme** there. | The menu item has a check mark. Open the PDF in another tab: the item is still checked. |

## Context menus and PDF annotations

Open [[chrome.pdf]].

| Action | Expected result |
| --- | --- |
| Select `fox and the` in the line "The fox and the Fox." and right-click it. | The menu shows **Look up “fox and the”** (macOS only), **Copy**, **Copy as quote** and **Copy link to selection**. **Copy as quote** copies `> fox and the`, an empty line and a link with `#page=1&selection=`. |
| Select the link "Go to page three". | The reader goes to page 3. |
| Select the link "Visit the project page". | `https://example.org/paper` opens in your browser. |
| On page 2, select the highlighted sentence. | A popup shows "Check this sentence.", Ada Lovelace and a date. Its copy button copies the sentence, a link with `#page=2&annotation=9R` and the comment. |
| Right-click the highlighted sentence. | The menu shows **Copy annotation** and **Copy link to annotation**. |
| Open [[forms.pdf]]. | The text field after "Reviewer:" shows "Ada Lovelace", and `https://example.org/auto` in the first line is a link. |

## Links into a PDF

Select each link. It lands in the reader tab that shows `navigation.pdf`.

| Link | Expected result |
| --- | --- |
| [[navigation.pdf#page=3]] | Page 3 at its top. |
| [[navigation.pdf#page=4&offset=0,300,0]] | Page 4, scrolled so the point 300 points above its bottom is at the top of the reader. |
| [[navigation.pdf#page=2&selection=2,5,4,10]] | Page 2 with the linked text highlighted. |
| [[navigation.pdf#page=4&annotation=5R&selection=0,0,1,3]] | Page 4 with the note annotation highlighted, and no text highlight. |
| [[navigation.pdf#chapter-six]] | Page 6, at the named destination. |
| [[navigation.pdf#zoom=200]] | The zoom changes to 200% on the same page. |
| [[navigation.pdf#search=line]] | Every `line` in the file is highlighted. |

## Reading position and input

Open [[navigation.pdf]].

| Action | Expected result |
| --- | --- |
| Go to page 5, scroll a little, then close the tab and open the PDF again. | It opens at the same place on page 5, at **Fit width**. |
| Choose **Two-page (odd)** in **More options** of the tab, then open [[chrome.pdf]]. | `navigation.pdf` keeps two pages, and `chrome.pdf` shows one page. |
| Open `navigation.pdf` at page 6, open `chrome.pdf` in the same tab, then go back and forward. | Back shows `navigation.pdf` at page 6. Forward shows `chrome.pdf`. |
| Hold Ctrl or Command and turn the mouse wheel over the text, or pinch on a trackpad. | The zoom changes, and the text under the pointer stays under the pointer. |
| At **Fit width**, press the right and left arrow keys. | The reader turns one page forward and back. At a fixed zoom the arrow keys do not turn the page. |

## Rendering and theme

| Action | Expected result |
| --- | --- |
| Open [[standard-fonts.pdf]]. | Each of the 14 lines shows in its own standard font. |
| Open [[jbig2.pdf]] and [[jpx.pdf]]. | A black square, and a mid-grey square. |
| Open [[password.pdf]]. | The reader asks for a password. `wrong` shows "Wrong password. Try again.". `zotlit` opens the empty page. **Cancel** shows that the PDF stays closed. |
| In the light theme, open [[pdf-reader-theme.pdf]], turn on **Adapt to theme** in **More options** of the tab, then switch Obsidian to the dark theme. | The area around the page uses the dark theme colors. The page turns dark with light text, and the red picture keeps its color. [[pdf-reader-theme]] has every theme case. |
| Turn the setting off and open `excerpt-rendering.pdf` from the file explorer. Turn the setting on and open it again in a new tab. | The first tab is Obsidian's own PDF view and the second is the ZotLit PDF reader. Both show the same pages with the same text. |
