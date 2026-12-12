# :has() selectors

Obsidian runs on Chromium, and Chromium restyles more than the inserted element when a loaded sheet holds `:has()` in certain shapes. Three shapes together make each insert restyle the whole page. In Obsidian 1.15.1 that measured 13 to 90 times slower on a page of 10,000 elements. Forum reports [#104](https://forum.zotlit.com/t/104) and [#123](https://forum.zotlit.com/t/123) traced Annotation View and Reader stutter to such a rule. The three shapes:

1. **Open argument**: an attribute, `:not()`, `*` or an element name inside any `:has()` lets each insert through Chromium's filter (each insert of that element, for an element name). Chromium then walks from the inserted element to each `:has()` anchor above it.
2. **Root anchor**: `:has()` before a combinator on an element that can be `html`, `body` or a wrapper of the whole page, as in `:root:has(.x) .y`. This makes the whole page the anchor's subtree. The check counts an element as such when it names `html`, `:root` or `body`, also inside `:is()` or `:where()` (`html:where(:has(.x)) .y`), or when it names no class, id or attribute (`:has(.x) .y`, `*:has(.x) .y`, `div:has(.x) .y`, `:not(html):has(.x) .y`): in Obsidian a `div` wraps the whole page, as `div.app-container` does. A scope root of `@scope` counts as an anchor before a combinator: `@scope (html:has(.x)) { .y {} }` is `html:has(.x) .y`. A class that Obsidian puts on `body` or on a wrapper of the whole page, such as `.theme-dark:has(.x) .y` or `.app-container:has(.x) .y`, costs as much; the check does not know these classes, so review catches them.
3. **Open subject**: `:has()` before a combinator whose right-most compound names no class, id or attribute: `A:has(b) *`, `A:has(b) > :not(.c)`, `.u:is(A:has(b) *)`, and a rule at any depth of an `@scope (A:has(b))` body, also inside `@media`, `@supports`, `@layer`, `@container` or a nested `@scope`, whose selector ends that way. This makes Chromium restyle the whole subtree of each anchor. Tailwind before 4.3.4 compiles `group-has-*`, `peer-has-*` and `group-not-has-*` to this shape, and 4.3.5 still compiles `not-group-has-*`, `not-in-[…:has()]` and `has-*:*:` to it.

Obsidian, a theme or another plugin can supply any of the three, so ZotLit's sheets supply none of them.

An ancestor condition has one form: the anchor at the top level of the selector, `:where(.owner):has(…) .target`. A `:has()` before a combinator inside `:is()`, `:where()` or `:not()`, the form that Tailwind's `group-has-*`, `peer-has-*` and `in-[…:has()]` variants compile to, fails the check even with a class on its right. It measured cheap in that case, but it turns into shape 3 as soon as its right side loses the class.

## Forms to use

| Instead of                                                           | Write                                                                                                                 |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `zt:group-has-[.x]:opacity-100`                                      | `zt:[:where(.zt-owner):has(.x)_&]:opacity-100`                                                                        |
| `zt:has-[[aria-invalid=true]]:…`, `zt:has-aria-*:`, `zt:has-data-*:` | set `data-invalid` on the element from the code that owns the state, and read it with `zt:data-invalid:…`             |
| `:has(:focus-visible:not(.cm-content))`                              | `:where(:has(:focus-visible)):not(:has(.cm-content:focus-visible))`                                                   |
| `:has(> [role=status])`                                              | a class on the target: `:has(> .zt-…-status)`                                                                         |
| `:root:has(.x) .y`                                                   | `:root:has(.x) { --zt-y: … }` read by `.y`, or a `data-*` attribute on `<html>` set from the code that owns the state |
| `[name=a]:has(~ input:checked)`                                      | `canvas[name=a]:has(~ :checked)`                                                                                      |

A rewrite keeps the specificity and the set of matched elements. When the specificity changes, the PR names the competing rules and shows that each one still wins or loses as before.

## Judgment calls

No check covers these. The reviewer reads each new `:has()` for them:

- **An unanchored `:has(x)` as the subject**, such as `:has(.x) { … }`, is tested on each ancestor of each insert. Anchor it on a class: `.zt-card:has(.x)`. Before a combinator, the check fails it as a root anchor.
- **A class of Obsidian's page as the anchor**, such as `.theme-dark`, `.is-mobile`, `.app-container` or `.workspace`, makes the whole page the anchor's subtree. Make it the subject (`.theme-dark:has(.x)`), or anchor on the class of your own element.
- **`:has(~ x)` and `:has(+ x)`** walk the siblings after the element. Keep them on short sibling lists, such as the parts of one form field, and off the items of a long list.

## pdf.js

`PDFJS_HAS` in `packages/pdf-reader/build/build-css.ts` drops or rewrites each costly `:has()` of the vendored `pdf_viewer.css`, and each entry gives its reason. The build throws when an entry matches no rule, so a pdf.js update reviews the table. When a new pdf.js rule fails the bundle check, add an entry for it.

## Enforcement

| Rule                                                                                                  | What enforces it                                                                                                                                                        |
| ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No root anchor, in a selector or an `@scope` root                                                     | `checkSelectors` in `packages/scripts/lib/bundle-gate.ts` reads each built `styles.css` with its nesting written out (`pnpm check:bundle`, run by `pnpm verify` and CI) |
| No open subject                                                                                       | `checkSelectors`; the lint `zotlit-css/no-ancestor-has-variant` for Tailwind variants                                                                                   |
| No `:has()` anchor inside `:is()`, `:where()` or `:not()`                                             | `checkSelectors`; the lint `zotlit-css/no-ancestor-has-variant` for Tailwind variants                                                                                   |
| Only classes, ids and state pseudo-classes inside `:has()`                                            | `checkSelectors`; the lint `zotlit-css/no-open-has-argument` for class strings                                                                                          |
| Each rule with `:has()` reads with no lightningcss warning                                            | `checkSelectors` fails it, since lightningcss drops a rule it cannot read; the warning on a rule with no `:has()` is a line of the report                               |
| No built sheet makes an insert restyle the page                                                       | `measureStyleRecalc` in `pnpm check:bundle`: a `.callout` insert and a plain insert, each checked against a control rule known to be costly                             |
| pdf.js rules                                                                                          | the `PDFJS_HAS` table, which throws on a stale entry; `checkSelectors` on the Reader's `styles.css`                                                                     |
| Unanchored `:has(x)` as the subject, an Obsidian page class as the anchor, `:has(~ x)` on a long list | review, from this page                                                                                                                                                  |
