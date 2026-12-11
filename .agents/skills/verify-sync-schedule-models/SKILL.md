---
name: verify-sync-schedule-models
description: "Check a change to when the online library syncs or connects to the Zotero stream against the TLA+ models SyncSchedule and LibraryStream in packages/plugin-services/models. Use when a change touches a file that this skill lists as covered, a model, a config or MANIFEST.md, or when a model check fails."
---

# Verify the sync schedule models

ZotLit reads the library of a user from the Zotero Web API of another organisation, so the count of syncs and stream connections must stay in a known range in each state that a user can reach. Two TLA+ models describe the code that decides when a sync or a connection starts.

- **SyncSchedule** (one step: 5 minutes): the schedule, the recovery, the 60-minute timer, Sync now, and the stream as signals.
- **LibraryStream** (one step: 10 seconds): one stream session: connect, subscribe, close, the waits, 4403, 4429, the user away.

## The promises

Each rule is one promise to the user. Read [promises.md](promises.md) before you judge a change: the promises, their harms and bounds, the two defects of 2a6fcfbd0 that are fixed (RecoveryWaits, ChangeServed), the actions that can break each rule, and the ghosts of the promises.

## Covered code

Sync commit: `11ed5264a` on `next`. At this commit the models describe the code below. Paths are under `packages/plugin-services/src/obsidian/library-source/`.

| Model | File | What the model describes |
| --- | --- | --- |
| SyncSchedule | `schedule.ts` | `runSyncSchedule`: the Plan (`due`, `changed`, `active`, `subscribed`, `failures`), the first `run`, the loop `until(due && active)` and its `onJoin`, the 60-minute fiber (`NO_STREAM_INTERVAL`), the recovery fiber (`recoveryDelay`, `RECOVERY_DELAY`, `LONGEST_RECOVERY_DELAY`, `failuresAtFire`), the synced fiber |
| SyncSchedule | `service.ts` | `syncStep` (a due sync joins the running sync through `runs.current`, after `onJoin`), `beginSync` (`goodSyncs` + 1 after a good sync), `syncNow`, and the wiring of `userActivity`, `libraryStream` and `runSyncSchedule((onJoin) => syncStep(true, onJoin), …)` |
| SyncSchedule | `sync-run.ts` | `makeSyncRuns`: `begin` and `current`, one sync of a Worker at a time |
| LibraryStream; SyncSchedule as signals | `library-stream.ts` | `session`: `handle` (`subscriptionsCreated`, `changed` after a failure), the loop of `connection`, `delayAfter` (`FIRST_RETRY`, `LONGEST_RETRY`, `RATE_LIMIT_WAIT`), the reset of `failures` after a subscription of `LONGEST_RETRY`, the `invalidKey` wait on `ports.synced`, `waitFor(ports.active)` |
| both | `activity.ts` | `userActivity`, as a free on and off |

A change touches the covered code when it edits a listed function, constant or fiber, renames or moves one, or adds code that starts a sync, makes a sync due, or opens a socket to the stream.

## Run

```sh
mise run models                                    # every config, about 25 s with tlx
mise run models -- SyncSchedule LibraryStream      # these two models, about 10 s with tlx
mise run models -- SyncSchedule --keep .scratch/models   # keep each run folder
```

The runner (`packages/scripts/scripts/models.ts`) prints the tool that it uses: `STATECHART`; else the statechart tool of zotlit-home with tlx (`STATECHART_ENGINE=tlc` for TLC); else the pinned pstack tool with TLC. The Models workflow of GitHub runs the pstack tool when a model, a covered file or the runner changes.

Read each run folder with the pstack `/statechart` skill; its `report.md` gives each broken rule as its shortest path.

## After a change to covered code

1. Read the diff of the covered files from the sync commit. For each change, decide: no effect on what the models describe; the model no longer describes the code; the promise changed on purpose (cite the test, comment or commit that says so); or the promise may be broken.
2. Change the model from the code, before you run it. A green run before this step proves nothing. One indivisible step of the code stays one action. Where the code allows two orders, enable both actions and let the check try both. An action that starts a sync or a connection, or makes a sync due, writes the variable of each rule that guards it (the cause, `active`, the wait, the window), also where a guard of the code keeps it true: then a removed guard breaks the rule. Keep the table of promises.md in step. A changed wait must stay a whole number of steps (5 minutes in SyncSchedule, 10 seconds in LibraryStream); for a wait that is not, make the step smaller and say what that costs.
3. Change a rule only for a promise that changed on purpose. Never weaken a rule or a model to make a run pass.
4. When a bound moves, up or down (its neg row then holds), lower its constant until the bound config breaks: the last value that holds is the bound, and its neg row takes that value minus 1. Change the numbers in promises.md and MANIFEST.md.
5. Update MANIFEST.md for each config whose role or expected verdict changes, and run the two models. For a change that touches RecoveryWaits or ChangeServed, check that its neg control of 2a6fcfbd0 breaks on the path of promises.md. Then run `pnpm exec oxfmt packages/plugin-services/models/MANIFEST.md`.
6. When the check passes, break the new code the way the rule guards against, and confirm that a neg control breaks the rule. Add one when none does.
7. Move the sync commit to a commit on `next` only after you confirmed that the models describe the code there.

## A failed check: a defect or a wrong model

Replay the shortest path against the code, one action at a time. `schedule.test.ts` drives `runSyncSchedule` with `TestClock`, a held sync and stream signals; `library-stream.test.ts` drives the session with a fake socket. Reproduce a path there with a test that you run and do not commit: `pnpm --filter @zotlit/plugin-services exec vitest run src/obsidian/library-source`.

- A step that cannot happen in the code means the model is wrong. Fix the model from the code and say what was wrong.
- When every step can happen, the code has a defect. Report the path in the code's words and the harm in one sentence. Change product code only when the user asks.
  - A defect in a change under review: report it to the author, and keep the model edit out of `next` until the change is fixed. A broken bound rule is the report; there is no new bound to find.
  - A defect in code that is on `next`: keep the model edit, add a constant whose code value keeps the defect, and record a code defect row that checks only the broken rule and a `-fixed` row that sets the proposed fix. Move the broken rule out of the design row, so that the design row still checks every other rule on the code. When the fix lands, set the constant to the fixed value in each row, check the rule in the design row again, make the code defect row a neg control named after the commit of the defect, and delete the `-fixed` row, as SyncSchedule-neg-2a6fcfbd0-rearm and SyncSchedule-neg-2a6fcfbd0-join show.

A config that expects `breaks` and now holds has lost its ability to fail: find what made the rule unreachable before you change the Expected column.

## Scope

[scope.md](scope.md) gives the bounds, what the models hide, assume and leave out, and what no rule sees: read it before you trust a pass. The main gaps: the key change, the times inside one 5-minute step, and changes beyond 2 in the 60 minutes of HourBound.

For drift that built up over many commits, run the pstack `/maintain-formal-verification-skill` with this skill as its input.
