# Welcome banner

The Welcome banner at the top of the Library View lists the setup steps. After setup is done or after an upgrade, it folds the steps behind a "Show steps" control and remembers the user's choice.

## Sub-features

- `welcome-steps` lists five setup steps, each with an action button.
- `welcome-fold` folds the steps after setup; "Show steps" and "Hide steps" toggle them.
- `welcome-remember` saves the choice in the setting `welcome.steps-shown`.

## How to get to it (user POV)

- Run "ZotLit: Open Zotero library"; the banner shows on first use and after an upgrade.
- Choose "Welcome & help" in the Library View header.

## Driving it with mise run walk

Preconditions:

- For the folded state, run this before you open the view:

  ```sh
  mise run walk eval '(async () => { const { settings, bridge } = app.plugins.plugins.zotlit.services; bridge.runSync(settings.update({ "welcome.dismissed": true, "welcome.requested": false, "welcome.steps-shown": false, "release.migration-pending": true })); await bridge.runPromise(settings.flush); return "set"; })()'
  ```

  It prints `set`.

- **Open the view.** Run `mise run walk command zotlit:open-library-view`. `look '.workspace-leaf-content[data-type=zotlit-library]'` lists `button "Show steps"`.
- **Show the steps.** Run `mise run walk click '{"role":"button","name":"Show steps"}'`, then `mise run walk sees '{"role":"button","name":"Hide steps"}'`. The step rows show, each with its action button.
- **Proof.** `mise run walk eval '(({ settings, bridge }) => bridge.runSync(settings.current)["welcome.steps-shown"])(app.plugins.plugins.zotlit.services)'` prints `true`.

## Gotchas

- "Welcome & help" opens the banner with its steps open whatever `welcome.steps-shown` holds. Do not use it to prove the saved choice.
- After `reload`, ZotLit clears `release.migration-pending`, so the folded banner does not come back by itself. Set it again before you open the view to see the saved choice.
