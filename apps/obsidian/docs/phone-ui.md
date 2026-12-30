# A view on a phone: gestures, history and sheets

This reference records how Obsidian on a phone shares touch input with a view, how a view adds steps to the Back button, and how Bases fits its toolbar on a phone. Use it before you add a drag, a swipe, a level of navigation, a header button or a toolbar to a view that runs on a phone.

## Scope and re-verification

The facts were read from Obsidian **1.16.2** (`node_modules/.ob-rev-1.16.2/app.js`) and measured on a Pixel 7a (Android, 411×914 CSS px) on 2026-12-30, with touches through `/obsidian-debug-mobile`. Facts marked **(read)** come from the source alone.

Minified names change in every release. Search by the anchors below.

| Fact                                | Search in `app.js`                                                |
| ----------------------------------- | ----------------------------------------------------------------- |
| Who takes a touch: the gesture gate | `rg -n 'dataset.ignoreSwipe' app.js` (the first match)            |
| Back by a swipe from the left edge  | `rg -n 'attachSwipe' app.js`                                      |
| History of a leaf                   | `rg -n 'recordHistory\(e\)\|getHistoryState\(\)' app.js`          |
| Pull-down action                    | `rg -n 'mobilePullAction' app.js`                                 |
| A menu as a sheet                   | `rg -n 'sheetOnPhone' app.js`                                     |
| Bases toolbar CSS on a phone        | `rg -o '[^}]*\.is-phone[^{]*bases-toolbar[^{]*\{[^}]*\}' app.css` |

## Who takes a touch

Obsidian watches every touch in the workspace. Once a finger moves, it picks an axis and decides between the page and its own gesture:

- **An element marked `data-ignore-swipe`, or with an inline `style.touchAction === "none"`, on the touched node or an ancestor**, keeps the whole touch for the page. Obsidian checks the inline style only, not a class that sets `touch-action`. **(read)**
- **A scroll box under the finger that can still scroll in that direction** keeps the touch. A table scrolled to the right scrolls back first; only at its left edge does the next right swipe go to Obsidian.
- **Otherwise a horizontal swipe** opens a drawer, and **a downward drag** runs the pull-down action (`mobilePullAction`, the command palette by default).
- **A right swipe that starts within 40 px of the left edge**, when the leaf has back history, goes back one step instead of opening the drawer.

Measured on the Pixel:

| Touch                                                                           | Result                                            |
| ------------------------------------------------------------------------------- | ------------------------------------------------- |
| Drag down 300 px on a plain element at the bottom of a view                     | The command palette opens                         |
| The same on an element with `data-ignore-swipe`, or inline `touch-action: none` | Only the page's own handlers run                  |
| Swipe right on a plain element                                                  | The left drawer opens                             |
| Swipe left, then right twice, in the table of a query file or a base            | Scrolls, scrolls back, then opens the left drawer |

So a drag handle of a view, such as the handle of a sheet, takes `data-ignore-swipe` on the handle itself. Its content area, left unmarked, still opens the drawer on a horizontal swipe, as the rest of the workspace does. The Obsidian kit's slider and the selection overlay of the PDF reader already carry the attribute.

## Steps on the Back button

A view can add its own levels (a list, then one item) to the history of its leaf, so that Back leaves the item before it leaves the view:

1. Set `navigation = true` on the view. Obsidian records history only for such a view.
2. Before the view moves to a new level, call `leaf.recordHistory(leaf.getHistoryState())`, with the view's state of the level it leaves. Obsidian's own web viewer does the same. A state equal to the last entry is not recorded again.
3. Restore a level in `setState(state)`. Back calls it with the recorded state.

Measured on the Pixel after two entries:

- The floating navigation bar shows a back arrow, then a forward arrow after a step back.
- The back arrow, the Back button of Android and a right swipe from the left edge each go back one entry and call `setState` with that entry's state.
- While a text field has focus, the first Back only closes the keyboard.

`recordHistory` is missing from the public typings; `packages/obsidian-kit/src/typings/workspace.d.ts` declares it.

## The view header

On a 411 px phone the header of the library view holds the two drawer buttons, the title and its actions: account, sync and the menu. Three more actions squeeze the title to its first letter. Put a new command in the view's menu or in the content of the view, not in the header.

## A toolbar on a phone: the Bases pattern

On a phone, Bases keeps four items in the toolbar of a view: the view switcher, a **Display** button, search and new. CSS hides the filter, sort, group and properties buttons and the result count. **Display** opens a sheet that lists Filter, Sort, Group, Properties and Results, each with its current value, and each row opens a page with a back arrow and a check button. The views switcher opens a sheet of its own. Cards take two columns. The table scrolls sideways and its first column does not stay fixed.

On an iPhone (iPhone SE, 2026-12-31) with the native interface on (`body.has-native-chrome`), the Display sheet is a native iOS half-height sheet with a ✕ in place of the check button. Obsidian moves the menu's DOM into a child web view window for it (`openNativeSheet` and `ev({ title, onClose, header, halfHeight })` in `app.js`), so `document.querySelector('.menu')` in the main page finds nothing. Only Obsidian's own Bases menus, comboboxes and the bookmark dialog use that path, and no public API reaches it: a sheet that ZotLit draws stays in the page and looks like the in-page `.menu.mod-sheet`.

On Android each of these sheets is a plain `Menu`. On a phone, `Menu` shows itself as a sheet (`.menu.mod-sheet`) with a dimmed background and a drag down to close; `setSheetOnPhone(false)` turns that off but is not in the public typings. A popover that ZotLit draws itself stays a popover on a phone. For the pages inside such a menu, read [the Bases toolbar menu reference](bases-toolbar-menu.md).

## Not verified

- iOS: the left-edge swipe and the pull-down action on an iPhone.
- An iPad in portrait or in a narrow window. Below 600 px Obsidian treats an iPad window as a phone.
