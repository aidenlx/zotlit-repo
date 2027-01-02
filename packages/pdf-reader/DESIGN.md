---
version: alpha
name: ZotLit Reader
omitted:
  - section: colors
    reason: The user's Obsidian theme sets every color. src/core/styles/index.css gives each role to an Obsidian variable.
  - section: typography
    reason: Obsidian's interface font and UI scale set the type, mapped in src/core/styles/index.css.
  - section: rounded
    reason: The radii are Obsidian's variables, mapped in src/core/styles/index.css.
  - section: spacing
    reason: Tailwind's scale equals Obsidian's 4px grid.
  - section: components
    reason: The parts are in src/core/chrome, and the shared headless ones in packages/ui.
---

# ZotLit Reader

This file is the design source of the reader's chrome: all that the reader
draws around and over the pages of a PDF. The UI of the ZotLit plugin has its
own source, `packages/obsidian-kit/DESIGN.md`. The two plugins ship separate
stylesheets with separate class prefixes, `zpr:` here and `zt:` there, so
they share parts without a class and never a styled component.

Each section ends with what holds its rules. "Planned with" names the pull
request that adds a check or a module that does not exist yet. Until it
merges, review holds the rule. The pop-ups in `src/core/` are older than this
file. Write new chrome by these rules, and replace old chrome
instead of extending it.

## Overview

The paper is what the reader shows. With nothing selected, only a few
controls stand beside it. The actions on a passage appear after the user
selects it. The reader looks like a part of Obsidian, works with a finger and
with a mouse, and does the same things on each.

## Layers

Find the row that describes the new code. A new control is often in more than
one row: what it opens and closes goes to the shell machine, its arithmetic to
a pure function, its keys and ARIA to a headless part, and its look to the
skin.

| Layer          | What it holds                                                                                                                   | Where                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Engine         | PDF.js, the pages, text selection, search, and the zoom gesture                                                                 | `src/core/engine`, `viewer`, `document`, `input`, `selection` and `find`                |
| Shell machine  | What is open, and what each press, key and outside event does to it: one state record and one transition function for all forms | `src/core/shell/`, with its TLA+ model in `models/`                                     |
| Headless logic | Pure functions with no DOM and no Preact, such as a place, a progress value or a drag                                           | `src/core/shell/` when only the reader needs it, `packages/ui` when ZotLit needs it too |
| Headless parts | Structure, ARIA, keys and pointer, with no class and no text                                                                    | `packages/ui`                                                                           |
| Skin           | Classes, icons and text over a native element or a headless part                                                                | `src/core/chrome/`                                                                      |
| Host interface | What only the host can do, such as menus, links, the pop-over, the covered lower edge and the step of Back                      | `ReaderHost` in `src/core/host.ts`, with the Obsidian side in `src/obsidian/`           |
| Contract       | What another plugin adds to the reader                                                                                          | `packages/reader-api`                                                                   |

- A view draws the state and sends events. A decision about what closes what
  belongs to the shell machine, so that each form gets the same answer.
- The form is a field of the state. A change of form keeps what is open.
- State lives in the atoms of `src/core/state/`.

**Held by:** `no-restricted-imports` in `oxlint.config.ts` for the imports of
the core and its state stores; `pnpm lint:program` for the host-free zone;
`zotlit-reader/zpr-prefix` and `pnpm check:bundle` for the class prefix; the
Reader build, which refuses a class merger, so join classes with `cx`; the
model `ReaderShell` and `scripts/replay-reader-shell.ts`, which walks the whole
model with the machine, for what closes what (`.github/workflows/models.yml`).

## Who draws what

**The reader draws the shell:** the rail, the bottom bar, the sidebar, the
frame and the place of a card or a panel. It also owns the order in which
Escape and Back close things, the focus, the density and the safe areas.

**An extension gives two kinds of things:**

1. Data that the reader draws: tools, commands, view actions, display
   settings, actions on a selection, a message, a line that needs the user, and
   search results.
2. Content nodes: the body of a card, of a sidebar tab or of a tool panel.
   The extension draws inside the node, and the reader frames it.

It gives each of them with `PdfReader.contribute`, and a view of the reader
reads them from `contributedAtom`. These lifecycle rules apply to both:

1. The reader creates the container in its own `ownerDocument`. The extension
   fills it in `mount(container, frame)`, and the reader calls `unmount` before
   it removes the container. `frame` tells the form of the reader and whether
   the user can see the node, as values to follow.
