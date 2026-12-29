----------------------------- MODULE SyncSchedule -----------------------------
(* When ZotLit starts a sync of the online library. The skill
   verify-sync-schedule-models names the code that each part describes.
   Code: packages/plugin-services/src/obsidian/library-source/
   - schedule.ts runSyncSchedule: the Plan (due, changed, active, subscribed, failures),
     the first run, the loop until(due && active), the 60-minute fiber
     (NO_STREAM_INTERVAL), the recovery fiber (recoveryDelay, RECOVERY_DELAY,
     LONGEST_RECOVERY_DELAY), and untilNetworkReturns, which ends its wait
     (makeWake of @zotlit/shared/wait), the synced fiber (Stream.drop(synced, 1)).
   - service.ts: syncStep (a due sync joins the sync that runs: runs.current, and
     a change of the stream stays due through the join: onJoin),
     beginSync (goodSyncs + 1 after a good sync), syncNow (the user's sync,
     syncStep(false)).
   - sync-run.ts makeSyncRuns: begin and current, one sync at a time.
   - library-stream.ts, abstract: the signals subscribed, unsubscribed and
     changed; the model LibraryStream checks the times of the stream.
   One Tick is 5 minutes. Steps between two Ticks happen at the same moment,
   in each order; TenSeconds separates two returns of the network that are far
   enough apart to wake twice. A sync can end at the moment it starts or any number of
   Ticks later, as a success or a failure.
   Leaves out: a key change, a change of the settings or the Resource Pack
   (reconfigure, followKey, firstSync), the stop of a sync, the Worker that
   stops (halt), the times inside the stream (the model LibraryStream). *)
EXTENDS Naturals

CONSTANTS K, M,                    \* HourBound: own syncs in 60 min <= K + M * the changes that the stream reports in them + the returns of the network that end a wait
          MaxCh,                   \* the most changes that the stream reports in the window
          CheckWindow,             \* TRUE: open the window of HourBound
          Users,                   \* TRUE: the user can press Sync now (syncNow)
          RealChanges,             \* TRUE: the stream reports changes of the library (topicUpdated)
          Refusals,                \* TRUE: the stream server can refuse the key (4403)
          Returns,                 \* TRUE: the network can return (online)
          WakesMerged,             \* TRUE: code (makeWake: one wake in 10 s) | FALSE: control, each return ends the recovery wait
          RearmAfterFire,          \* TRUE: code (the recovery fiber reads failures with the write of due) | FALSE: 2a6fcfbd0 (it compares with the count it read before the wait)
          JoinKeepsDue,            \* TRUE: code (a join keeps a change of the stream due) | FALSE: 2a6fcfbd0 (syncStep(true) joins runs.current, and due is cleared)
          RecoveryPerFailure,      \* FALSE: code | TRUE: ef2184d02, each failed run forks its own 5-minute recovery
          NoStreamWhileSubscribed, \* FALSE: code | TRUE: control, the 60-minute timer runs on while subscribed
          DueIgnoresActive,        \* FALSE: code | TRUE: control, the loop waits for due only
          DueClearedAfterRun       \* FALSE: code | TRUE: control, change({ due: false }) after run

ASSUME /\ {K, M, MaxCh} \subseteq Nat
       /\ {CheckWindow, Users, RealChanges, Refusals, Returns, WakesMerged, RearmAfterFire, JoinKeepsDue, RecoveryPerFailure,
           NoStreamWhileSubscribed, DueIgnoresActive, DueClearedAfterRun} \subseteq BOOLEAN

NoStreamTicks == 12                \* NO_STREAM_INTERVAL
RecoveryTicks == 1                 \* RECOVERY_DELAY
LongestRecoveryTicks == 12         \* LONGEST_RECOVERY_DELAY
WindowTicks == 12
Min(a, b) == IF a < b THEN a ELSE b
Delay(f) == Min(RecoveryTicks * 2^(f - 1), LongestRecoveryTicks)   \* recoveryDelay
\* The count of failures past which recoveryDelay stays at LONGEST_RECOVERY_DELAY.
MaxFail == CHOOSE f \in 1..LongestRecoveryTicks :
             Delay(f) = LongestRecoveryTicks /\ (f = 1 \/ Delay(f - 1) < LongestRecoveryTicks)
