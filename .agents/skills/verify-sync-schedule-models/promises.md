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

## Code defects

The code on `next` breaks two rules. Each has a code defect row that breaks the rule and a `-fixed` row that holds with the proposed fix (MANIFEST.md):

- **RecoveryWaits** (SyncSchedule-defect-rearm): a sync fails during a recovery wait. When the recovery fires, `until((now) => now.failures !== failures)` passes at once, so the fiber waits again from the fire with the count of that moment. The next recovery comes one doubling early (10 minutes after the third failure in a row, not 20), and at 60-minute waits a second recovery fires with no failure after the first.
- **ChangeServed** (SyncSchedule-defect-join): the stream reports a change during Sync now. The loop takes `due`, `syncStep(true)` joins `runs.current`, the sync that began before the change, and `due` is cleared. No sync begins after the change until the next cause.

## The actions that can break each rule

An action that starts a sync or a connection, or makes a sync due, writes the variable of each rule that guards it. Each action below can make its rule false, and the config next to it shows that: the last step of its shortest path is that action. LoopRunsFirst and SessionStarts start the first sync and the first connection: the promises exempt them, and no bound breaks at a first count. Each other action keeps these rules true by its form: for example, a signal of the stream sets `due` together with `changeUnread`.

| Rule | Action: config |
| --- | --- |
| SyncHasCause | LoopTakesDue: SyncSchedule-neg-timerWhileSubscribed |
| OneRecovery | SyncEnds (a failed run forks a recovery): SyncSchedule-neg-ef2184d02 |
| RecoveryWaits | RecoveryFires: SyncSchedule-defect-rearm; ForkedRecoveryFires: SyncSchedule-neg-ef2184d02 |
| ChangeServed | SyncEnds: SyncSchedule-defect-join, SyncSchedule-neg-dueAfterRun |
| InactiveNoSync | LoopTakesDue: SyncSchedule-neg-dueIgnoresActive |
| HourBound | LoopTakesDue: SyncSchedule-neg-bound, SyncSchedule-neg-ef2184d02-bound |
| TimersMerge, OneSyncAtReturn | LoopTakesDue: SyncSchedule-obs-timers, SyncSchedule-obs-return |
| BackoffKept | Reconnects: LibraryStream-neg-ef2184d02; GoodSync: LibraryStream-neg-bed4f90fa |
| InactiveNoConnect | Reconnects: LibraryStream-neg-reconnectIgnoresActive; GoodSync: LibraryStream-neg-bed4f90fa |
| ConnectBound | Reconnects: LibraryStream-neg-connections; GoodSync: LibraryStream-neg-bed4f90fa-connections |
| ResyncBound | Subscribes: LibraryStream-neg-resyncs; Closes("invalidKey"): LibraryStream-obs-refuse-after-subscribe |
