# The promises of the sync schedule models

Each rule of SyncSchedule and LibraryStream is one promise to the user. The harm of a break is in brackets.

| Promise | Rules |
| --- | --- |
| 1. Each sync has a cause: the plugin start, a change that the stream reports (a real change, a subscription after a failure, a refused key), the 60-minute timer after 60 minutes with no subscription, a recovery, or the user's Sync now. A change that the stream reports gets a sync that begins after it. (A sync with no cause sends requests for nothing; a change with no sync after it leaves the library old until the next cause, which can come hours later while the stream is subscribed.) | SyncHasCause, ChangeServed |
| 2. At most one recovery waits. Its wait is 5 minutes after the first failed sync, 2 times longer for each failed sync in a row after the last recovery, to 60 minutes; a good sync ends it. (More waits make more syncs each hour.) | OneRecovery, RecoveryWaits |
| 3. After a close, the stream connects again after 10 s, 2 times longer for each close in a row, to 10 minutes; the count goes back only after a subscription of 10 minutes. After a 4429 it waits at least 1 minute; after a 4403 it waits for a good sync, then the backoff. (A fast reconnect makes connections and syncs without limit.) | BackoffKept |
| 4. While the user is not active, no sync and no connection starts, except the first sync and the first connection at plugin start. An open socket stays open. (Requests for a user who reads nothing.) | InactiveNoSync, InactiveNoConnect |
| 5. In each 60 minutes: at most 23 connections; the session itself reports at most 23 changes (a refused key, a subscription after a failure); at most 8 + 2 x C syncs that ZotLit starts on its own, where C is the count of changes that the stream reports in those 60 minutes (checked for C up to 2). Real changes of the library have no bound by design: each one makes a sync. (A storm of requests.) | ConnectBound, ResyncBound, HourBound |

TimersMerge and OneSyncAtReturn are not promises: they hold the notes of the verifier of #1117, and their observation rows break them on purpose.

## Fixed defects