Bump(f) == Min(f + 1, MaxFail)
\* The promise, apart from recoveryDelay and NO_STREAM_INTERVAL: a recovery waits 5 minutes,
\* 2 times longer for each failure in a row, to 60 minutes; the timer waits 60 minutes with no
\* subscription. A change of the code values above does not change it.
PromiseLongestRecovery == 12
PromisedDelay(f) == Min(2^(f - 1), PromiseLongestRecovery)
PromiseMaxFail == CHOOSE f \in 1..PromiseLongestRecovery :
                    PromisedDelay(f) = PromiseLongestRecovery /\ (f = 1 \/ PromisedDelay(f - 1) < PromiseLongestRecovery)
PromiseBump(f) == Min(f + 1, PromiseMaxFail)
PromiseQuietTicks == 12
Cap == K + M * MaxCh + 1

VARIABLES
  due, changed, active, subscribed, failures,   \* the Plan of runSyncSchedule
  noStreamWaits, noStreamLeft,         \* the 60-minute fiber: waits for subscribed, Ticks left
  recovery, recoveryLeft,              \* the recovery fiber: idle | wait | fired, Ticks left
  failuresMoved,                       \* failures changed after the recovery fiber read them
  forkedArmed, forkedDue,              \* RecoveryPerFailure: recoveries forked at this moment, and due to fire
  loop,                                \* first | firstRun | wait | run: the first run and the loop of runSyncSchedule
  sync,                                \* none | running: the one sync of makeSyncRuns
  streamState, streamFailed,           \* down | up | off | refused, and a close in this session
  causes, timerBeforeQuietHour,        \* why due is set: a 60-minute timer fired before 60 minutes with no subscription
  ownSyncThisMoment,
  syncWithNoCause, syncWhileInactive, recoveryTooSoon, twinTimerSyncs, twoSyncsAtReturn,
  quietTicks, failedInARow, recoveryOwed, owedAge, owedFailures, changeUnread,
  wokeNow,                             \* makeWake woke at this moment: wokeAt is less than 10 s ago
  returned,                            \* the promise: no | yes: the network returned at this moment | used: and a recovery came early for it
  returnPaid,                          \* the returns of this moment paid for a sync in the window
  atReturn,                            \* no | returned: the user came back at this moment | timerSynced: and a sync for a timer started
  window, windowAge, ownSyncsInWindow, changesInWindow

vars == <<due, changed, active, subscribed, failures, noStreamWaits, noStreamLeft, recovery, recoveryLeft,
          failuresMoved, forkedArmed, forkedDue, loop, sync, streamState, streamFailed, causes,
          timerBeforeQuietHour, ownSyncThisMoment,
          syncWithNoCause, syncWhileInactive, recoveryTooSoon, twinTimerSyncs, twoSyncsAtReturn,
          quietTicks, failedInARow, recoveryOwed, owedAge, owedFailures, changeUnread, wokeNow, returned, returnPaid, atReturn,
          window, windowAge, ownSyncsInWindow, changesInWindow>>

wakeVars == <<wokeNow, returned, returnPaid>>
recoveryVars == <<recovery, recoveryLeft, failuresMoved, forkedArmed, forkedDue>>
\* The promises, kept apart from the code.
ghostVars == <<quietTicks, failedInARow, recoveryOwed, owedAge, owedFailures>>
windowVars == <<window, windowAge, ownSyncsInWindow, changesInWindow>>
histVars == <<syncWithNoCause, syncWhileInactive, recoveryTooSoon, twinTimerSyncs, twoSyncsAtReturn>>

