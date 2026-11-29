---
name: obsidian-css
description: "Style Obsidian plugin UI Tailwind-first with native components. Use when writing or reviewing any styled React/JSX or CSS of the plugin UI, in the plugin app or a feature package — picking colors, spacing, typography, borders, radius, shadows, dark-mode tokens, the `zt:` prefix, `.zt-root` preflight setup, component wrapper selection, or deciding between a utility, a native element, and a stylesheet."
---

# Obsidian Plugin CSS & Tailwind Style Guide

Plugin UI should feel like part of Obsidian under whatever theme the user installed. Theme authors get that by **overriding** Obsidian's CSS variables; plugin authors get it by **consuming** them — through Tailwind tokens that are backed by those variables.

[The Obsidian kit guide](../../../packages/obsidian-kit/AGENTS.md) → Styles names the file of the visual decisions (`DESIGN.md`), the registry of the kit components, the theme stylesheet and the class merger; read the decisions and the registry before you draw a control. `pnpm lint:files <paths>` checks the classes with `@shadcn/lint`: each finding names the token or the kit variant to use.

## Tailwind-first

Use `zt:`-prefixed utilities on the styled element. Feature stylesheets sit beside their owning code when a utility cannot reach host-owned DOM or override host CSS.

- **The `zt:` prefix is on every utility** — `zt:flex`, `zt:gap-2`, `zt:bg-background`, `zt:rounded-md` — and variants chain after it: `zt:hover:opacity-100`, `zt:@md:columns-2`. The prefix keeps the compiled selectors apart from another plugin's output. The `@theme` variables of the kit's theme stylesheet keep their authored names (no prefix).
- **No token for an Obsidian variable or a component variable** (`--modal-background`, `--button-radius`) → reference it directly with the arbitrary-variable syntax — `zt:bg-(--modal-background)`, `zt:p-(--size-4-3)` — or add a token as the kit guide → Styles says.
- **Variants are `cva`, merged with `cn()`.** The kit's `cn` knows the `zt:` prefix and the theme tokens; `cva` only joins, so the call site merges: `cn(look({ variant }), className)`. A file that the Reader plugin loads uses `cx` from `class-variance-authority`, which joins and adds no merger to that bundle; the kit guide → Styles names those files.
- **Obsidian's control classes stay in the wrappers.** `clickable-icon`, `mod-cta`, `setting-item*` and the like reach a component only through the kit's wrappers of Obsidian's controls, and a form row in React is JSX. The `zotlit-css` lint rules report both in `.tsx` files; their messages give the fix.
- **The PDF reader uses `zpr:`, not `zt:`.** Read [the PDF reader guide](../../../packages/pdf-reader/AGENTS.md) → Styles before you style the reader.

## The three rules

1. **Tokens.** Each colour, size and radius is a token, so it follows the user's theme, the scheme and the accent with no variant of your own. The class lint names the token for a literal it refuses.

   ```tsx
   <div className="zt:bg-background zt:text-foreground zt:px-3 zt:py-2" />
   ```

2. **Native elements bare.** Obsidian fully styles `<button>`, `<input>` (every type), `<textarea>`, `<select>`, and the toggle — background, border, padding, radius, height, focus and disabled states. Utilities on them cover layout only (`zt:flex`, `zt:w-full`, `zt:mt-2`); appearance utilities fight Obsidian and drift across releases.

   ```tsx
   <button className="zt:bg-primary zt:rounded-md zt:px-3 zt:py-1">Save</button>  // bad
   <Button variant="cta">Save</Button>                                            // good
   ```

3. **No `!important`; scope custom CSS low.** `!important` blocks user snippets from ever overriding you. Scope under a `zt-`-prefixed class, target your own DOM rather than Obsidian internals (`.workspace-leaf-content[data-type=…] .callout-title` breaks on the next release), and expose knobs as `--zt-…` properties defaulted to an Obsidian variable.

## Quick decision tree

1. **A native component exists** → the kit's React wrapper, or the imperative `obsidian` class in DOM-built UI (see **Native components** below). **A control that draws its own appearance is the exception** — a chip whose whole look is the caller's utilities, where the wrapper's supply, Obsidian's button box and its `mod-*` variants, is exactly what the chip takes back off. Build the bare element and record there why the wrapper would add nothing.
2. **The value is only known at runtime** → the declaration stays in the class list and `style` carries `--zt-*` keys only; read [`runtime-values.md`](runtime-values.md) for the patterns.
3. **Color** → a semantic token (`zt:text-muted`, `zt:bg-background`, `zt:text-accent-foreground`), never a raw palette one. For an RGB overlay, pair the `-rgb` variant: `rgba(var(--color-red-rgb), 0.2)`.
4. **Spacing, radius, type** → the scales in `DESIGN.md` (Layout, Shapes, Typography).
5. **A modal body can outgrow the window** → `mod-scrollable-content` on `modalEl` plus a `.modal-button-container`; read [`modal-layout.md`](modal-layout.md).

