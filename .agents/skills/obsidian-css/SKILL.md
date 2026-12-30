---
name: obsidian-css
description: Style the plugin UI with Tailwind utilities and Obsidian's native components. Use when writing or reviewing styled JSX or CSS of the plugin app or a feature package.
---

# Obsidian plugin CSS

Read [the Obsidian kit guide](../../../packages/obsidian-kit/AGENTS.md) → Styles and the `DESIGN.md` it names before you draw a control or write a selector. `pnpm lint:files <paths>` checks the class lists, and each finding names its fix. The PDF reader has its own prefix: read [the PDF reader guide](../../../packages/pdf-reader/AGENTS.md) → Styles.

## Rules the lint does not check

- **A bare native element takes layout utilities only.** Obsidian draws `<button>`, `<select>`, `<textarea>` and most `<input>` types (the script under Scoped preflight lists them), so give them `zt:flex`, `zt:w-full`, `zt:mt-2` and the like. The exception is a control whose whole look comes from the caller's utilities, such as a chip, where the wrapper's button box and `mod-*` variants are what the chip takes back off: build the bare element, and disable `zotlit-css/native-control-layout` on that line with the reason why the wrapper adds nothing.
- **Scope a stylesheet rule under a `zt-` class on ZotLit's own DOM**, and expose a knob as a `--zt-*` property that defaults to an Obsidian variable, so that a user snippet can override ZotLit.
- **Obsidian's stylesheet is unlayered**, so its rule beats a `zt:` utility on the same element and property. Override it from a feature stylesheet.
- **Read Obsidian's semantic variables** (`--background-*`, `--text-*`, `--interactive-*`) and not the `--color-base-*` scale that a theme recolours. Take a z-index from `--layer-*`.
- **A length variable needs its type hint**: `zt:border-(length:--tag-border-width)`, `zt:text-(length:--font-ui-small)`. Without the hint Tailwind reads `border-(…)` and `text-(…)` as a colour.
- **Each `:has()` takes a form from [`:has()` selectors](../../../policies/has-selectors.md)**, which also lists the judgment calls its checks leave to review.
- **A data variant matches presence.** `zt:data-selected:` matches `data-selected="false"` too, so pass `undefined` for an off state.

## Choose the element

1. **React** → the kit component (`DESIGN.md` → Components). **Imperative DOM** (a setting tab, a modal built with the API) → `ButtonComponent`, `ToggleComponent`, `TextComponent`, `DropdownComponent` and the other components of `obsidian`.
2. **A modal whose body can outgrow the window** → `frameDialog`, `dialogFooter` and `footerButton` from `@zotlit/obsidian-kit/dialog-frame.ts`. For a React body, render the footer's buttons with `createPortal(…, footer)` from the same root, so that one tree owns both regions.
3. **A tooltip** → follow [Tooltips](../../../apps/obsidian/policies/tooltips.md).
4. **A Bases-style menu, page or form** → [the Bases toolbar menu reference](../../../apps/obsidian/docs/bases-toolbar-menu.md).
5. **A drag, a swipe, a level of navigation, a header button or a toolbar in a view on a phone** → [the phone UI reference](../../../apps/obsidian/docs/phone-ui.md). Obsidian's drawer swipe and pull-down take a drag from any element that lacks `data-ignore-swipe`.

## Scoped preflight (`.zt-root`)

Add `zt-root` to the container that the view owns (`ItemView.contentEl`, a modal's `contentEl`, a settings pane) before you render into it, not to a node inside the React tree. Inside it, write semantic HTML (`<blockquote>`, `<p>`, `<ul>`, `<h2>`, `<hr>`). Put `zt-native-markdown` on the element that holds Markdown that Obsidian renders, so that the preflight leaves it to Obsidian.

Obsidian's rules for bare elements still apply inside `.zt-root`. To list them for the extracted Obsidian version, run `node packages/scripts/scripts/bare-element-rules.ts [element …]`.

Outside a `.zt-root` there is no preflight: a border-width utility needs `zt:border-solid` as well.

## Scroll boxes in a pane

- The status bar overlays the bottom of the panes under it. A scrolling list clears it with end padding and `scroll-padding-bottom` on its own scroll box.
- On macOS the scrollbar is the native overlay one and is painted as part of the scroll box, so a `mask-image` or `opacity` on the box fades the scrollbar too. Fade an edge with a sticky child of the scrolled content.
- A strip that blends into its pane takes the pane's background: `--background-secondary` in a side dock, and `--background-primary` with a `zt:[.mod-root_&]:` variant.
- A sticky child stops at the inner edge of the scroll box's padding. A negative `top` equal to the padding pins it to the visible edge.

## Safe area and keyboard on a phone

A pane already clears the left and top insets and ends above the keyboard, so inside it only the lower edge needs room, and in landscape the right edge where Obsidian does not clear it. The other values are for an element placed against the window, such as a popover or a child of `body`. Read Obsidian's CSS variables for them, because `env(safe-area-inset-*)` can be 0 in Obsidian for Android.

- **Lower edge** → a variable of [covered-bottom.css](../../../packages/obsidian-kit/src/covered-bottom.css), already less the keyboard: `--zotlit-covered-bottom` for an element that floats over a pane, `--zotlit-view-padding-bottom` for the end padding of a scroll box, and `--zotlit-window-covered-bottom` for an element placed against the window.
- **Other edges** → `--safe-area-inset-top`, `--safe-area-inset-left` and `--safe-area-inset-right`. While the keyboard of an iPhone is open, a round button that closes it covers the lower right corner: `--zotlit-keyboard-button-width` and `--zotlit-keyboard-button-height` are its room.
- **Keyboard in code** → `keyboardHeight(doc)` of `@zotlit/obsidian-kit/keyboard-height.ts`. `innerHeight` keeps its size when the keyboard opens.

While the keyboard is open, `--safe-area-inset-bottom` is as high as the keyboard, so a sum of the two counts it twice. `zotlit-css/no-raw-inset` and `pnpm lint:styles` refuse both raw values outside the module: when no variable fits, add one there.

## Verify

Run `/obsidian-debug` for the build, reload, eval and screenshot loop, with these probes:

- `getComputedStyle(el)` to confirm that a token resolved, and to catch a browser default that leaked (a bare `<blockquote>` outside `.zt-root` with `marginLeft: "40px"`).
- `getBoundingClientRect()` to compare left edges and heights across components.
- `document.body.className` to see which scheme is live. Then change **Settings → Appearance → Base color scheme** and the accent colour.

## Obsidian's variables

`node_modules/.ob-rev-<version>/app.css` holds each variable of Obsidian, its default and each rule that reads it. `/obsidian-asar-extract` writes it, and `OBSIDIAN_RUNTIME_VERSION` in `packages/scripts/lib/obsidian-runtime.ts` is the version that the tests use. The file is one line, so list a family with `rg -o -- '--modal-[\w-]+:[^;}]*' app.css`.
