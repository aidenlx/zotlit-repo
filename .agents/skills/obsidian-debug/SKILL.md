---
name: obsidian-debug
description: Drive Obsidian in a Run Container to evaluate, probe and screenshot the plugin. Use to check a plugin change in the real app, to find why something looks wrong at runtime, or to inspect the Obsidian of a held e2e run.
---

# Debug Loop

Drive the Obsidian of a Run Container to verify plugin changes. The DOM is the source of truth.

The Run Container is a Docker guest with its own Obsidian on its own display. It takes no
Desktop Slot and keeps the host's Obsidian, the maintainer's own app, out of the check.

**Phone or emulator** — use [obsidian-debug-mobile](../obsidian-debug-mobile/SKILL.md).

**Host check** — when a problem shows only in the host's Obsidian and a Run Container does not
reproduce it, follow [host.md](host.md).

**UI comparison** — when a change touches plugin UI classes or kit components, run
`pnpm ui-diff <base-ref-or-worktree>` and read its report (`--help` has the steps, scenes and exit
codes). It captures in the host's Obsidian, so it is a host check: follow [host.md](host.md). A claim
about how a control renders needs a capture or a computed style.

**DevTools** — when the CLI cannot show it (DOM and CSS internals, network, profiles,
breakpoints, popout or settings windows, the main process), follow [devtools.md](devtools.md).

**Driving state** — to change an app config, a ZotLit setting or the Fixture database, read
[Driving state](gotchas.md#driving-state).

## Start a guest

Pick the guest that reaches the state:

- **Fixture vault** — `mise run walk start`, or `mise run walk start --paired` to also start
  Zotero on the same library. `/verify-zotlit-plugin` (Launch and Doctor) has the ready line and
  the exit codes.
- **A journey's state, or a Vault Case** — hold a run of the journey that reaches it, as
  [Inspect a held run](../../../packages/e2e/AGENTS.md#inspect-a-held-run) says.
  `rg -- --vault-case packages/e2e/src` lists the journeys that open a Vault Case.

The guest is ready when you have two literal values:

- `<container>`: `container` of `.scratch/walk/current.json`, or of `held.json` for a held run.
- `<id>`: `vault` of `.scratch/walk/current.json`, or the vault id of `held.json`.

The guest builds the plugins and the Fixture from the files of its start. After a code edit or a
Fixture Spec edit, `mise run walk stop` (or delete `held.json` and let the run end), then start a
new guest.

## Loop

Run every call in the guest, from the guest's worktree, through
`packages/scripts/scripts/obsidian-cli.ts` (written `obsidian-cli.ts` below):

```bash
docker exec <container> node packages/scripts/scripts/obsidian-cli.ts [--option …] vault=<id> [command …]
```

Write each call as one plain command with literal values, every `--` option before `vault=<id>`:
after it, the CLI reads `--code` as a command name. Read `obsidian-cli.ts --help` before the first
call.

1. **Confirm** — `obsidian-cli.ts --code 'app.vault.getName()' vault=<id>` prints
   `e2e-fixture-vault-worktree` (`e2e-paired-vault-worktree` in a paired walk), and
   `--code 'app.plugins.plugins.zotlit?.manifest.version ?? null'` prints a version, not `null`.
2. **Open** — `obsidian-cli.ts vault=<id> command id=zotlit:<cmd>` (`commands filter=zotlit` lists
   them), or `--code` to mount a view in a specific split.
3. **Probe** — `obsidian-cli.ts --no-throttle --code '…' vault=<id>` with `getComputedStyle(el)` /
   `el.getBoundingClientRect()` to assert what rendered. It is the only way to catch a state that
   expires on its own — a flash class is gone by the time the capture lands. Keep a secret out of
   `--code` and `--js`: Obsidian writes the code of each `eval` to its `obsidian.log`.
   Read a secret in the page with `app.secretStorage.getSecret(<id>)`.
4. **Screenshot** — `--no-throttle --shot /results/<name>.png --selector <css>` for the surface
   under test, or `dev:screenshot path=/results/<name>.png` for the whole window. `/results` of the
   guest is the folder `results` of `.scratch/walk/current.json`, or the held run's evidence folder:
   read the PNG there. Answer a colour question — a fade, a blend, a border — with
   `--sample`, not by eye.
5. **Errors** — `obsidian-cli.ts vault=<id> dev:errors`, or `dev:console` after
   `obsidian-cli.ts vault=<id> dev:debug on`.

For the whole display, OS input or windows, use `scrot`, `xdotool` or `xwininfo` in the guest.

## Teardown

`mise run walk stop`, or delete `held.json` for a held run. Docker removes the container.

## Gotchas

Read [gotchas.md](gotchas.md) before a probe that sends input, needs focus, drives a menu or a
CodeMirror editor, times a run, reads the active Zotero paths, or points the plugin at another
data directory (a data fork, a Stress Build).

- **Settings land in their own window.** `app.setting.open()` renders into a separate Electron
  window by default since 1.13.4, and `--code`, `dev:dom`, and `dev:screenshot` address the main
  one, so settings read as never opened.
  [Verifying on screen](../obsidian-settings/references/navigation-and-popout.md#verifying-on-screen)
  brings the modal back into the main window, or reaches the separate window.
- **Async work in `--code`.** Obsidian's `eval` awaits the value: an expression with `await`
  prints its settled value, and several statements with `await` print only what they `return`. Hold the
  leaf from `getLeaf(...)` and `revealLeaf(it)` in the same call; re-querying `getLeavesOfType(...)`
  after an async `setViewState` races and returns `[]`.
- **Stale screenshots.** A capture right after a reload or `revealLeaf` may show old DOM. When it
  disagrees with a `--code` DOM or computed-style query, the query wins; re-shoot.