Init ==
  /\ due = FALSE /\ changed = FALSE /\ active \in BOOLEAN /\ subscribed = FALSE /\ failures = 0
  /\ noStreamWaits = TRUE /\ noStreamLeft = NoStreamTicks
  /\ recovery = "idle" /\ recoveryLeft = 0 /\ failuresMoved = FALSE /\ forkedArmed = 0 /\ forkedDue = 0
  /\ loop = "first" /\ sync = "none"
  /\ streamState = "down" /\ streamFailed = FALSE
  /\ causes = {} /\ timerBeforeQuietHour = FALSE /\ ownSyncThisMoment = FALSE
  /\ syncWithNoCause = FALSE /\ syncWhileInactive = FALSE /\ recoveryTooSoon = FALSE
  /\ twinTimerSyncs = FALSE /\ twoSyncsAtReturn = FALSE
  /\ quietTicks = 0 /\ failedInARow = 0 /\ recoveryOwed = FALSE /\ owedAge = 0 /\ owedFailures = 1
  /\ changeUnread = FALSE
  /\ wokeNow = FALSE /\ returned = "no" /\ returnPaid = FALSE
  /\ atReturn = "no"
  /\ window = "before" /\ windowAge = 0 /\ ownSyncsInWindow = 0 /\ changesInWindow = 0

InWindow == window = "open"
CountOwnStart == ownSyncsInWindow' = IF InWindow THEN Min(ownSyncsInWindow + 1, Cap) ELSE ownSyncsInWindow
CanReportChange == ~(InWindow /\ changesInWindow >= MaxCh)
CountChange == changesInWindow' = IF InWindow THEN changesInWindow + 1 ELSE changesInWindow

\* The first run, and each run after due that does not join a sync: syncStep(true) begins a sync.
OwnSyncStarts(cause) ==
  /\ sync' = "running"
  /\ CountOwnStart
  /\ ownSyncThisMoment' = TRUE
  /\ changeUnread' = FALSE
  /\ atReturn' = IF atReturn = "returned" /\ "timer" \in cause THEN "timerSynced" ELSE atReturn
  /\ syncWithNoCause' = (syncWithNoCause \/ cause = {} \/ timerBeforeQuietHour)
  /\ syncWhileInactive' = (syncWhileInactive \/ (~active /\ cause # {"start"}))
  /\ twinTimerSyncs' = (twinTimerSyncs \/ (ownSyncThisMoment /\ cause = {"timer"}))
  /\ twoSyncsAtReturn' = (twoSyncsAtReturn \/ (atReturn = "timerSynced" /\ "stream" \in cause))

LoopRunsFirst ==                    \* yield* run, at plugin start
  /\ loop = "first"
  /\ loop' = "firstRun"
  /\ OwnSyncStarts({"start"})
  /\ UNCHANGED <<due, changed, active, subscribed, failures, noStreamWaits, noStreamLeft, recoveryVars,
                 streamState, streamFailed, causes, timerBeforeQuietHour, recoveryTooSoon, ghostVars,
                 window, windowAge, changesInWindow>>

TakeDue ==
  /\ due' = DueClearedAfterRun /\ changed' = (DueClearedAfterRun /\ changed)
  /\ causes' = {} /\ timerBeforeQuietHour' = FALSE

LoopTakesDue ==                     \* until(due && active), modify: take due and changed, run
  /\ loop = "wait" /\ due /\ (active \/ DueIgnoresActive)
  /\ loop' = "run"
  /\ IF sync = "running"
       THEN /\ IF JoinKeepsDue /\ changed   \* onJoin: change({ due: true, changed: true })
                 THEN /\ due' = TRUE /\ changed' = TRUE
                      /\ causes' = {"stream"} /\ timerBeforeQuietHour' = FALSE
                 ELSE TakeDue
            /\ UNCHANGED <<sync, ownSyncThisMoment, changeUnread, atReturn, histVars, ownSyncsInWindow>>
       ELSE /\ TakeDue
            /\ OwnSyncStarts(causes)
  /\ UNCHANGED <<active, subscribed, failures, noStreamWaits, noStreamLeft, recoveryVars,
                 streamState, streamFailed, recoveryTooSoon, ghostVars, window, windowAge, changesInWindow>>

NoStreamFires ==                     \* timeoutOrElse: change({ due: true }), then wait again
  /\ noStreamWaits /\ noStreamLeft = 0
  /\ due' = TRUE /\ causes' = causes \cup {"timer"} /\ noStreamLeft' = NoStreamTicks
  /\ timerBeforeQuietHour' = (timerBeforeQuietHour \/ quietTicks < PromiseQuietTicks)
  /\ quietTicks' = 0
  /\ UNCHANGED <<changed, active, subscribed, failures, noStreamWaits, recoveryVars, loop, sync, streamState,
                 streamFailed, ownSyncThisMoment, histVars, failedInARow, recoveryOwed, owedAge,
                 owedFailures, changeUnread, atReturn, windowVars>>

