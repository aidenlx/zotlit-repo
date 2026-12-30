---
version: alpha
name: ZotLit in Obsidian
omitted:
  - section: colors
    reason: The user's Obsidian theme sets every colour. src/theme.css gives each role to an Obsidian variable.
  - section: typography
    reason: Obsidian's interface font and UI scale set the type. src/theme.css maps the sizes and weights.
  - section: rounded
    reason: The radii are Obsidian's variables, mapped in src/theme.css.
  - section: spacing
    reason: Tailwind's scale equals Obsidian's 4px grid.
  - section: components
    reason: The components are in registry.json.
---

# ZotLit in Obsidian

This file is the design source of the UI that ZotLit draws inside Obsidian:
the views, popovers, menus and forms of the plugin. The docs site has its own
source, the DESIGN.md of zotlit-site.

The tokens are in `@src/theme.css`. `@registry.json` lists the components.
The `obsidian-css` skill gives the way to write the classes. The lint
(`@shadcn/lint`, with the policy in `packages/config/oxlint-plugin-code.ts`)
holds a change to the tokens and the kit.

## Overview

ZotLit looks like a part of Obsidian. The user's theme owns each real colour,
size and radius, so each token is the name of an Obsidian variable, and the
plugin follows the theme in light and dark, with any accent colour. The tone
is a quiet research tool: compact panes, tables and forms that read as core
Obsidian, with labels in the terms of academic work.

A feature composes kit components. A control that the kit lacks becomes a kit
component with variants, and then the feature uses it.

## Colors

A class names a role: `background`, `card`, `foreground`,
`muted-foreground`, `faint`, `muted`, `accent`, `primary`, `border`,
`input`, `link`. `@src/theme.css` gives each role its Obsidian variable.

- A component that copies a native control reads that control's variable
  directly, in the variable syntax: `zt:bg-(--menu-background)`.
- `primary` marks the one filled action of a view and the selected item.
  `primary-subtle`, `primary-soft` and `primary-medium` are the accent at
  7%, 14% and 35% opacity, for a tinted box, an icon ground and a tinted edge.
- Error text uses `error-text`: `--text-error` mixed a quarter of the way
  to `--text-normal`. `--text-error` alone measures 3.89:1 on the sidebar of
  the default light theme, below the 4.5:1 of small text. The status colours
  `--text-error`, `--text-warning` and `--text-success` colour an icon,
  an underline or a rule, which need 3:1. An icon or a rule accompanies the
  colour of status words.
- Words in the accent colour that are not a link, such as the operators of a
  search field, use `accent-text`, mixed the same way. `--text-accent`
  measures 4.26:1 on the white field of the default light theme.
- A Zotero colour (a highlight, a tag, a collection) is a runtime value. It
  arrives as a `--zt-*` custom property and a class reads it.

## Typography

The interface font and Obsidian's UI scale set all type: `text-xs` for hints
and chrome, `text-sm` for the body of a pane, `text-base` for a title,
`text-2xs` for a count badge. `tracking-label` spaces an uppercase label;
`leading-title` sets a title in the display font. The weights `font-medium`
and `font-semibold` read Obsidian's weight variables.
`font-mono` sets citekeys, template code and file names. `font-content` sets
reference text that a note will hold. Numbers in columns use `tabular-nums`.
A one-line label truncates and has a tooltip.

## Layout

- A view fills its pane: a toolbar at the top, a body that scrolls, and
  `PaneState` for the empty, loading and error pane.
- A view responds to its pane width with container queries. Toolbar labels
  collapse to icons first.
- Spacing uses Tailwind's scale. Edge padding is `p-2` to `p-3`; rows use
  `gap-1` to `gap-2`.
- Logical properties (`ps`, `pe`, `ms`, `me`) keep right-to-left locales
  correct.
- A value the build cannot see (a measured width, a depth, a virtual row
  offset) goes in `style` as a `--zt-*` custom property, and a class reads it.

## Elevation & Depth

Depth is flat and comes from Obsidian's layers: the pane ground, the side
docks, and the menu surface for popovers and menus (`PinnedPopover` with
`variant="menu"`). A box separates with a hairline border or the
`shadow-outline` ring (`-hover`, `-error` for its states). Keyboard focus has
one ring: `shadow-focus`, or `shadow-focus-inset` on a row that touches its
neighbours. A dialog is Obsidian's own `Modal`. On a phone, each popover is a
`Sheet` with the look of Obsidian's own menu sheet.

## Shapes

`rounded-sm` for rows, chips and small buttons; `rounded-md` for boxes and
cards; `rounded-full` for colour dots. A control that copies a native control
takes that control's radius variable (`--input-radius`, `--button-radius`,
`--clickable-icon-radius`, `--menu-radius`) together with its corner shape.
A border is one `--border-width` hairline.

## Motion

Durations and easing are Obsidian's, wired as the theme's default transition.
Motion confirms a change of state and stays small: a row action that fades in,
a chevron that turns, a row that expands, `animate-row-flash` on a revealed
record. Each animation runs under `motion-safe:`.

## Components

`@registry.json` names each kit component and its job. The kit is in
`@src/components`; the wrappers of Obsidian's own controls are in
`@src/components/obsidian`.

- `Button` for a labelled action, `IconButton` for an icon-only action with a
  tooltip, `Icon` for each glyph.
- `Dropdown` for a short fixed list, `Select` for a long or searchable list,
  `Chooser` for a popup list with pages. On a phone, a popover and a `Chooser`
  open in a `Sheet`.
- `Toggle`, `Slider` and `SearchInput` wrap Obsidian's controls. A
  bare native `input`, `textarea` or checkbox takes Obsidian's own style.
- `TagsInput` in `packages/ui` is headless: the feature that uses it draws it.
- `Notice`: `plain` for a line, `callout` for a banner, `muted` for a status
  strip above a list, `outline` for a box with its icon. `GhostButton` and `Disclosure`: `toolbar`, `link`, `heading`,
  `icon` for an expander. `PaneMessage`: `default` fills a pane, `compact` sits in one.
  `Chooser.Trigger`: `toolbar`, `toolbar-current` for a toolbar button that
  names the current choice, `filter` for a filter bar.
- A call site gives a kit component layout classes only: margin, width, flex
  and grid placement. A different look is a variant in the kit. A state is a
  `data-` attribute that the kit draws.
- A class of ZotLit's own stylesheet starts with `zt-` and sits beside its
  component.

## Do's and Don'ts

- Do add a token to `@src/theme.css` when a value repeats; one source then
  feeds every use.
- Do check a change under the default theme and one community theme, in light
  and dark.
- Do build the modals of `packages/notes` from Obsidian's own components with
  the same tokens.
