# UI testing

Build **humble views**: keep components thin and move presentation decisions, conditional branches, and state transitions into pure functions and Effect view-atom stores. Test those decisions in Node (`@effect/vitest`, zero DOM), and prove real UI behavior in the running app.

- **Decision matrices in Node:** Test what entries exist, what state applies, and why a control is disabled or blocked by calling the pure presentation function or store transition directly, and assert its typed value (a tag, a key, a flag), not the text or the look that the view makes of it. Keep the input matrix at the owning function, store, or service.
- **Running-app proof:** Prove in Obsidian what only the running app does:
  - **Maintained `*.e2e.ts` journey** (extend the feature's area file in `packages/e2e/src/`): one full user workflow of a feature, with the outcome of the task as its assertions, and behavioral bug fixes. A journey does not check what each control shows or does on its way.
  - **`pnpm ui-diff` scene** (`--target zotero` for the settings pane in Zotero): a human review of the layout, the typography and the light and dark themes. No test asserts them.
  - **One-off `/obsidian-debug` check:** exploratory diagnosis and cosmetic tweaks with no behavioral invariant.
- **Simulated DOM (`happy-dom`, `jsdom`, and any custom wrapper around them):** Only for two narrow cases:
  1. **DOM-output contracts** where the DOM or CodeMirror tree is the direct transformation output (CodeMirror 6 extensions, Markdown/HTML post-processors, vanilla-DOM renderers) and combinatorial inputs belong in fast Node-hosted tests. Such a test asserts the structure that the transform makes: its elements, roles, data attributes and links. Test the text that the transform carries over from its input at the step below the DOM, on its string or tree output (`zotlit-tests/no-ui-surface-assertion`).
  2. **Reusable headless UI primitives** in `packages/ui` and `packages/obsidian-kit` verifying their own DOM and ARIA semantics.

  Prove Obsidian host primitives (`Menu` timers, `Scope` stacks, `keymap`, focus restoration, layout, CSS) in the running app. Docs-site UI follows the same split: pure Node functions plus E2E or a browser check (zotlit-site runs zero simulated-DOM tests).
