---
name: obsidian-debug
description: |
  Drive the running Obsidian instance to verify plugin changes — build, reload, eval, screenshot.
  Use after editing plugin UI or behavior to confirm the change works in the real app, when
  debugging why something looks wrong at runtime, or when another skill says "verify in Obsidian."
  Also use when the user asks to test, check, run, or screenshot the plugin, or to inspect
  desktop Obsidian with CDP, iOS with Safari Web Inspector, or Android with adb and CDP,
  or the Obsidian of an e2e journey's Run Container.
---

# Debug Loop

Drive the running Obsidian app to verify plugin changes against real rendered state. The DOM
is the source of truth.

**iOS** — for a real iPhone, follow [ios.md](ios.md) to attach to the Obsidian WebView, install a
plugin build, run a long measurement, and read start-up time, memory and page kills from the Mac.
Before code depends on an API, the vault ID, storage or memory on Mobile, read
[ios-platform.md](ios-platform.md).

**Android** — follow [android.md](android.md) to set up the global emulator or a USB device, choose
the emulator image for a WebView version (the Mobile floor), attach to the Obsidian WebView and its
Workers, install a plugin build, and read start-up time and memory.

**E2E journey** — to write, update, or debug a journey, hold its Run Container as [Inspect a held run](../../../packages/e2e/AGENTS.md#inspect-a-held-run) tells you.
Run each call in [Loop](#loop) and [DevTools](devtools.md) as
`docker exec <container> node packages/scripts/scripts/<script> …`, with `<container>` and
`<id>` from `held.json`. The guest's Obsidian serves CDP already and takes no Desktop Slot: skip
Vault setup, the hold in Loop, and Teardown.

**UI comparison** — when a change touches plugin UI classes or kit components, run
`pnpm ui-diff <base-ref-or-worktree>` and read its report (`--help` has the steps, scenes and exit
codes). A claim about how a control renders needs a capture or a computed style.

**DevTools** — when the CLI cannot show it (DOM and CSS internals, network, profiles,
breakpoints, popout or settings windows, the main process), follow [devtools.md](devtools.md).

**Driving state** — to change an app config, a ZotLit setting or the Fixture database, read
[Driving state](gotchas.md#driving-state).

On desktop, make every Obsidian CLI call through `packages/scripts/scripts/obsidian-cli.ts`
(written `obsidian-cli.ts` below), from the repo root. Its sibling `obsidian-vault.ts` (written
so below) prepares and removes the Development Vault. It takes the `obsidian` binary's arguments
and always sees the end of a reply — the binary can miss it on macOS and wait until killed.

## Vault setup, once per worktree

1. Run `obsidian-cli.ts version`. It must print Obsidian's version.
2. Read `obsidian-cli.ts --help`, `obsidian-vault.ts --help`, and the
   `<command> --help` of each vault command before you use it.
3. Run `obsidian-vault.ts check`. Vault setup is complete when the command succeeds. Follow its
   recovery instructions when it fails.
4. Build the plugins, then use the live `open` command to prepare this worktree's Development Vault:

```bash
pnpm --filter @zotlit/obsidian build:dev
pnpm exec turbo run build:dev --filter=@zotlit/reader
```

They copy ZotLit and the reader into the vault, and both work on a fresh worktree: ZotLit's bundle
needs no prerequisite build, and the reader's `build:dev` runs its generators first.

Formatted citations read the Resource Pack. Build it with `pnpm --filter @zotlit/resources build:dev`,
then make the open vault read its manifest with
`obsidian-cli.ts --code '(async()=>{await app.plugins.loadManifests();return "loaded"})()' vault=<id>`.
`obsidian-vault.ts open --install zotlit-resources` loads the manifests as part of the open.

An edit to the Fixture Spec or its committed vault-page assets changes the next Fixture build, not
the open Development Vault. Run the live `open` command before you look for those changes.

## Loop

Run Vault setup first, then take the host desktop’s Exclusive Hold for the walk: wrap it in `pnpm desktop-slot run -- …` (a
script of the walk, or `sleep 86400` as a background task while you make the calls);
`pnpm desktop-slot --help` has the exit codes. Each `obsidian-vault.ts` command takes the slot
itself: while your hold from this worktree has it, the command exits 75 and prints the
`ZOTLIT_DESKTOP_SLOT=<token>` prefix that runs it inside your hold. When the hold ends with exit 76,
report that the walk yielded, and hold the slot again after that run. End the walk with
`pnpm desktop-slot status`, which prints each holder as `pid <pid> (<command>) in <worktree>`,
then `pnpm desktop-slot evict <pid>` with the pid of the line that names this worktree; a script of
the walk ends by itself.

Write each call as one plain command with literal values, `vault=<id>` first: `<id>` is the vault
ID `obsidian-vault.ts id` prints, typed out. JS goes through `--code`, or `--js <file>` for
multi-line probes. `=> ` prefixes a result; a failure reads `Error: …` or `Vault not found.`
Confirm the vault: `--code 'app.vault.adapter.basePath'` must print the Development Vault path that
`obsidian-vault.ts --help` reports for this worktree, which `data.json` edits also target.

1. **Build** — the commands of Vault setup step 4. Prefix them with `ZT_VAULT_CASE=<case>` to copy
   into a Vault Case vault, such as `upgrader`. Hot Reload loads each bundle the moment it lands,
   so check the base build before the first rebuild.
2. **Reload** — `obsidian-cli.ts vault=<id> plugin:reload id=zotlit`. A leaf or embed open across
   the reload keeps the old build's DOM: run `leaf.rebuildView()` on each ZotLit leaf or the note
   holding the embed, or open a fresh one.
3. **Open** — `obsidian-cli.ts vault=<id> command id=zotlit:<cmd>` (`commands filter=zotlit` lists
   them), or `--code` to mount a view in a specific split.
4. **Probe** — `obsidian-cli.ts --no-throttle --code '…' vault=<id>` with `getComputedStyle(el)` /
   `el.getBoundingClientRect()` to assert what rendered. It is the only way to catch a state that
   expires on its own — a flash class is gone by the time the capture lands.
5. **Screenshot** — `--no-throttle --shot <file> --selector <css>` for the surface under test, or
   `dev:screenshot path=<abs>` (absolute path required) for the whole window. Save inside the
   workspace. Answer a colour question — a fade, a blend, a border — with `--sample`, not by eye.
6. **Errors** — `obsidian-cli.ts vault=<id> dev:errors` / `dev:console`.

## Teardown

After you release the hold, close what the check opened, in this order:

1. `pnpm fixture stop` — closes a Paired Zotero that `pnpm fixture open` left running.
2. `obsidian-vault.ts remove --purge` — removes the Development Vault.

## Gotchas

Read [gotchas.md](gotchas.md) before a probe that sends input, needs focus, drives a menu or a
CodeMirror editor, times a run in a hidden window, reads the active Zotero paths, or points the
plugin at another data directory (a data fork, a Stress Build).

- **Settings land in their own window.** `app.setting.open()` renders into a separate Electron
  window by default since 1.13.4, and `--code`, `dev:dom`, and `dev:screenshot` address the main
  one, so settings read as never opened.
  [Verifying on screen](../obsidian-settings/references/navigation-and-popout.md#verifying-on-screen)
  brings the modal back into the main window, or reaches the separate window.
- **Async work in `--code`.** `--code` and `--js` code has no top-level `await`. Return the promise from an async IIFE; the CLI prints the settled value. Hold the
  leaf from `getLeaf(...)` and `revealLeaf(it)` in the same call; re-querying `getLeavesOfType(...)`
  after an async `setViewState` races and returns `[]`.
- **Stale screenshots.** A capture right after reload or `revealLeaf` may show old DOM. When it
  disagrees with a `--code` DOM or computed-style query, the query wins; re-shoot. A DevTools window over Obsidian can steal the capture: close it.
