# Host-cost pass

The reviewer of this pass names each cost that Obsidian pays for while ZotLit is idle: no ZotLit view open, no command running. The gates measure ZotLit's own results and ZotLit's own time, so a cost on the host shows only in a large vault. [The cost rule of the Tailwind-first policy](../../../apps/obsidian/policies/tailwind-first.md) is the standard for selectors, and `pnpm check:bundle` holds the two checks that read the shipped stylesheets.

## Brief

Paste this brief in full:

> Report each cost in the diff that Obsidian pays for while ZotLit is idle, as one finding line with the axis `Host cost`. Under the line, state when the cost is paid, what it grows with (DOM size, rule count, event rate, note length), and the cheaper form. Read these classes:
>
> - **Selectors.** A rule of a plugin stylesheet is matched in every window. Read the compiled selector of each new rule and of each new class variant, not the class name. Check that the right-most compound is a ZotLit class, that an ancestor condition is a class, an attribute or `:focus-within` on a ZotLit element, and that `:has()` is on a compound outside `:is()`, `:where()` and `:not()`. Report a universal selector under a `body` class and a rule whose subject is host DOM. Cite `apps/obsidian/policies/tailwind-first.md`.
> - **Listeners.** A listener on `window`, `document`, the workspace, the vault or the metadata cache that stays registered while no ZotLit UI is open: report the work of one event, and the registration scoped to the open view or the active gesture.
> - **Observers.** A `MutationObserver` with `subtree` on host DOM, and a `ResizeObserver` or `IntersectionObserver` that outlives its view: report the root, the options and the lifetime.
> - **Style and layout reads.** `getComputedStyle`, `getBoundingClientRect` and `offset*` or `scroll*` reads in a handler of a host event or in a loop over elements, where each read forces a recalculation after a write.
> - **Per-note work.** A Markdown post-processor, an editor extension or a code block processor: report the work of one call for a note that holds no ZotLit content.
>
> A finding is `Important` only with a measurement that shows the cost, such as a failed `pnpm check:bundle` or the time of one host operation with the change and without it. Every other finding is a `Nit`. Under 400 words.

## Why the position of `:has()` matters

Tailwind compiles `group-has-*` and `in-[…:has()]` to `:has()` inside `:is()` before a descendant combinator. Chromium keeps one invalidation set for `:has()` for the whole document, and this form marks it "all descendants". Each `:has()` anchor of any rule, such as a `body:has(…)` rule of a theme, then recalculates its full subtree after each insert, in a vault with no ZotLit view open (#772). A child combinator and `:not()` in place of `:is()` cost the same. A sibling combinator (`peer-has-*`) and `:has()` on a compound outside `:is()` measure no cost.

## Measure a selector

`pnpm check:bundle` builds the plugins and prints, for each shipped stylesheet, the time of one forced style recalculation after an insert with the sheet on, divided by the time with the sheet off. `packages/scripts/lib/style-recalc.ts` owns the measure and its limit.