2. A contribution returns a handle that replaces its whole value and takes it
   back. A replace, the end of the contribution and a change of document
   supersede the calls that still run: their answers and their rejections are
   dropped. Two calls outlive a replace: `mark`, whose mark the next color goes
   to, and `save`, which nothing supersedes.
3. While a content node holds the focus, the shell neither moves nor remounts
   it. A change of form waits until the user ends the input.
4. When the view moves to another window, the reader unmounts the content
   first and then mounts it in the new document.
5. The reader owns the order of Escape. While a text field of an extension
   has the focus, the field gets the key first.
6. Each contribution names the kinds of view that it appears in. The default
   is the tab view only.
7. When a callback of an extension throws, or a call that rule 2 did not
   supersede rejects, the reader reports the error and removes what that
   extension added. The reader's own chrome stays, and so does what another
   extension drew, also in a page layer with the same name.
8. The reader calls the `save` that `mount` returned once before each unmount.
   When it closes or moves the node, it waits for the save, so that a new mount
   shows the saved words. It waits for one second at most: a write on the device
   takes milliseconds, and after a second the user sees a card that does not
   close. The save goes on without the node. When the reader itself closes, or
   the extension replaces the node, takes it back or ends, there is no time to
   wait: the save starts and the node goes. A view keeps the place
   of the node in the page until `saveAndUnmount` resolves.
9. The shell machine holds the one record of the tool in the hand. The reader
   tells the tool with `held`, and the owner of the tool asks with `putDown`.
10. A card closes the card before it. A message closes nothing: the registry
    keeps it, and the shell shows it when nothing else is open.
11. In one extension an id is unique for its kind, and a second one is refused
    with an error to the caller. Contributions stand by their `order`, then by
    the id of the extension, then in the order in which the extension added
    them, so the order in which two plugins connect changes nothing.

**Held by:** `src/obsidian/contract.test.ts` for the types of the contract, and
`src/core/extensions/contributions.test.ts` for rules 1, 2, 4, 6, 7, 8, 10 and
11; `src/core/chrome/sidebar/list.test.ts` for rule 3 in a sidebar tab;
`src/core/shell/shell.test.ts` for rule 9; and the model `ReaderShell` for the
order of Escape in rule 5. The reader draws no card and no message of an
extension yet. Rule 3
in a card and the keys of a text field in rule 5 are planned with
`feat(annotations): read and write an annotation on one card`, and the wait of a
message comes with the first message that the reader draws. Each pull request
that adds a member to the contract extends the Contract probe.

## Chosen words

1. One model holds the chosen words: `chosenAtom`, of `src/core/state/atoms.ts`.
   Two feeders write it, the selection of the window for a mouse, a pen and the
   keyboard, and the reader's own selection for a finger. The strip, the menus,
   Copy and the extensions read this model, so each of them has the same text.
   Copy and the menus settle a choice that just changed. They take the text that
   the window shows only while a button is down or the page text still loads.
2. The strip comes when the person ends the choice, and it goes while they
   change it. In the wide form it stands off the words and their handles, with
   the room that all colors need: below them for a mouse, above them for a
   finger, then on the other side, then in the nearest free place around them. It
   stands on the words only when the paper has no such place. In the other forms
   its buttons take the row of the bar. The paper moves up by what the bar, or
   the progress line of a touch screen, hides of the words and their handles. A
   handle stands over each control and goes when its words are out of sight.
3. One press on a color makes the mark, and nothing opens. In the other forms
   the colors then stand above the same buttons, and none of these moves. When
   the pane then gets wide, the same colors and buttons stand at the mark. They
   close when the extension that made the mark goes.
4. An extension gives the colors, the mark and the actions. With none, the strip
   has what the reader can do alone: Copy, More and Close. When no mark can be
   made, the strip says why, and offers the one step that helps and Copy. In the
   other forms the reason stands above the row, because it can take some lines.
5. While a tool is in the hand, the words go to the tool and no strip comes.
6. For a part of one sentence the strip also offers the whole sentence, in the
   other forms under More. Where sentences end is only for
   `src/core/selection/sentence.ts` to say, as for a long press.

**Held by:** `src/core/selection/model.test.ts` and `word-steps.test.ts` there
for rules 1 to 4 and 6, `strip-place.test.ts` there for the place, and the model
`ReaderShell` for rule 5.

