---
version: alpha
name: ZotLit in Zotero
omitted:
  - section: colors
    reason: The user's Zotero theme sets every colour. src/prefs/ui/theme.css gives each role to a Zotero variable.
  - section: typography
    reason: Zotero sets the font of its settings window. src/prefs/ui/theme.css maps its two sizes.
  - section: rounded
    reason: The two radii are in src/prefs/ui/theme.css.
  - section: spacing
    reason: Tailwind's scale on a 4px step, set in src/prefs/ui/theme.css.
  - section: components
    reason: The components are in registry.json.
---

# ZotLit in Zotero

This file is the design source of the settings pane that ZotLit draws inside
Zotero. The UI inside Obsidian has its own source,
`packages/obsidian-kit/DESIGN.md`.

The tokens are in `@src/prefs/ui/theme.css`. `@registry.json` lists the
components. The lint (`@shadcn/lint`, with the rules in `kitRules` of
`packages/config/oxlint-plugin-code.ts`) holds a change to the tokens and the
kit.

## Overview

The pane looks like a part of Zotero's own settings, on macOS, Windows and
Linux, in light and dark. The controls are the native ones, so the user
already knows them.

**Show it before you say it.** When a colour, an icon, the structure or the
layout can tell something, use that and cut the words that it replaces. Text
stays only where it changes what the user decides. A green tick beside
"Updated 5 minutes ago" needs no sentence that all is well; an address field
that appears only while live updates are on needs no sentence that it depends
on them.

A section composes kit components. A control that the kit lacks becomes a kit
component with variants, and then the section uses it.

## Colors

A class names a role: `foreground`, `muted-foreground`, `card`, `border`,
`primary`, `ring`, `success`, `warning`, `destructive`, `meter`.
`@src/prefs/ui/theme.css` gives each role its Zotero variable.

A state has a tone, and the tone has a shape, a colour and a row:

| Tone      | Use it when                                          | Icon             | Row       |
| --------- | ---------------------------------------------------- | ---------------- | --------- |
| `ok`      | It works                                             | tick, green      | plain     |
| `busy`    | ZotLit or Zotero works on it, or waits for the user  | arrows, grey     | plain     |
| `idle`    | Nothing happened yet, and nothing is wrong           | clock, grey      | plain     |
| `warning` | It works in part, or the user turned a safeguard off | triangle, gold   | gold tint |
| `error`   | It does not work until the user acts                 | exclamation, red | red tint  |

- The shape carries the state without the colour, for a user who does not see
  the difference between red and green.
- The state colours carry small text, so each one is Zotero's accent mixed
  with the text colour to 4.5:1 or more on the card and on its own tint.
- `muted-foreground` is for a note. A note that tells what is wrong takes the
  text colour.

## Typography

Zotero's interface font. `text-base` (13px) is the text of the pane, and
`text-sm` (11px) is for a caption. A section heading is 14px, the size of the
headings of Zotero's own panes. Text that the user compares or types on another
device is `font-mono`: `text-xl` for a sign-in code and `text-md` for a value.
`font-semibold` marks a heading and the title
of a state; all other text is regular.

## Layout

- A section is a heading and one card. A card is a column of rows with a
  hairline between them.
- A row is one thing: its icon or checkbox at the start, its text, and its
  control at the end. The text of all rows starts at one edge.
- What depends on a setting is in the row of the setting, below its text, and
  only while the setting is on.
- The state of a thing is the first row of its card; the settings that change
  it follow.
- Each section is a direct child of its mount in `addon/prefs.xhtml`, so the
  search of Zotero's settings shows and hides a whole section.
- A card is at most 630px wide. Logical properties (`ps`, `pe`, `ms`, `me`)
  keep right-to-left locales correct.

## Elevation & Depth

Flat: a card is Zotero's `--material-background` with a hairline border.
Keyboard focus is one ring in the focus colour of the system.

## Shapes

`rounded-md` for a card, `rounded-sm` for a coloured button, `rounded-full`
for a meter.

## Motion

Only the arrows of the `busy` tone turn, and only while the system allows
motion. The title of the row tells the same in words.

## Components

`@registry.json` names each kit component and its job. The kit is in
`@src/prefs/ui`.

The variants of `Button` have the names that they have in Obsidian. The more a
click costs, the louder its button:

- `default`: every action that needs no emphasis. The native button.
- `cta`: the one main action of a state, such as "Set up file sync…". A card
  has one at most, and most have none.
- `warning`: an action that stops something the user relies on and can start
  again. Red text on a light red ground.
- `destructive`: an action that deletes data. White on red.

A question before such an action is Zotero's own prompt, whose buttons take no
colour, so its button text names the action.

- A native `input` or `select` keeps the look of the system. A call site gives
  it, and a kit component, layout classes only: margin, width, flex and grid
  placement.
- A different look is a variant in the kit. A state is a `data-` or `aria-`
  attribute that the kit draws.

## Do's and Don'ts

- Do add a token to `@src/prefs/ui/theme.css` when a value repeats.
- Do give each new state a scene in `@src/prefs/pane/scenes.tsx`.
- Do run `pnpm ui-diff origin/next --target zotero` after a change of the pane.
  It draws each scene in light and dark, in English and Chinese, from both
  builds, and names each element whose look changed. Look at the captures of
  the scenes that it names.
- Do check a change on Zotero 9, 10 and 11: their style sheets differ.
