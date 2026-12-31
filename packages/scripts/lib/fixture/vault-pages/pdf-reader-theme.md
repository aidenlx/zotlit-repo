---
title: PDF reader theme
---
# PDF reader theme

These checks need the ZotLit PDF reader to take over PDFs. Go to **Settings →
ZotLit Reader → Reader** and turn on **Open all PDFs**, then open
this note again.

`pdf-reader-theme.pdf` has one page: a dark blue rectangle, a black letter
"H", a red picture at the right and a text field that says "Field text". Open
it in the reader view, or look at the embed below. **Adapt to theme** is in the
display menu of the reader toolbar and in **More options** of the reader view.

| Action | Expected result |
| --- | --- |
| In a new vault, before you use **Adapt to theme**, open the PDF in the dark theme. | The page is dark, and **Adapt to theme** has a check mark. The ground behind the page is darker than the page, and the toolbar and the sidebar are lighter than it. |
| Change to the light theme, still before you use **Adapt to theme**. | The page turns white at once, and the check mark goes away. |
| Before you use **Adapt to theme**, move the PDF to a new window, then change the theme there and back. | The page in the new window follows each change at once. |
| In the light theme, with **Adapt to theme** off, look at the page. | The page is white. The rectangle is dark blue, the "H" is black and the picture is red. |
| In the light theme, turn **Adapt to theme** on. | The page takes the background colour of the theme. With the default light theme it stays white, and no colour on the page changes. The menu entry shows a check mark. |
| Change to the dark theme while **Adapt to theme** is on. | The page changes without a reload. It takes the dark background colour of the theme. The "H" turns white and the rectangle turns light blue. The picture stays the same red. The text field shows light text on a dark field. |
| Open the sidebar and look at the page thumbnail in the dark theme. | The thumbnail shows the same dark page as the view. |
| Change back to the light theme. | The page is light again, with its first colours. |
| With **Adapt to theme** on, open another tab in front of the PDF, change the theme, then go back to the PDF tab. | The PDF shows the colours of the new theme at once, with no scroll. |
| In the dark theme, turn **Adapt to theme** off. | The page is white with its first colours, as in the light theme. It is still white after you reload Obsidian and open the PDF again. |
| With **Adapt to theme** on, close the PDF and open it again. | **Adapt to theme** is still on, and the page opens in the colours of the theme. |
| In the light theme, with **Adapt to theme** on, turn on a CSS snippet with `body { --pdf-page-background: #f4ecd8; }`. | The page turns sepia. The "H" stays black and the rectangle stays dark blue. |

The desktop check, `pnpm e2e --project=desktop src/reader.e2e.ts -t E-13`,
covers the theme before the first choice, the option off and on, the
option kept off in the dark theme after a reload, the change to the dark theme and back, the
background tab, the option kept for the next reader, and each change of the
theme and of a CSS snippet in the main window and in a pop-out window, on
`chrome.pdf` in ZotLit Reader alone. The colours in the table stay manual.
`persist.test.ts` in `packages/pdf-reader/src/core/persist/` checks that the
option is kept after a reopen, and `settings.test.ts` that a choice holds in
both themes. The sepia of the snippet row stays manual.

## Embed

![[pdf-reader-theme.pdf]]