## Choose a control

Take the first that fits:

1. **An element or a surface that Obsidian styles:** a button, an input, a
   toggle, a dropdown, a search field, a tree, a menu, a pop-over, a dialog,
   the look of a sheet. Give it layout utilities only (margin, width, flex
   and grid placement). Its look is Obsidian's.
2. **Base UI, for behavior that Obsidian lacks:** tabs, a segmented control,
   and arrow keys that move the focus in a tool bar. The skin draws it in
   `src/core/chrome/ui/`. That file alone comes with `import()` when the user
   opens its surface, as `src/core/chrome/display.tsx` does.
3. **A part of our own for the rest:** the split handle, the wedge size
   slider, the progress line, a row of color swatches (its behavior is
   `@zotlit/ui/swatches.ts`), the drag of the tool bar to an edge, a row with
   swipe actions.

- The **wedge size slider** is a part of our own although Obsidian has a
  slider, because its shape shows which end is thick. The number field beside
  it is Obsidian's.
- A bare element inside `.zpr-root` takes Obsidian's look by itself, because
  Obsidian's stylesheet has no layer and wins over the reader's layered
  classes. For the same reason a utility has no effect on a property that
  Obsidian sets on that element, such as the `height` of a button. Set
  `min-height` for a larger target.
- `data-zpr-control` takes Obsidian's look off. Set it only on a button whose
  whole look is ours, such as a color swatch.
- Some looks of Obsidian need a class, such as `clickable-icon` for an icon
  button. Only the wrappers in `src/core/chrome/native/` write them, as
  `packages/obsidian-kit/src/components/obsidian` does for ZotLit. The first
  part that needs another look of Obsidian adds its wrapper there.

**Held by:** `zotlit-reader/class-token`, for what `className`, `cx` and `cva`
get in `src/core/`, and for each string with a `zpr:` class: a class there
starts with `zpr:` or `zpr-`, or is the `pdfViewer` of PDF.js, and a wrapper may
also write a class of Obsidian that `packages/config/oxlint-host-classes.ts`
lists. The rule does not see a constant with no `zpr:` class, or a class that
`classList` sets. The one such class is `mod-themed` on the root, which
Obsidian's own PDF view has too while it adapts to the theme. Review holds the
rest. `oxlint.config.ts` refuses `@base-ui/react` outside
`src/core/chrome/ui/`, and the build of the Reader fails when
`src/core/reader.ts` reaches it through static imports, or when an `import()` in
`src/core/` loads `effect`.

## Colors

- A class names a role of `src/core/styles/index.css`, and each role reads a
  semantic variable of Obsidian: `--background-*`, `--text-*`,
  `--interactive-*`. A class holds no color value.
- The chrome has four surfaces, in this order from back to front: **desk**
  (the ground behind the pages), **paper**, **bar** (the rail and the bottom
  bar) and **pop** (what opens over them). The classes are `zpr:bg-desk`,
  `zpr:bg-paper`, `zpr:bg-bar` and `zpr:bg-pop`. What stands in place of the
  pages, such as the password prompt or the error of a document, takes the
  paper.
- Each surface has one source, a background variable of the theme, so a
  tinted theme keeps its tint. A light theme shows the source as it is. A dark
  theme shows it one step darker or lighter, so that each surface is lighter
  than the one behind it, also when the background is pure black. The steps
  are `--zpr-step-paper`, `--zpr-step-bar` and `--zpr-step-pop`. A theme that
  gives a `--pdf-*` source its own color moves that surface, and can change
  the order.
- `--text-muted` is the faintest role for text that carries information, for
  example for the page number of an outline row. `--text-faint` is for a mark
  that carries none, such as a separator or a placeholder that repeats a
  label.
- What is measured: each informative text of the chrome on each of the four
  surfaces, in the default theme, light and dark. Normal and muted text have a
  contrast of at least 4.5:1 on all four. The error text (`--text-error`)
  stands on the paper and on the bar. In the dark theme it has 4.8:1 and
  4.6:1 there, but 4.3:1 on the pop, so do not put it on the pop. In the light
  theme it has 4.2:1, on the theme's own white.
- A chosen segment has the ring `zpr:inset-ring-chosen`, at least 3:1 to the
  track around it. Its ground alone has 1.2:1.
- A theme can break this: its text can be below 4.5:1 on its own background,
  and the steps of light take a little more. The reader keeps the theme's
  color.