TooSoonForRecovery == ~recoveryOwed \/ owedAge < PromisedDelay(owedFailures)

RecoveryArms ==                      \* until(failures > 0), get the failures, sleep recoveryDelay
  /\ ~RecoveryPerFailure /\ recovery = "idle" /\ failures > 0
  /\ recovery' = "wait" /\ recoveryLeft' = Delay(failures) /\ failuresMoved' = FALSE
  /\ UNCHANGED <<due, changed, active, subscribed, failures, noStreamWaits, noStreamLeft, forkedArmed, forkedDue,
                 loop, sync, streamState, streamFailed, causes, timerBeforeQuietHour, ownSyncThisMoment,
                 histVars, ghostVars, changeUnread, atReturn, windowVars>>

RecoveryEnds ==                      \* until(failures === 0) wins the race
  /\ ~RecoveryPerFailure /\ recovery = "wait" /\ failures = 0
  /\ recovery' = "idle" /\ recoveryLeft' = 0 /\ failuresMoved' = FALSE
  /\ UNCHANGED <<due, changed, active, subscribed, failures, noStreamWaits, noStreamLeft, forkedArmed, forkedDue,
                 loop, sync, streamState, streamFailed, causes, timerBeforeQuietHour, ownSyncThisMoment,
                 histVars, ghostVars, changeUnread, atReturn, windowVars>>

RecoveryFires ==                     \* the timeout wins: modify, due: true, returns failuresAtFire
  /\ ~RecoveryPerFailure /\ recovery = "wait" /\ recoveryLeft = 0
  /\ recovery' = "fired"
  /\ failuresMoved' = (failuresMoved /\ ~RearmAfterFire)
  /\ due' = TRUE /\ causes' = causes \cup {"timer"}
  /\ recoveryTooSoon' = (recoveryTooSoon \/ (TooSoonForRecovery /\ ~(recoveryOwed /\ returned = "yes")))
  /\ returned' = IF TooSoonForRecovery /\ returned = "yes" THEN "used" ELSE returned
  /\ recoveryOwed' = FALSE /\ owedAge' = 0 /\ owedFailures' = 1
  /\ UNCHANGED <<wokeNow, returnPaid, changed, active, subscribed, failures, noStreamWaits, noStreamLeft, recoveryLeft, forkedArmed,
                 forkedDue, loop, sync, streamState, streamFailed, timerBeforeQuietHour, ownSyncThisMoment,
                 syncWithNoCause, syncWhileInactive, twinTimerSyncs, twoSyncsAtReturn,
                 quietTicks, failedInARow, changeUnread, atReturn, windowVars>>

RecoveryWaitsAgain ==                \* until(failures !== failuresAtFire)
  /\ ~RecoveryPerFailure /\ recovery = "fired" /\ failuresMoved
  /\ recovery' = "idle" /\ failuresMoved' = FALSE
  /\ UNCHANGED <<due, changed, active, subscribed, failures, noStreamWaits, noStreamLeft, recoveryLeft,
                 forkedArmed, forkedDue, loop, sync, streamState, streamFailed, causes,
                 timerBeforeQuietHour, ownSyncThisMoment, histVars, ghostVars, changeUnread, atReturn,
                 windowVars>>

ForkedRecoveryFires ==               \* ef2184d02: one of the forked 5-minute waits ends
  /\ RecoveryPerFailure /\ forkedDue > 0
  /\ forkedDue' = forkedDue - 1
  /\ due' = TRUE /\ causes' = causes \cup {"timer"}
  /\ recoveryTooSoon' = (recoveryTooSoon \/ TooSoonForRecovery)
  /\ recoveryOwed' = FALSE /\ owedAge' = 0 /\ owedFailures' = 1
  /\ UNCHANGED <<changed, active, subscribed, failures, noStreamWaits, noStreamLeft, recovery, recoveryLeft,
                 failuresMoved, forkedArmed, loop, sync, streamState, streamFailed, timerBeforeQuietHour,
                 ownSyncThisMoment, syncWithNoCause, syncWhileInactive, twinTimerSyncs, twoSyncsAtReturn,
                 quietTicks, failedInARow, changeUnread, atReturn, windowVars>>

