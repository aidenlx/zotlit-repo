# Tailwind-first

Styling is a `zt:` utility on the element that needs it. `/obsidian-css` carries the
tokens, the native wrappers, and the `.zt-root` preflight.

- A feature draws a control with the kit (`packages/obsidian-kit/registry.json`). The
  reviewer checks each new element that draws its own border, background, or focus ring:
  when the kit has that look, the feature uses the kit; when a second feature draws the
  same look, the look moves into the kit with a registry item.
- For a judgement the lint cannot make (spacing rhythm, emphasis, motion), review with
  `/interface-review` and take the reference values from `packages/obsidian-kit/DESIGN.md`.

- `style` carries data; the class list carries declarations. A runtime value is a `--zt-*`
  custom property a utility reads back (`zt:border-s-(--zt-annot-color)`), a finite state is
  a `data-*` attribute a `zt:data-*:` variant reads, and a state a descendant reads travels
  by `group` / `peer`.
- A selector's cost stays inside ZotLit's DOM. Its right-most compound is a `zt` class,
  and an ancestor condition is a class, an attribute or `:focus-within` on a ZotLit
  element: a `group-*` or `group-data-*` variant. An ancestor state that needs `:has()`
  names the ancestor in an arbitrary variant,
  `zt:[:where(.zt-annot-card):has(:focus-visible:not(.cm-content))_&]:opacity-100`, which
  compiles to `:has()` on the ancestor compound, outside `:is()`. Prefer it over
  `group-has-*` and `in-[…:has()]`: the lint rule `zotlit-css/no-ancestor-has-variant`
  reports those, and `pnpm check:bundle` reads the selectors of the shipped stylesheets
  and measures one style recalculation with each sheet on and off. The
  [host-cost pass](../../../.agents/skills/code-review/host-cost.md) of `/code-review`
  gives the reason.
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
  `packages/obsidian-kit/src/components/chooser.tsx`. `packages/obsidian-kit/src/theme.css` holds the Tailwind theme and the styles that
  belong to no single owner; the host's `src/zt-main.css` imports it and lists the `@source` folders. The theme stylesheet turns off automatic source detection (`source(none)`) and leaves tests, fixtures and Markdown out with `@source not`, so only shipped code adds rules to the sheet; `pnpm check:bundle` fails a sheet whose sources reach those files.

Mark each plugin UI root (`ItemView.contentEl`, modal `contentEl`, settings pane) with `zt-root` so the scoped Tailwind preflight applies. See `/obsidian-css` → Scoped preflight.
