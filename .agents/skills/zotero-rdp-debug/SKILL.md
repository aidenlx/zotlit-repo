---
name: zotero-rdp-debug
description: Evaluate code in the running Zotero over RDP. Use to inspect the runtime state of the Zotero plugin, an observer or notifier that misfires, its outbound HTTP, or the Paired Zotero of an e2e journey's Run Container.
---

# Debug the Zotero plugin over RDP

Source tells you what should happen; the running app tells you what does. Evaluate in
Zotero's parent process with `packages/scripts/scripts/zotero-rdp.ts` (written `zotero-rdp.ts`
below), run from the repo root.

**E2E journey** — to write or update a journey, or to see why a paired case fails, hold its
Run Container with `--project=paired` as
[Inspect a held run](../../../packages/e2e/AGENTS.md#inspect-a-held-run) tells you, in place
of steps 2 and 4. Probe with `docker exec <container> node packages/scripts/scripts/zotero-rdp.ts
--port <zoteroPort> '<expression>'`, with both values from `held.json`. To drive a workflow yourself with no journey, run
`mise run walk start --paired`, which prints this command with both values filled in. Probe `Zotero.version`
first: the guest runs the pinned Zotero, and API names follow that version.

1. **Contract** — run `zotero-rdp.ts --help`. Done when you know how it finds the port, how
   to write a sync and an async expression, and what its exit codes mean.
2. **Paired Run** — reuse a running one: the Fixture database admits one Zotero, so a second
   launch fails. Otherwise start one in the background — it keeps running after readiness
   (prerequisites: `docs/fixture.md`, "Run a Paired Run"):
   `pnpm fixture dev > .scratch/fixture-dev.log 2>&1 &`. It holds a Desktop Slot while it runs, so it also wraps the walk (`pnpm desktop-slot --help` gives exits 75 and 76); after exit 76, start it again once that run ends. Done when `zotero-rdp.ts 'Zotero.version'` prints a version — the
   Fixture's Zotero, which can differ from the source checkout.
   For a question that needs no Fixture library (an empty library, an add-on build, another
   Zotero version, a second Zotero), start one on its own profile with
   `pnpm zotero-profile open <name>` instead; its `--help` has the add-on option, the port and
   the stop command. Start Zotero for a harness of your own with this command too: it gives
   the profile the prefs that keep start pages out of the user's browser.
3. **Probe** — evaluate until the runtime answers your question. Eval can also drive the app
   (open readers, select tabs, save items) and fires the same notifiers and observers as a
   user action does.
4. **Stop** — once the question is answered, stop a Paired Run you started. Send SIGINT to
   the whole process group of `pnpm fixture dev`, as `Ctrl-C` does:
   `kill -INT -- -<pgid>`. SIGINT to the inner `fixture.ts` process alone leaves the run and
   its Zotero up. Close a Paired Zotero that `pnpm fixture open` started with
   `pnpm fixture stop`. Leave a reused run up. Done when `zotero-rdp.ts 'Zotero.version'` reports
   no live Paired Run.

## Gotchas

- **An observer that never fires:** confirm in the Zotero source that `Zotero.Notifier.trigger`
  runs for that event and type.
- `zotero-rdp.ts` refuses a literal `extensions.*` key without the global flag. A key in a variable or a joined string passes that check, so give `true` there too.

## Outbound HTTP

When the question is whether a notification leaves Zotero, follow
[capture-server.md](capture-server.md).
