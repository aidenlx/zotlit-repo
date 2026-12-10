# Tailwind-first

Styling is a `zt:` utility on the element that needs it. `/obsidian-css` carries the
tokens, the native wrappers, and the `.zt-root` preflight.

- A feature draws a control with the kit (`packages/obsidian-kit/registry.json`). The
  reviewer checks each new element that draws its own border, background, or focus ring:
  when the kit has that look, the feature uses the kit; when a second feature draws the
  same look, the look moves into the kit with a registry item.
- A selector's cost stays inside ZotLit's DOM. Its right-most compound is a `zt` class,
  and an ancestor condition is a class, an attribute or `:focus-within` on a ZotLit
  element: a `group-*` or `group-data-*` variant.
- In a recursive tree — a Match group, an explorer node — an item styles its own state
  with a child selector, `zt:[&:hover>[data-part=handle]]:opacity-100`. A named
  `group-*/name` variant matches every ancestor of that name, so one hover lights every
  level. The reviewer checks each `group-*` variant inside a component that renders itself.
- A stylesheet earns its load where a utility cannot reach: a descendant selector over
  DOM another owner renders, a custom property exposed for user snippets, or a rule that
  must outrank Obsidian's unlayered CSS. A comment above the block names which one.
- Those blocks live beside the code that owns them and are imported from it: a feature's
  `style.css` in `views/<view>/` or `services/<service>/`, and a shared component's own
  stylesheet in `components/` named after it — `packages/obsidian-kit/src/components/chooser.css` for
  `packages/obsidian-kit/src/components/chooser.tsx`.