- A color of the user's data, such as a highlight, is a runtime value. It
  arrives as a custom property, and a class reads it.

**Held by:** the `--zpr-surface-*` tokens of `src/core/styles/index.css` for
the four surfaces and their order; `zotlit-reader/no-raw-color` for a color
value in the brackets of a class; `zotlit-reader/zpr-prefix` for a `zpr:` class
outside `src/core/`, which no stylesheet reads. The reader has no token for
`--text-faint`, so a class cannot name it. Review holds the rest.

## Layout

### Form, input kind and touch screen

These are three facts. Read the one that you need, from the root of the
reader:

| Fact         | Comes from                                             | Decides                                                             | Root attribute   |
| ------------ | ------------------------------------------------------ | ------------------------------------------------------------------- | ---------------- |
| Form         | The width of the reading area, and the turn of a phone | Which layout stands: one bar, or the rail and the sidebar           | `data-zpr-form`  |
| Input kind   | The last pointer: a finger or a mouse                  | The density: the size of targets and the space between them         | `data-zpr-input` |
| Touch screen | The device                                             | Where the progress is: on the foot line, or on the line at the side | `data-zpr-touch` |

An iPad with a trackpad shows why they differ. The trackpad changes the
density, and the progress stays on the foot line.

### Targets

A control that a finger presses is at least 44 px in each direction, and one
for a mouse at least 32 px. A control can look smaller than its target. The
exceptions:

- The progress line: 36 px high, because it stands in the reading area.
- A row with the tree look of Obsidian, for a mouse: the height that Obsidian
  gives it, so that it stands as close as in the outline of a note. The arrow
  that folds it has the full height of the row and 24 px of width, because the
  row beside it does something else.
- The edge that a mouse pulls: 8 px, as the edges of the panes of Obsidian.

### What stays in place

- A new state moves no control that is already there. Show it in a place that
  is kept for it, or in a line of its own.
- An open card or panel fits in the free area, also with the keyboard open.
  Its body scrolls, and its Close and its row of actions stay in view. A card
  takes that area from `Surroundings.paperInView` and its place from `byMark` and
  `withinPane` (`src/core/chrome/panel-place.ts`).
- The text at the upper edge of the view stays there when the layout changes:
  the pane, the zoom, the spread or the size of a page. The reader keeps the
  place as a point of the PDF (`src/core/viewer/place.ts`), not as an offset.
- The reader decides which page is the current one, not pdf.js. The page number
  and the fit follow it. In one column it is the page with the largest part of
  its height in view, also when it is wider than the pane. In a spread it is
  the page that pdf.js takes.
- Text that is cut off fades out at the cut, so the user sees that there is
  more. A press shows the whole text.

### Touch on a phone

- A finger that scrolls down 28 px folds the row of buttons. The page
  number and progress line stay. Scroll up 36 px or tap the line to get
  the buttons back. On a phone, **Obsidian** shows the app's bars until
  the reader takes over again. Only the visible tab can hide them through
  `ReaderHost.hideBars`. The drawers and the keyboard take precedence.

- Obsidian on a phone takes a drag for its drawers and its command palette.
  A node keeps the touch for itself with `data-ignore-swipe="true"`, or with an
  **inline** `touch-action: none`. The attribute needs a value: an empty one
  keeps no touch. Obsidian does not read a `touch-action` that a class sets.
  Mark the handle or the strip that the user drags, and leave the content
  around it unmarked. The `obsidian-css` skill has the general rule.
- Two fingers zoom the page also when one starts on the bar or the rail, if that
  one moves before the page scrolls: a thumb rests there while the other hand
  scrolls. Code that a pinch must stop runs in `pinchStart` of
  `bindZoomInput()`, not in a touch listener of its own.
- Room at the lower edge comes from the shell, as `--zpr-lower-room` for what
  covers the window there (`ReaderHost.lowerEdge`: a bar of Obsidian, the safe
  area, the keyboard) and `--zpr-bar-room` for the reader's own bar
  and foot line.
  `--zpr-covered-room` is the sum. Folding the row switches only the scroller
  padding and the focus ring to `--zpr-thin-room`. Both lengths stay constant
  across the fold so the browser can reuse the styles of the text on every page.
  Code asks `paperInView()` for the part of the pages that the user sees.
  The pages end above the controls. **Whole page** and **Fit height** end there too: a fit
  leaves out the padding of the scroller, so a new room counts once it is part
  of that padding. While the keyboard is open, the page keeps its size, and a
  fit follows the pane again when the keyboard closes. An embed is as high as
  its page and `--zpr-bar-room` together, so its bar covers no line of the
  page.

