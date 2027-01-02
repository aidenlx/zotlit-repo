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
| Turn the setting on, then open `chrome.pdf` from the file explorer again. | It opens in the ZotLit PDF reader: the pages fill the tab, with **Show PDF sidebar** beside the header arrows, **Search**, **Display** and the page number at the lower right and a line at the right edge. |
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

## Pages and contents

Open [[chrome.pdf]] in a tab that is about 1000 pixels wide.

| Action | Expected result |
| --- | --- |
| Select **Show PDF sidebar** beside the arrows of the header. | **Pages** opens beside the paper, and the line that you read stays where it is. Three pictures show, labelled `i`, `1` and `2`. |
| Right-click the second picture and select **Copy link to page 2**. | The clipboard holds `[[chrome.pdf#page=2\|chrome, page 2]]`. |
| Select the third picture. | The reader goes to page 3, and the picture has the frame of the current page and a **⋯** button below it. |
| Select **Contents**. | The list shows Introduction `i`, Methods `1`, Sampling `2` and Project site. **Sampling** is marked, because page 3 shows it. |
| Type `sam` in **Search contents**, then press Escape two times. | Methods and Sampling show, with `Sam` marked. The first Escape clears the search, and the second one goes back to the paper. The sidebar stays open. |
| Drag the edge of the sidebar to the left and to the right. Press Escape in the middle of a drag. | It stops at 200 pixels and at half the width of the reader. Escape gives back the width from before the drag. |
| Select **Unpin**, then select **Introduction**. | The sidebar moves over the paper, and the paper takes the whole width. The reader goes to page 1 and the sidebar closes. |
| Open the sidebar, select **Pin to side**, close the tab and open the PDF again. | The sidebar is open, with the same tab and the same width. |
| With the sidebar pinned, make the tab narrower than 500 pixels. | The sidebar goes, and **Browse** stands at the left of the bar below. It opens the list in a sheet over the lower half of the tab. Pull the sheet down: it closes. |
| Make the tab wide again. | The pinned sidebar is back. |
| Turn off **Settings → Appearance → Show tab title bar**. | **Show PDF sidebar** stands at the corner of the paper. |

## The page and the progress

Open [[chrome.pdf]]. Its pages have the labels `i`, `1` and `2`, and its
outline has the chapters Introduction and Methods.

| Action | Expected result |
| --- | --- |
| Look at the lower right corner, then scroll. | A card shows `i`. While you scroll it also shows the page of the file, such as `1 (2 / 3)`, and a second later only the label. |
| Look at the right edge. | The line shows how much of the PDF you see, with a dash at the start of each chapter. The scrollbar is gone. |
| Drag the line down to its end. | The pages follow the pointer, the name of the chapter stands beside it, and the last page shows. |
| Select the page card. | A panel opens with the focus in the page number. It shows the chapter and the page of the file. |
| Type `1` and press Enter. | The reader goes to the second page, label `1`, and the panel closes. |
| Select the card again, type `99` and press Enter. | The panel says "There is no page 99" and stays open. The page does not change. |
| Select **Previous page** and **Next page** in the panel, then **Link to this page**. | The page changes and the panel stays open. The menu copies a link with `#page=`. |
| Make the pane narrower than 500 pixels. | The page stands in the bar below the pages. Select it: the page number, **Go** and **Close** take the bar. |
| Open the PDF on a phone or a tablet. | The line lies below the pages with the page number before it. Drag it with a finger, or select the page number. A tap on the line goes to that place. A tap just above the line is for the page under it. |

## Search

Open [[chrome.pdf]] and select the reader.

| Action | Expected result |
| --- | --- |
| Press `Ctrl+F` (Windows, Linux) or `Command+F` (macOS) and type `page`. | The list has the groups Introduction with 2 matches and Methods with 3. The paper does not move. |
| Select the first match in Methods, then press `F3`. | Page 2 shows with the match highlighted. The list folds, and the search stays open with `3 of 5`, then `4 of 5`. Select the field: the list opens at the current match. |
| Search for `fox`, then press `Enter`, `F3`, `Shift+F3`, `Ctrl+G` or `Command+G`, `Ctrl+Shift+G` or `Command+Shift+G`, `Enter` and `Shift+Enter`. | `4 matches`, then the current match goes 1, 2, 1, 2, 1, 2, 1. |
| In **Search options**, turn on **Whole words**, then **Match case**. | `3 matches`, then `2 matches`. |
| Turn both off and search for `zebra`. | The search shows `No matches`. |
| Search for `highlighted two`. | `1 match`. The search says that no text has the exact phrase, and shows the sentence on page 2 that contains both words. |
| Search for `cafe`, then turn on **Match diacritics**. | `2 matches`, then `1 match`. |
| Press Escape, then `Ctrl+F` or `Command+F`, and clear the field. | The search closes and the highlights go. The list then shows the recent searches of this PDF. |
| Make the pane narrow and search for `page`. Select a match, then the field. | The field stands in the bar at the lower edge, with the list over it. The match folds the list and leaves the steps in the bar. The field opens the list again. |
| Open [[navigation.pdf]] and search for `e`. | The search shows `More than 1,000 matches`, and **Match diacritics** is still on. |
| Open [[attachments/selection-links/mock-form.pdf\|mock-form.pdf]], which writes 表单, and search for `表單`. | The search shows `29 matches`. |
| Open [[attachments/selection-links/sakimas-song.pdf\|sakimas-song.pdf]], search for `a row of trees. When Sakima was three` and press `Enter`. | `1 of 1`. The end of page 2 and the start of page 3 are highlighted. |
| Open [[attachments/rougier-2014.pdf\|rougier-2014.pdf]], search for `do not expect the reader to guess` and press `Enter`. The notes at the foot of page 1 stand between the two parts of the sentence. | `1 of 1`. The end of the text of page 1 and the start of page 2 are highlighted. |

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
| [[navigation.pdf#search=line]] | The search opens with `line`, and every match is highlighted. |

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