## Scoped preflight (`.zt-root`)

**Mark the container the view owns** with `zt-root` — `ItemView.contentEl`, a modal's `contentEl`, a settings pane — rather than a node inside the React tree:

```tsx
class AnnotationView extends ItemView {
  async onOpen() {
    this.contentEl.classList.add("zt-root");
    createRoot(this.contentEl).render(<AnnotView />);
  }
}
```

Inside it, write semantic HTML — `<blockquote>`, `<p>`, `<ul>`/`<li>`, `<h2>`, `<hr>` — and a width utility is a full border (`zt:border-l-2`, `zt:divide-y zt:divide-border`) because preflight supplies `border-style: solid`. Obsidian's unlayered bare-element rules still win inside it (`<hr>`, headings, `<ol>`, `a`, `kbd`, `button`, `:focus { outline: none }`, …). [`references/preflights.md`](references/preflights.md) has how the preflight is layered, the full list of surviving rules, and what to do outside a scoped root.

## Native components

- **React** — the kit: its registry lists each component with its job, and the kit guide names the folder of the wrappers of Obsidian's own controls. Read the source for each API.
- **Bare in JSX** — `<input>` of every text, date, checkbox and radio type, and `<textarea>`: Obsidian styles these fully, so they take no wrapper ([`references/preflights.md`](references/preflights.md) lists them). `AutosizeTextarea` from `react-textarea-autosize` is the textarea that grows with its content.
- **Imperative DOM** (setting tabs, API-built modals) — `ButtonComponent`, `ToggleComponent`, `TextComponent`, `TextAreaComponent`, `DropdownComponent`, `ColorComponent`, `SliderComponent` from the `obsidian` module.
- **Tooltips** are `aria-label`: follow [Tooltips](../../../apps/obsidian/policies/tooltips.md).

## Verifying

Run `/obsidian-debug` for the build → reload → eval → screenshot loop, with these probes:

- `getComputedStyle(el)` to confirm a token resolved, and to catch a leaked UA style (a bare `<blockquote>` outside `.zt-root` reporting `marginLeft: "40px"`).
- `getBoundingClientRect()` to compare left edges and heights across components.
- `document.body.className` to confirm which scheme is live, then toggle **Settings → Appearance → Base color scheme** and change the accent — both need no extra CSS. A popular community theme (Minimal, Things) is the last check; what looks off there is usually a hardcoded value.

## Reference files

Catalogs of Obsidian variables — read on demand, one topic at a time.

- `references/foundations.md` — colors (semantic + accent palette), spacing, typography, radiuses, borders, layers, icons, cursors. **Start here.**
- `references/preflights.md` — how the `.zt-root` preflight is layered, which bare elements Obsidian styles, which unlayered rules survive `.zt-root`, and the no-preflight fallback.
- `references/components.md` — buttons, inputs, dropdowns, checkboxes, toggles, sliders, modals, popovers, prompts, tabs, navigation, pills, color inputs, indentation guides, dragging.
- `references/editor.md` — markdown content: headings, links, tables, callouts, code, blockquotes, lists, tags, embeds, footnotes, properties, bases, inline title.
- `references/window.md` — workspace chrome: ribbon, sidebar, status bar, dividers, scrollbars, scroll containers, window frame, vault profile.
- `references/plugins.md` — built-in plugin views: file explorer, search, graph, canvas, sync.
- `../../../apps/obsidian/docs/bases-toolbar-menu.md` — a Bases-style menu, page, or form: the anatomy, keyboard, and save behaviour of Bases toolbar menus.

When a catalog leaves a question open — exactly what Obsidian applies to an element, whether a rule is layered — read Obsidian's own stylesheet: `/obsidian-asar-extract` writes `app.css` next to `app.js` in `node_modules/.ob-rev-<version>/`, and `rg` over it answers against the exact version you build for.

After you extract a new Obsidian version, run `node .agents/skills/obsidian-css/check-references.mjs`: correct each catalog row it lists against `app.css`, or delete it.