\* A fiber that the runtime woke acts at this moment: no Tick and no outside event before it.
FiberMustAct ==
  \/ loop = "first"
  \/ (loop = "wait" /\ due /\ (active \/ DueIgnoresActive))
  \/ (noStreamWaits /\ noStreamLeft = 0)
  \/ ENABLED RecoveryArms \/ ENABLED RecoveryEnds \/ ENABLED RecoveryFires
  \/ ENABLED RecoveryWaitsAgain \/ ENABLED ForkedRecoveryFires

\* RecoveryWaits, apart from the code: a failed run of the loop adds one to the failures in a row,
\* and the first of them after a recovery starts the wait that the promise owes.
PromiseCountsFailure ==
  /\ failedInARow' = PromiseBump(failedInARow)
  /\ IF recoveryOwed THEN UNCHANGED <<recoveryOwed, owedAge, owedFailures>>
     ELSE recoveryOwed' = TRUE /\ owedAge' = 0 /\ owedFailures' = PromiseBump(failedInARow)

SyncEnds(ok) ==
  /\ ~FiberMustAct
  /\ sync = "running"
  /\ sync' = "none"
  /\ IF ok
       THEN /\ failures' = 0                    \* the synced fiber and the run
            /\ failedInARow' = 0 /\ recoveryOwed' = FALSE /\ owedAge' = 0 /\ owedFailures' = 1
            /\ forkedArmed' = 0 /\ forkedDue' = 0
            /\ failuresMoved' = (recovery # "idle" /\ (failuresMoved \/ failures # 0))
            /\ UNCHANGED <<recovery, recoveryLeft>>
       ELSE IF loop \in {"firstRun", "run"}
         THEN /\ failures' = Bump(failures)
              /\ PromiseCountsFailure
              /\ forkedArmed' = IF RecoveryPerFailure THEN Min(forkedArmed + 1, 3) ELSE 0
              /\ failuresMoved' = (recovery # "idle")
              /\ UNCHANGED <<recovery, recoveryLeft, forkedDue>>
         ELSE UNCHANGED <<failures, ghostVars, recoveryVars>>  \* a failed sync of the user only
  /\ loop' = IF loop \in {"firstRun", "run"} THEN "wait" ELSE loop
  /\ due' = IF loop = "run" /\ DueClearedAfterRun THEN FALSE ELSE due
  /\ changed' = IF loop = "run" /\ DueClearedAfterRun THEN FALSE ELSE changed
  /\ streamState' = IF ok /\ streamState = "refused" THEN "off" ELSE streamState   \* goodSyncs passed the count that the 4403 saw
  /\ UNCHANGED <<active, subscribed, noStreamWaits, noStreamLeft, streamFailed, causes,
                 timerBeforeQuietHour, ownSyncThisMoment, histVars, quietTicks, changeUnread, atReturn,
                 windowVars>>

\* syncNow while no sync runs. scope.md says why Sync now during a sync is left out.
UserSyncs ==
  /\ ~FiberMustAct
  /\ Users /\ active /\ sync = "none"
  /\ sync' = "running" /\ changeUnread' = FALSE
  /\ UNCHANGED <<due, changed, active, subscribed, failures, noStreamWaits, noStreamLeft, recoveryVars, loop,
                 streamState, streamFailed, causes, timerBeforeQuietHour, ownSyncThisMoment, histVars,
                 ghostVars, atReturn, windowVars>>

\* activity.ts, abstract: any order of focus and input.
UserLeaves ==
  /\ ~FiberMustAct
  /\ active /\ active' = FALSE
  /\ UNCHANGED <<due, changed, subscribed, failures, noStreamWaits, noStreamLeft, recoveryVars, loop, sync,
                 streamState, streamFailed, causes, timerBeforeQuietHour, ownSyncThisMoment, histVars,
                 ghostVars, changeUnread, atReturn, windowVars>>

