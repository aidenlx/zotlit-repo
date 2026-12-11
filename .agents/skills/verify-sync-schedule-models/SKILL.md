---
name: verify-sync-schedule-models
description: "Check a change to when the online library syncs or connects to the Zotero stream against the TLA+ models SyncSchedule and LibraryStream in packages/plugin-services/models. Use when a change touches a file that this skill lists as covered, a model, a config or MANIFEST.md, or when a model check fails."
---

# Verify the sync schedule models

ZotLit reads the library of a user from the Zotero Web API of another organisation, so the count of syncs and stream connections must stay in a known range in each state that a user can reach. Two TLA+ models describe the code that decides when a sync or a connection starts.

- **SyncSchedule** (one step: 5 minutes): the schedule, the recovery, the 60-minute timer, Sync now, and the stream as signals.
- **LibraryStream** (one step: 10 seconds): one stream session: connect, subscribe, close, the waits, 4403, 4429, the user away.

## The promises

Each rule is one promise to the user: plain sentences, harms and bound numbers are in [promises.md](promises.md). Read it before you judge a change. In short: each sync has a cause (SyncHasCause, ChangeServed); one recovery waits, and its wait doubles (OneRecovery, RecoveryWaits); the stream backs off (BackoffKept); an inactive user costs nothing (InactiveNoSync, InactiveNoConnect); each 60 minutes stay under a bound (HourBound, ConnectBound, ResyncBound). TimersMerge and OneSyncAtReturn hold notes of a verifier, not promises.

## Covered code

Sync commit: `1757c902a` on `next`. At this commit the models describe the code below. Paths are under `packages/plugin-services/src/obsidian/library-source/`.

| Model | File | What the model describes |
| --- | --- | --- |
| SyncSchedule | `schedule.ts` | `runSyncSchedule`: the Plan (`due`, `active`, `subscribed`, `failures`), the first `run`, the loop `until(due && active)`, the 60-minute fiber (`NO_STREAM_INTERVAL`), the recovery fiber (`recoveryDelay`, `RECOVERY_DELAY`, `LONGEST_RECOVERY_DELAY`), the synced fiber |
| SyncSchedule | `service.ts` | `syncStep` (a due sync joins the running sync through `runs.current`), `beginSync` (`goodSyncs` + 1 after a good sync), `syncNow`, and the wiring of `userActivity`, `libraryStream` and `runSyncSchedule(syncStep(true), …)` |
| SyncSchedule | `sync-run.ts` | `makeSyncRuns`: `begin` and `current`, one sync of a Worker at a time |
| LibraryStream; SyncSchedule as signals | `library-stream.ts` | `session`: `handle` (`subscriptionsCreated`, `changed` after a failure), the loop of `connection`, `delayAfter` (`FIRST_RETRY`, `LONGEST_RETRY`, `RATE_LIMIT_WAIT`), the reset of `failures` after a subscription of `LONGEST_RETRY`, the `invalidKey` wait on `ports.synced`, `waitFor(ports.active)` |
| both | `activity.ts` | `userActivity`, as a free on and off |

A change touches the covered code when it edits a listed function, constant or fiber, renames or moves one, or adds code that starts a sync, makes a sync due, or opens a socket to the stream.

## Run

```sh
mise run models                                    # every config of the repository, about 30 s with tlx
mise run models -- SyncSchedule LibraryStream      # these two models, about 20 s with tlx
mise run models -- SyncSchedule --keep .scratch/models   # keep each run folder
```

The runner (`packages/scripts/scripts/models.ts`) prints the tool that it uses: the command in `STATECHART`; else the statechart tool of zotlit-home with tlx (`ZOTLIT_HOME`, or `zotlit-home` beside this checkout or its primary checkout; `STATECHART_ENGINE=tlc` checks with TLC there); else the pinned pstack tool with TLC, which it downloads. GitHub has no zotlit-home: the Models workflow runs the pstack tool when a model, a covered file or the runner changes, and warns on each covered file that the pull request changes. TLC gives the same verdicts, about 4 times slower.

Read each run folder with the pstack `/statechart` skill: it gives each broken rule as its shortest path in plain words. The `report.md` of the run folder holds the same path.

## After a change to covered code

1. Read the diff of the covered files from the sync commit. For each change, decide: no effect on what the models describe; the model no longer describes the code; the promise changed on purpose (cite the test, comment or commit that says so); or the promise may be broken.
2. Change the model from the code, before you run it. A green run before this step proves nothing. One indivisible step of the code stays one action. Where the code allows two orders, enable both actions and let the check try both. A changed wait must stay a whole number of steps (5 minutes in SyncSchedule, 10 seconds in LibraryStream); for a wait that is not, make the step smaller and say what that costs.
3. Change a rule only for a promise that changed on purpose. Never weaken a rule or a model to make a run pass.
4. When a bound moves, lower its constant until the bound config breaks: the last value that holds is the bound, and its neg row takes that value minus 1. Change the numbers in promises.md and MANIFEST.md.
5. Update MANIFEST.md for each config whose role or expected verdict changes, and run the two models. Then run `pnpm exec oxfmt packages/plugin-services/models/MANIFEST.md`.
6. When the check passes, break the new code the way the rule guards against, and confirm that a neg control breaks the rule. Add one when none does.
7. Move the sync commit to a commit on `next` only after you confirmed that the models describe the code there.

## A failed check: a defect or a wrong model

Replay the shortest path against the code, one action at a time. `schedule.test.ts` drives `runSyncSchedule` with `TestClock`, a held sync and stream signals; `library-stream.test.ts` drives the session with a fake socket. Reproduce a path there with a test that you run and do not commit.

- A step that cannot happen in the code means the model is wrong. Fix the model from the code and say what was wrong.
- When every step can happen, the code has a defect. Report the path in the code's words and the harm in one sentence. Change product code only when the user asks.
  - A defect in a change under review: report it to the author, and keep the model edit out of `next` until the change is fixed. A broken bound rule is the report; there is no new bound to find.
  - A defect in code that is on `next`: keep the model edit, add a constant whose code value keeps the defect, and record a code defect row that checks only the broken rule and a `-fixed` row that sets the proposed fix, as SyncSchedule-defect-rearm does. Move the broken rule out of the design row, so that the design row still checks every other rule on the code.

A config that expects `breaks` and now holds has lost its ability to fail: find what made the rule unreachable before you change the Expected column.

## Scope

[scope.md](scope.md) gives the bounds, what the steps of time hide, and what the models assume and leave out: read it before you trust a pass. The main gaps: the key change, the times inside one 5-minute step, and changes beyond 2 in the 60 minutes of HourBound.

For drift that built up over many commits, run the pstack `/maintain-formal-verification-skill` with this skill as its input.