The code of 2a6fcfbd0 (#1117) broke two rules. The code now keeps both, and a neg control sets the code of 2a6fcfbd0 and breaks each rule (MANIFEST.md). This is the form after the fix of a code defect: each row sets the constant to the fixed value, the design row checks the rule again, the code defect row becomes a neg control named after the commit of the defect, and the `-fixed` row goes.

- **RecoveryWaits** (SyncSchedule-neg-2a6fcfbd0-rearm): a sync fails during a recovery wait. When the recovery fires, `until((now) => now.failures !== failures)` passes at once, so the fiber waits again from the fire with the count of that moment. The next recovery comes one doubling early (10 minutes after the third failure in a row, not 20), and at 60-minute waits a second recovery fires with no failure after the first. The fix: the fire writes `due` and reads `failuresAtFire` in one `SubscriptionRef.modify`, and the fiber waits for `failures !== failuresAtFire`. A read after the write can miss a failure of the recovery sync, and then no recovery waits.
- **ChangeServed** (SyncSchedule-neg-2a6fcfbd0-join): the stream reports a change during Sync now. The loop takes `due`, `syncStep(true)` joins `runs.current`, the sync that began before the change, and `due` is cleared. No sync begins after the change until the next cause. The fix: the Plan records `changed` with `due`, and when `syncStep(true)` joins a sync, `onJoin` sets both again, so the loop begins its own sync when the joined sync ends and the user is active. A join for the timer or a recovery sets nothing.

## The actions that can break each rule

An action that starts a sync or a connection, or makes a sync due, writes the variable of each rule that guards it. Each action below can make its rule false, and the config next to it shows that: the last step of its shortest path is that action. LoopRunsFirst and SessionStarts start the first sync and the first connection: the promises exempt them, and no bound breaks at a first count. Each other action keeps these rules true by its form: for example, a signal of the stream sets `due` together with `changeUnread`.

| Rule | Action: config |
| --- | --- |
| SyncHasCause | LoopTakesDue: SyncSchedule-neg-timerWhileSubscribed |
| OneRecovery | SyncEnds (a failed run forks a recovery): SyncSchedule-neg-ef2184d02 |
| RecoveryWaits | RecoveryFires: SyncSchedule-neg-2a6fcfbd0-rearm; ForkedRecoveryFires: SyncSchedule-neg-ef2184d02 |
| ChangeServed | SyncEnds: SyncSchedule-neg-2a6fcfbd0-join, SyncSchedule-neg-dueAfterRun |
| InactiveNoSync | LoopTakesDue: SyncSchedule-neg-dueIgnoresActive |
| HourBound | LoopTakesDue: SyncSchedule-neg-bound, SyncSchedule-neg-ef2184d02-bound |
| TimersMerge, OneSyncAtReturn | LoopTakesDue: SyncSchedule-obs-timers, SyncSchedule-obs-return |
| BackoffKept | Reconnects: LibraryStream-neg-zero-retry (no retry minimum), LibraryStream-neg-ef2184d02 (the change is in Subscribes: `failures = 0`), LibraryStream-neg-subscriptionTimeLost (the change is in Subscribes: no `subscribedAt`); GoodSync: LibraryStream-neg-bed4f90fa |
| InactiveNoConnect | Reconnects: LibraryStream-neg-reconnectIgnoresActive; GoodSync: LibraryStream-neg-bed4f90fa |
| ConnectBound | Reconnects: LibraryStream-neg-connections; GoodSync: LibraryStream-neg-bed4f90fa-connections |
| ResyncBound | Subscribes: LibraryStream-neg-resyncs; Closes("invalidKey"): LibraryStream-obs-refuse-after-subscribe |

BackoffKept reads `connectedEarly`, which only Reconnects and GoodSync write, so a change in another action (Subscribes, Closes) breaks it at the next connection.

## The ghosts

A ghost is a variable of the promise side. A ghost that reads a variable or an operator that models a value of the code changes together with the code, and then the rule cannot see the change. So each ghost reads only the events of the environment (the server, the user, a sync that ends, time) and the starts of syncs and connections, and the promise has its own constants: `PromisedWait` (LibraryStream) and `PromisedDelay`, `PromiseQuietTicks` (SyncSchedule), not `delayAfter`, `recoveryDelay` or `NO_STREAM_INTERVAL`.

| Ghost | Reads a value of the code? |
| --- | --- |
| LibraryStream `closesInARow` | It read `upFor`, the model of `closedAt - subscribedAt`. Fixed: it reads `subscribedFor`. |
| LibraryStream `subscribedFor` | No: Subscribes (`subscriptionsCreated` of the server) and Closes reset it, Tick adds 1 while subscribed. |
| LibraryStream `waited` | No: Closes, GoodSync and Tick. Its cap was `LONGEST_RETRY`; fixed: `PromiseLongest`. |
| LibraryStream `lastReason` | No: the reason that the server gives. The code reads the same reason in Closes, so a change of the reason that the code uses is a change of `Backoff` there. |
| LibraryStream `syncedSinceRefusal` | No: GoodSync, a good sync of the environment. |
| LibraryStream `Early` | It read `Backoff` and `MaxFail`, the model of `delayAfter`. Fixed: `PromisedWait` and `PromiseMaxFail`. |
| SyncSchedule `quietTicks` | It read `subscribed`, the Plan value. Fixed: it reads `streamState = "up"`, the server. Its limit was `NO_STREAM_INTERVAL`; fixed: `PromiseQuietTicks`. |
| SyncSchedule `failedInARow`, `owedFailures` | They read `loop` (the place of the code, not a value) and the outcome of the sync. Their cap was `MaxFail` of `recoveryDelay`; fixed: `PromiseBump`. |
| SyncSchedule `recoveryOwed`, `owedAge` | No: the failures above, a good sync, Tick, and the recovery that the rule judges. `TooSoonForRecovery` read `Delay`; fixed: `PromisedDelay`. |
| SyncSchedule `changeUnread` | No: the stream sets it, the start of a sync clears it. ChangeServed also reads `due`: see scope.md. |
| SyncSchedule `causes`, `timerBeforeQuietHour` | `causes` names the action that set `due`; each cause has its own ghost: the timer `quietTicks`, the recovery `owedAge`, the stream an event of the server. |
| `active` (both models) | It models `ports.active`, the output of `activity.ts`. The models keep it free, so no change of `activity.ts` enters them: see scope.md. |
| The windows (both models) | No: they count the syncs, connections and `changed` that the code makes, at the action that makes each one. |
| SyncSchedule `ownSyncThisMoment`, `atReturn` | Notes of a verifier, not promises. |

A scratch model of each fix breaks its rule, and the model before the fix holds: `delayAfter` without the doubling (BackoffKept), a Plan that does not record `subscribed` and a timer that runs on (SyncHasCause), `recoveryDelay` without the doubling (RecoveryWaits, in SyncSchedule-design).