UserReturns ==
  /\ ~FiberMustAct
  /\ ~active /\ active' = TRUE
  /\ atReturn' = "returned"
  /\ UNCHANGED <<due, changed, subscribed, failures, noStreamWaits, noStreamLeft, recoveryVars, loop, sync,
                 streamState, streamFailed, causes, timerBeforeQuietHour, ownSyncThisMoment, histVars,
                 ghostVars, changeUnread, windowVars>>

\* The returns that end a wait at one moment pay for one own sync that the window counted before them.
PayForSync ==
  IF InWindow /\ ownSyncsInWindow > 0 /\ ~returnPaid
    THEN ownSyncsInWindow' = ownSyncsInWindow - 1 /\ returnPaid' = TRUE
    ELSE UNCHANGED <<ownSyncsInWindow, returnPaid>>

NetworkReturns ==                    \* an online event: untilNetworkReturns ends the sleep of the recovery fiber
  /\ ~FiberMustAct
  /\ Returns
  /\ IF recovery = "wait" /\ ~(WakesMerged /\ wokeNow)
       THEN recoveryLeft' = 0 /\ wokeNow' = TRUE /\ PayForSync
       ELSE UNCHANGED <<recoveryLeft, wokeNow, returnPaid, ownSyncsInWindow>>
  /\ returned' = IF returned = "no" THEN "yes" ELSE returned
  /\ UNCHANGED <<due, changed, active, subscribed, failures, noStreamWaits, noStreamLeft, recovery, failuresMoved,
                 forkedArmed, forkedDue, loop, sync, streamState, streamFailed, causes, timerBeforeQuietHour,
                 ownSyncThisMoment, histVars, ghostVars, changeUnread, atReturn, window, windowAge,
                 changesInWindow>>

TenSeconds ==                        \* less than a Tick: the next return of the network is a new one
  /\ ~FiberMustAct
  /\ returned # "no"
  /\ returned' = "no" /\ wokeNow' = FALSE /\ returnPaid' = FALSE
  /\ UNCHANGED <<due, changed, active, subscribed, failures, noStreamWaits, noStreamLeft, recoveryVars, loop, sync,
                 streamState, streamFailed, causes, timerBeforeQuietHour, ownSyncThisMoment, histVars,
                 ghostVars, changeUnread, atReturn, windowVars>>

\* library-stream.ts, abstract.
StreamDue(kind) ==
  /\ due' = TRUE /\ changed' = TRUE /\ causes' = causes \cup {kind} /\ changeUnread' = TRUE /\ CountChange

StreamSubscribes ==                  \* subscriptionsCreated: emit subscribed, and changed after a failure
  /\ ~FiberMustAct
  /\ streamState = "down" /\ (streamFailed => CanReportChange)
  /\ streamState' = "up" /\ subscribed' = TRUE /\ quietTicks' = 0
  /\ noStreamWaits' = NoStreamWhileSubscribed
  /\ noStreamLeft' = IF NoStreamWhileSubscribed THEN noStreamLeft ELSE 0
  /\ IF streamFailed THEN StreamDue("stream") ELSE UNCHANGED <<due, changed, causes, changeUnread, changesInWindow>>
  /\ UNCHANGED <<active, failures, recoveryVars, loop, sync, streamFailed, timerBeforeQuietHour,
                 ownSyncThisMoment, histVars, failedInARow, recoveryOwed, owedAge, owedFailures,
                 atReturn, window, windowAge, ownSyncsInWindow>>

StreamChanges ==                     \* a topicUpdated past the committed version
  /\ ~FiberMustAct
  /\ RealChanges /\ streamState = "up" /\ CanReportChange
  /\ StreamDue("stream")
  /\ UNCHANGED <<active, subscribed, failures, noStreamWaits, noStreamLeft, recoveryVars, loop, sync,
                 streamState, streamFailed, timerBeforeQuietHour, ownSyncThisMoment, histVars, ghostVars,
                 atReturn, window, windowAge, ownSyncsInWindow>>