**Held by:** `zotlit-css/no-raw-inset` and `pnpm lint:styles` for the safe
areas, `src/core/shell/surroundings.test.ts` for the root attributes,
`src/core/annotations/card-place.test.ts` for the place of a card,
`src/core/viewer/place.test.ts` for the current page and the place, and
`src/core/input/zoom.test.ts` for the two fingers.
Review holds the rest.

## Reach

- **Nothing depends on hover.** Hover, right click, long press and drag are
  faster ways. Each has a second way by a plain press on something visible.
- **Each panel, card and window has a visible Close.** Escape and a press
  outside are faster ways to the same end.

**Held by:** review, with one look on a touch screen for each pull request
that adds a control.

## Elevation & Depth

- A floating surface is **Obsidian's own pop-over**, reached through
  `ReaderHost.popover`. It replaces a pop-over of a library, the HTML `popover`
  attribute and an absolutely placed box of our own.
- A surface that a person opens, uses and closes is that pop-over. A surface
  that **stays open while a person reads**, such as the search, is a part of
  the shell: a pop-over of Obsidian takes the keys of the paper and closes at a
  press on it. It has the look of the pop-over from the same theme surface.
- On a phone a panel is a **sheet** with Obsidian's sheet look, reached through
  `ReaderHost.sheet`. That sheet is as wide as the window, so in a narrow pane
  of a computer or a tablet the list of pages and contents stands in a sheet
  inside the pane (`src/core/chrome/pane-sheet.ts`), with the same pull, the
  same Close and the same way back of the focus.
- `src/core/chrome/panel.tsx` frames both: the name, the visible Close, the free
  height, and the hide before the content goes, which lets the host give the
  focus back. Escape in the page panel gives it to the paper, as **Go** does, so
  the reading keys work at once. A panel closes when its reader moves in the window, as a canvas
  that pans moves it. It follows its button when only that moves in the reader.
- A menu is Obsidian's `Menu`, through `ReaderHost.menu`. A dialog is
  Obsidian's `Modal`, which the host opens.
- **The words beside a tool** are the one box that the reader places itself:
  the name of the tool for a finger, or why it cannot be taken. Nothing in it
  takes a press. The name goes after a moment, and the reason with the next
  press or key.

**Held by:** `zotlit-obsidian/no-html-popover` for the attribute,
`src/obsidian/popover.test.ts` for the pop-over that `ReaderHost.popover` opens
in Obsidian, `src/obsidian/sheet.test.ts` for the sheet of a phone,
`src/core/chrome/sidebar/list.test.ts` for the sheet in a pane, and review for
the rest.

## Components

A part shows its state as a `data-*` attribute, and the skin reads it, as in
`zpr:data-pressed:text-accent`. The names are those that Base UI sets, such
as `data-active` (the current tab), `data-pressed`, `data-open`,
`data-disabled` and `data-orientation`. A part of our own uses the same name
for the same state. The attributes that start with `data-zpr-` are for the
root and for the places of the shell.

**Held by:** review. The names that our own parts set are the constants of
`packages/ui/src/states.ts`. No check finds a name there that no part uses.

## Text

- **An action has an icon and a label,** such as Search, Delete or Close.
  **A tool has an icon alone,** such as highlight or underline, because the
  icon draws the mark that the tool leaves. The name of a tool is its
  accessible name, and it shows beside the tool on hover and on press.
- The text of the reader is the `pdf_reader_*` keys of `messages/`, read with
  `host.t`. A message with a count may have plural variants in its one key.

**Held by:** the type `ReaderStringKey` for the keys, `build/gen-strings.ts`
for the form of a plural message, and review for the labels.

## Performance

A pinch changes only a transform until the fingers leave. The reader then
commits the zoom once and draws the pages again.

**Held by:** review. The check for zoom, scroll, render and the cost of marks
is a benchmark that runs outside CI, planned with
`test(pdf-reader): measure zoom, scroll and memory with a benchmark outside CI`.
The pinch itself is planned with
`feat(pdf-reader): zoom with two fingers by a transform and one commit`.
