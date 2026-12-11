---
name: verify-sync-schedule-models
description: "Check a change to when the online library syncs or connects to the Zotero stream against the TLA+ models SyncSchedule and LibraryStream in packages/plugin-services/models. Use when a change touches a file that this skill lists as covered, a model, a config or MANIFEST.md, or when a model check fails."
---

# Verify the sync schedule models

ZotLit reads the library of a user from the Zotero Web API of another organisation, so the count of syncs and stream connections must stay in a known range in each state that a user can reach. Two TLA+ models describe the code that decides when a sync or a connection starts. A test checks the cases that someone wrote; a model check tries every order of the modelled steps.

- **SyncSchedule** (one step: 5 minutes): the schedule, the recovery after a failed sync, the 60-minute timer, the user's Sync now, and the stream as signals.
- **LibraryStream** (one step: 10 seconds): one stream session: connect, subscribe, close, the waits, a refused key (4403), a rate limit (4429), the user away.

## The promises

Each rule is one promise. The harm of a break is in brackets.

| Promise | Rules |
| --- | --- |
| 1. Each sync has a cause: the plugin start, a change that the stream reports (a real change, a subscription after a failure, a refused key), the 60-minute timer after 60 minutes with no subscription, a recovery, or the user's Sync now. A change that comes before or during a sync gets one more sync. (A sync with no cause sends requests for nothing; a lost change leaves the library old.) | SyncHasCause, ChangeServed |
| 2. At most one recovery waits. Its wait is 5 minutes after the first failed sync, 2 times longer for each failed sync in a row after the last recovery, to 60 minutes; a good sync ends it. (More waits make more syncs each hour.) | OneRecovery, RecoveryWaits |
| 3. After a close, the stream connects again after 10 s, 2 times longer for each close in a row, to 10 minutes; the count goes back only after a subscription of 10 minutes. After a 4429 it waits at least 1 minute; after a 4403 it waits for a good sync, then the backoff. (A fast reconnect makes connections and syncs without limit.) | BackoffKept |
| 4. While the user is not active, no sync and no connection starts, except the first sync and the first connection at plugin start. An open socket stays open. (Requests for a user who reads nothing.) | InactiveNoSync, InactiveNoConnect |
| 5. In each 60 minutes: at most 23 connections; the session itself reports at most 23 changes (a refused key, a subscription after a failure); at most 8 + 2 x C syncs that ZotLit starts on its own, where C is the count of changes that the stream reports in those 60 minutes (checked for C up to 2). Real changes of the library have no bound by design: each one makes a sync. (A storm of requests.) | ConnectBound, ResyncBound, HourBound |

TimersMerge and OneSyncAtReturn are not promises: they hold the notes of the verifier of #1117, and their observation rows break them on purpose.

## Covered code

Sync commit: `1757c902a` on `next`. At this commit the models describe the code below. Paths are under `packages/plugin-services/src/obsidian/library-source/`.

| Model | File | What the model describes |
| --- | --- | --- |
| SyncSchedule | `schedule.ts` | `runSyncSchedule`: the Plan (`due`, `active`, `subscribed`, `failures`), the first `run`, the loop `until(due && active)`, the 60-minute fiber (`NO_STREAM_INTERVAL`), the recovery fiber (`recoveryDelay`, `RECOVERY_DELAY`, `LONGEST_RECOVERY_DELAY`), the synced fiber |
| SyncSchedule | `service.ts` | `syncStep` (a due sync joins the running sync through `runs.current`), `beginSync` (`goodSyncs` + 1 after a good sync), `syncNow`, and the wiring of `userActivity`, `libraryStream` and `runSyncSchedule(syncStep(true), …)` |
| SyncSchedule | `sync-run.ts` | `makeSyncRuns`: `begin` and `current`, one sync of a Worker at a time |
| LibraryStream; SyncSchedule as signals | `library-stream.ts` | `session`: `handle` (`subscriptionsCreated`, `changed` after a failure), the loop of `connection`, `delayAfter` (`FIRST_RETRY`, `LONGEST_RETRY`, `RATE_LIMIT_WAIT`), the reset of `failures` after a subscription of `LONGEST_RETRY`, the `invalidKey` wait on `ports.synced`, `waitFor(ports.active)` |
| both | `activity.ts` | `userActivity`, as a free on and off |

The models leave out the key change (`Stream.switchMap` in `libraryStream`, `followKey`, `selectKeySecret`), `reconfigure` and `firstSync`, `changesNothing`, `stopSync` and `halt`.

A change touches the covered code when it edits a listed function, constant or fiber, renames or moves one, or adds code that starts a sync, makes a sync due, or opens a socket to the stream.

## Run

```sh
mise run models                                    # every config of the repository, about 30 s with tlx
mise run models -- SyncSchedule LibraryStream      # these two models, about 20 s with tlx
mise run models -- SyncSchedule --keep .scratch/models   # keep each run folder
```

The runner (`packages/scripts/scripts/models.ts`) takes the first of these tools:

1. `STATECHART`, a statechart command.
2. The statechart tool of zotlit-home, with the engine tlx: `ZOTLIT_HOME`, or a `zotlit-home` beside this checkout or beside its primary checkout. `STATECHART_ENGINE=tlc` checks with TLC there.
3. The statechart tool of pstack at the commit that the runner pins, with TLC. It downloads the tool on the first run. GitHub runs this one.

The Models workflow runs the same command when a model, a covered file or the runner changes, and puts a warning on each covered file that the pull request changes. The check is not required. TLC gives the same verdicts and state counts as tlx, about 4 times slower: 76 s against 18 s for these two models on a 12-core Mac.

Read each run folder with the pstack `/statechart` skill: it gives each broken rule as its shortest path in plain words. The `report.md` of the run folder holds the same path.

## After a change to covered code

1. Read the diff of the covered files from the sync commit. For each change, decide: no effect on what the models describe; the model no longer describes the code; the promise changed on purpose (cite the test, comment or commit that says so); or the promise may be broken.
2. Change the model from the code, before you run it. The command reads only the models: a green run before this step proves nothing. One indivisible step of the code stays one action. Where the code allows two orders, enable both actions and let the check try both. A changed wait must stay a whole number of steps (5 minutes in SyncSchedule, 10 seconds in LibraryStream); for a wait that is not, make the step smaller and say what that costs.
3. Change a rule only for a promise that changed on purpose. Never weaken a rule or a model to make a run pass.
4. When a bound moves, find the new tight value: lower the constant of the bound config until it breaks, set the bound row to the last value that holds and its neg row to that value minus 1, and change the numbers in the table above, in MANIFEST.md and in scope.md.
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
