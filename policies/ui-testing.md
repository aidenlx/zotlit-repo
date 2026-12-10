# UI testing

Build **humble views**: keep components thin and move presentation decisions, conditional branches, and state transitions into pure functions and Effect view-atom stores. Test those decisions in Node (`@effect/vitest`, zero DOM), and prove real UI behavior in the running app.

- **Decision matrices in Node:** Test what entries exist, what labels or badges appear, what state applies, and why a control is disabled or blocked by calling the pure presentation function or store transition directly. Keep the input matrix at the owning function, store, or service; repeat zero lower-level matrices in UI tests.
- **Running-app proof:** Prove view wiring, user gestures, real focus, Tab order, Obsidian `Menu` and popovers, `Scope`/keymap routing, pop-out windows, CodeMirror/Reading/Live Preview rendering, layout, and CSS in Obsidian:
  - **Maintained `*.e2e.ts` journey** (extend the feature's area file in `packages/e2e/src/`): user workflows, view-to-action wiring, interactive host behavior (focus, Tab order, menus, popovers, keyboard shortcuts, pop-out windows), and behavioral bug fixes.
  - **`pnpm ui-diff` scene:** visual layout, typography, and light/dark theme appearance.
  - **One-off `/obsidian-debug` check:** exploratory diagnosis and cosmetic tweaks with no behavioral invariant.
- **Simulated DOM (`happy-dom`, `jsdom`, and any custom wrapper around them):** Permitted only in the workspaces listed in `packages/scripts/lib/test-policy.ts`, and only for two narrow cases:
  1. **DOM-output contracts** where the DOM or CodeMirror tree is the direct transformation output (CodeMirror 6 extensions, Markdown/HTML post-processors, vanilla-DOM renderers) and combinatorial inputs belong in fast Node-hosted tests.
  2. **Reusable headless UI primitives** in `packages/ui` and `packages/obsidian-kit` verifying their own DOM and ARIA semantics.

  Keep feature views out of simulated DOM (enforced by `zotlit-tests/no-mounted-view-test`), and prove Obsidian host primitives (`Menu` timers, `Scope` stacks, `keymap`, focus restoration, layout, CSS) in the running app. Docs-site UI follows the same split: pure Node functions plus E2E or a browser check (`apps/docs` runs zero simulated-DOM tests).

- **Semantic assertions and theme hooks:** In an allowed simulated-DOM test, assert what an element does or says (text, role, state, or data attributes); locate Obsidian or CodeMirror elements by role, data attribute, or a host class listed in `packages/config/oxlint-host-classes.ts`. Assert classes and markup in `*.e2e.ts` (enforced by `zotlit-tests/no-class-assertion` and `zotlit-tests/no-markup-assertion`). For public theme hooks, pin literal `"zt-..."` names in `packages/plugin-kernel/src/theme-hooks.test.ts` and assert surface application through `themeHook` (`packages/plugin-kernel/src/theme-hooks.ts`) in `*.e2e.ts` or an allowed DOM-output test.
- **DOM completion signals:** Await a model or store completion signal in Node or `obRunUntil` in `*.e2e.ts` ([Test timing](test-timing.md)). Avoid `MutationObserver` (enforced by `zotlit-tests/no-mutation-observer`) and DOM-polling waits in simulated DOM (`happy-dom` weakly retains observer callbacks and drops wakeups on GC).