StreamCloses ==                      \* the socket closes: emit unsubscribed; sleep, then wait for the user
  /\ ~FiberMustAct
  /\ streamState \in {"down", "up"}
  /\ streamState' = "off" /\ streamFailed' = TRUE /\ subscribed' = FALSE
  /\ IF subscribed /\ ~NoStreamWhileSubscribed
       THEN noStreamWaits' = TRUE /\ noStreamLeft' = NoStreamTicks
       ELSE UNCHANGED <<noStreamWaits, noStreamLeft>>
  /\ UNCHANGED <<due, changed, active, failures, recoveryVars, loop, sync, causes, timerBeforeQuietHour,
                 ownSyncThisMoment, histVars, ghostVars, changeUnread, atReturn, windowVars>>

StreamRefusesKey ==                  \* close 4403 before subscriptionsCreated: emit changed, wait for a good sync
  /\ ~FiberMustAct
  /\ Refusals /\ streamState = "down" /\ CanReportChange
  /\ streamState' = "refused" /\ streamFailed' = TRUE
  /\ StreamDue("stream")
  /\ UNCHANGED <<active, subscribed, failures, noStreamWaits, noStreamLeft, recoveryVars, loop, sync,
                 timerBeforeQuietHour, ownSyncThisMoment, histVars, ghostVars, atReturn,
                 window, windowAge, ownSyncsInWindow>>

StreamConnects ==                    \* after the retry wait, waitFor(active): connect again
  /\ ~FiberMustAct
  /\ streamState = "off" /\ active
  /\ streamState' = "down"
  /\ UNCHANGED <<due, changed, active, subscribed, failures, noStreamWaits, noStreamLeft, recoveryVars, loop, sync,
                 streamFailed, causes, timerBeforeQuietHour, ownSyncThisMoment, histVars, ghostVars,
                 changeUnread, atReturn, windowVars>>

Tick ==
  /\ ~FiberMustAct
  /\ noStreamLeft' = IF noStreamWaits THEN noStreamLeft - 1 ELSE noStreamLeft
  /\ recoveryLeft' = IF recovery = "wait" THEN recoveryLeft - 1 ELSE recoveryLeft
  /\ forkedDue' = forkedArmed /\ forkedArmed' = 0
  /\ ownSyncThisMoment' = FALSE /\ atReturn' = "no"
  /\ returned' = "no" /\ wokeNow' = FALSE /\ returnPaid' = FALSE
  /\ quietTicks' = IF streamState = "up" THEN 0 ELSE Min(quietTicks + 1, PromiseQuietTicks)   \* the server, not the Plan
  /\ owedAge' = IF recoveryOwed THEN Min(owedAge + 1, PromiseLongestRecovery) ELSE owedAge
  /\ IF InWindow
       THEN /\ windowAge' = windowAge + 1
            /\ window' = IF windowAge + 1 = WindowTicks THEN "done" ELSE "open"
       ELSE UNCHANGED <<windowAge, window>>
  /\ UNCHANGED <<due, changed, active, subscribed, failures, noStreamWaits, recovery, failuresMoved, loop, sync,
                 streamState, streamFailed, causes, timerBeforeQuietHour, histVars, failedInARow,
                 recoveryOwed, owedFailures, changeUnread, ownSyncsInWindow, changesInWindow>>

OpenWindow ==
  /\ CheckWindow /\ window = "before"
  /\ window' = "open" /\ windowAge' = 0
  /\ UNCHANGED <<due, changed, active, subscribed, failures, noStreamWaits, noStreamLeft, recoveryVars, loop, sync,
                 streamState, streamFailed, causes, timerBeforeQuietHour, ownSyncThisMoment, histVars,
                 ghostVars, changeUnread, atReturn, ownSyncsInWindow, changesInWindow>>

Next ==
  \/ /\ \/ LoopRunsFirst \/ LoopTakesDue \/ NoStreamFires
        \/ RecoveryArms \/ RecoveryEnds \/ RecoveryWaitsAgain \/ ForkedRecoveryFires
        \/ SyncEnds(TRUE) \/ SyncEnds(FALSE) \/ UserSyncs \/ UserLeaves \/ UserReturns
        \/ StreamSubscribes \/ StreamChanges \/ StreamCloses \/ StreamRefusesKey \/ StreamConnects
        \/ OpenWindow
     /\ UNCHANGED wakeVars
  \/ RecoveryFires \/ NetworkReturns \/ TenSeconds \/ Tick

Spec == Init /\ [][Next]_vars

