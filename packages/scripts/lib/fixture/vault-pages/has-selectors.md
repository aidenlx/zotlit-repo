---
title: ":has() selectors"
---
# `:has()` selectors

These checks cover the speed of a page change with ZotLit's styles loaded, and
each surface whose styles changed when ZotLit stopped using costly `:has()`
selectors ([policies/has-selectors.md](https://github.com/aidenlx/zotlit-repo/blob/next/policies/has-selectors.md)).
Each surface must look and behave as before.

## Speed of a page change

Open this note beside `attachments/pdf-reader/chrome.pdf` in the reader, click
into this note, then open the developer console (**View → Toggle Developer
Tools**) and run this snippet. It times 40 inserts of an element into the
active note, each followed by a layout, with ZotLit's stylesheets off and on,
first as they are and then with a rule like those that some themes add. After
each switch it first makes 5 inserts that it does not time, because the first
layout after a switch restyles the whole page.

```js
(() => {
  const sheets = [...document.querySelectorAll("style")].filter((el) =>
    /\.zt\\:|\.zpr-root/.test(el.textContent ?? ""),
  );
  const target = document.querySelector(".workspace-leaf.mod-active .view-content");
  const insert = () => {
    const el = document.createElement("span");
    target.append(el);
    document.body.offsetHeight;
    el.remove();
    document.body.offsetHeight;
  };
  const time = () => {
    for (let i = 0; i < 5; i++) insert();
    const start = performance.now();
    for (let i = 0; i < 40; i++) insert();
    return +((performance.now() - start) / 40).toFixed(3);
  };
  const run = () => {
    sheets.forEach((el) => (el.sheet.disabled = true));
    const off = time();
    sheets.forEach((el) => (el.sheet.disabled = false));
    const on = time();
    return { on, off, ratio: +(on / off).toFixed(2) };
  };
  const plain = run();
  const theme = document.createElement("style");
  theme.textContent =
    "body:has(.zt-probe-flag) .view-header-title{order:0}.zt-probe-group:has(.zt-probe-flag) *{order:0}";
  document.head.append(theme);
  const withTheme = run();
  theme.remove();
  return { sheets: sheets.length, plain, withTheme };
})()
```

| Case | Expected result |
| --- | --- |
| `sheets` | 2 with ZotLit and ZotLit Reader on. |
| `plain.ratio` | At most 1.5. Before the fix it measured about 8. |
| `withTheme.ratio` | At most 1.5. Before the fix it measured about 300, about 20 ms for each insert. |

## Checkboxes and radio buttons in the reader

Go to **Settings → ZotLit Reader → Reader** and turn on **Open all PDFs**. Then
open `attachments/pdf-reader/checkboxes.pdf`.

| Action | Expected result |
| --- | --- |
| Look at the page. | **Agree** shows a check mark. **Notify** shows an empty box. In **Format**, **A** is an empty box and **B** has a filled square. |
| Click the **Notify** box, then click it again. | The check mark appears, then goes. |
| Click the **Agree** box. | Its check mark goes. |
| Click **A**. | **A** has the filled square, and **B** is empty. |
| Press Tab until a box has the focus, then press Space. | The box changes as it does on a click. |

## Edit button of an Annotation card

Run these checks in the Paired Run of `pnpm fixture open`, where Zotero runs.
Without Zotero the Annotation View is read only, and a comment does not open.
Open the **Zotero library** view. On the card of *Ten Simple Rules for Better
Figures*, select **Open in the annotation view**. Then click a card to select
it: the pencil button shows only on the selected card.

| Action | Expected result |
| --- | --- |
| Point at the quote of the selected card. | A pencil button shows at the end of the quote. |
| Move the pointer away. Press Tab until a control of a card, not its comment, has the focus ring. | The pencil button of that card shows. |
| Click into the comment of the card and type. | The pencil button stays hidden. |

## Invalid Match expressions

Open `templates/zotlit-profile.books.md` and run **Open template workbench**.
The Workbench opens in a window of its own. Select **Choose item** and choose
an item, such as *Ten Simple Rules for Better Figures*: the Workbench checks
the Match rules only against a chosen item, so it shows no error before. In the **Match** rules, select **Add condition**,
then the code button **Edit as expression** on the new row, and type `(`. The
editor closes the bracket, so the box shows `()`. Then open
`query-files/Filter case.zotquery` and select **Filter**. Its rows are typed
conditions with a text box, so first select the code button **Edit as
expression** on a row, then type `(` at the end of its expression.

| Action | Expected result |
| --- | --- |
| Look at the row in the Template Workbench. | The row has a red ring, and the expression box has a red border. |
| Point at the expression box while it does not have the focus. | The border stays red. |
| Replace `()` with `title.icontains("ten")`. | The ring and the red border go. Pointing at the box shows the hover border. |
| Look at the row in the query filter. Then press Backspace. | The row has a red outline. Backspace deletes `()`, and the outline goes. |

## Library View card

Open the **Zotero library** view in the right sidebar, so that it is narrower
than 56rem (896 pixels).

| Action | Expected result |
| --- | --- |
| Select an item. | The card opens below the list, and the view is at least 36rem (576 pixels) high, or as high as the sidebar. |
| Close the card. | The view is at least 20rem (320 pixels) high again, or as high as the sidebar. |

## Citation popover status

This link names an Attachment and an Annotation that are not in the library:
[p. 1](zotero://open/library/items/ZZZZ9999?annotation=ZZZZ8888&page=1).

| Action | Expected result |
| --- | --- |
| In Reading view, point at the link above. | The popover shows only "Annotation not found.", and is as wide as that line. |

The bundle check, `pnpm check:bundle`, fails a built stylesheet with a costly
`:has()` shape and measures the speed of an insert with each stylesheet on and
off. The lint rules `zotlit-css/no-ancestor-has-variant` and
`zotlit-css/no-open-has-argument` report such a class in the source.
