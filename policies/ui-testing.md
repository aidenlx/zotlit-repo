# UI testing

Build **humble views**: keep components thin and move presentation decisions, conditional branches, and state transitions into pure functions and Effect view-atom stores. Test those decisions in Node (`@effect/vitest`, zero DOM), and prove real UI behavior in the running app.

- **Decision matrices in Node:** Test what entries exist, what labels or badges appear, what state applies, and why a control is disabled or blocked by calling the pure presentation function or store transition directly. Keep the input matrix at the owning function, store, or service; repeat zero lower-level matrices in UI tests.
- **Running-app proof:** Prove view wiring, user gestures, real focus, Tab order, Obsidian `Menu` and popovers, `Scope`/keymap routing, pop-out windows, CodeMirror/Reading/Live Preview rendering, layout, and CSS in Obsidian:
  - **Maintained `*.e2e.ts` journey** (extend the feature's area file in `packages/e2e/src/`): user workflows, view-to-action wiring, interactive host behavior (focus, Tab order, menus, popovers, keyboard shortcuts, pop-out windows), and behavioral bug fixes.
  - **`pnpm ui-diff` scene:** visual layout, typography, and light/dark theme appearance.
  - **One-off `/obsidian-debug` check:** exploratory diagnosis and cosmetic tweaks with no behavioral invariant.
- **Simulated DOM (`happy-dom`, `jsdom`, and any custom wrapper around them):** Only for two narrow cases:
  1. **DOM-output contracts** where the DOM or CodeMirror tree is the direct transformation output (CodeMirror 6 extensions, Markdown/HTML post-processors, vanilla-DOM renderers) and combinatorial inputs belong in fast Node-hosted tests.
  2. **Reusable headless UI primitives** in `packages/ui` and `packages/obsidian-kit` verifying their own DOM and ARIA semantics.

  Prove Obsidian host primitives (`Menu` timers, `Scope` stacks, `keymap`, focus restoration, layout, CSS) in the running app. Docs-site UI follows the same split: pure Node functions plus E2E or a browser check (zotlit-site runs zero simulated-DOM tests).