\* A VIEW merges the states that differ only in the variables that it leaves out, so only the rules
\* that read none of them are sound with it. The runner refuses a config with VIEW X that checks a
\* rule outside XRules. RulesView leaves out the variables of TimersMerge and OneSyncAtReturn.
RulesView == <<due, changed, active, subscribed, failures, noStreamWaits, noStreamLeft, recovery, recoveryLeft,
               failuresMoved, forkedArmed, forkedDue, loop, sync, streamState, streamFailed, causes,
               timerBeforeQuietHour, syncWithNoCause, syncWhileInactive, recoveryTooSoon, quietTicks,
               failedInARow, recoveryOwed, owedAge, owedFailures, changeUnread, wakeVars, windowVars>>
RulesViewRules == {"SyncHasCause", "OneRecovery", "RecoveryWaits", "ChangeServed", "InactiveNoSync"}
BoundView == <<due, changed, active, subscribed, failures, noStreamWaits, noStreamLeft, recovery, recoveryLeft,
               failuresMoved, forkedArmed, forkedDue, loop, sync, streamState, streamFailed, wokeNow, returnPaid,
               window, windowAge, ownSyncsInWindow, changesInWindow>>
BoundViewRules == {"HourBound"}

TypeOK ==
  /\ {due, changed, active, subscribed, noStreamWaits, failuresMoved, streamFailed, timerBeforeQuietHour,
      ownSyncThisMoment, syncWithNoCause, syncWhileInactive, recoveryTooSoon, twinTimerSyncs,
      twoSyncsAtReturn, recoveryOwed, changeUnread, wokeNow, returnPaid} \subseteq BOOLEAN
  /\ failures \in 0..MaxFail /\ failedInARow \in 0..PromiseMaxFail /\ owedFailures \in 1..PromiseMaxFail
  /\ noStreamLeft \in 0..NoStreamTicks /\ quietTicks \in 0..PromiseQuietTicks
  /\ recoveryLeft \in 0..LongestRecoveryTicks /\ owedAge \in 0..PromiseLongestRecovery
  /\ forkedArmed \in 0..3 /\ forkedDue \in 0..3
  /\ recovery \in {"idle", "wait", "fired"}
  /\ loop \in {"first", "firstRun", "wait", "run"}
  /\ sync \in {"none", "running"}
  /\ streamState \in {"down", "up", "off", "refused"}
  /\ causes \subseteq {"stream", "timer"}
  /\ returned \in {"no", "yes", "used"}
  /\ atReturn \in {"no", "returned", "timerSynced"}
  /\ window \in {"before", "open", "done"} /\ windowAge \in 0..WindowTicks
  /\ ownSyncsInWindow \in 0..Cap /\ changesInWindow \in 0..MaxCh

\* P1. Each own sync has a cause: the plugin start, the stream, the 60-minute timer
\*     after 60 minutes with no subscription, or a recovery.
SyncHasCause == ~syncWithNoCause
\* P2. At most one recovery waits.
OneRecovery == (IF recovery = "wait" THEN 1 ELSE 0) + forkedArmed + forkedDue <= 1
\* P2. A recovery comes no sooner than 5 min * 2^(n-1), at most 60 min, after the n-th failed run in a row
\*     that came after the last recovery, and never after a good sync with no failure since. A return
\*     of the network ends that wait, once for all the returns less than 10 s apart.
RecoveryWaits == ~recoveryTooSoon
\* P1. A change that the stream reports gets a sync that begins after it: while no sync has begun
\*     since the change, the loop that waits has due set.
ChangeServed == (loop = "wait" /\ changeUnread) => due
\* P4. While the user is not active, no own sync starts, except the sync at plugin start.
InactiveNoSync == ~syncWhileInactive
\* P5. In each 60 minutes, the own syncs are at most K + M * the changes that the stream reports in them,
\*     and one more for each return of the network that ends a wait. Returns less than 10 s apart are one.
HourBound == InWindow => ownSyncsInWindow <= K + M * changesInWindow
\* Notes of the verifier of #1117 (observation rows)
TimersMerge == ~twinTimerSyncs
OneSyncAtReturn == ~twoSyncsAtReturn
==============================================================================
