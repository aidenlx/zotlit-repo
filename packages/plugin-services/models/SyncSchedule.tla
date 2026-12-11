----------------------------- MODULE SyncSchedule -----------------------------
(* When ZotLit starts a sync of the online library. The skill
   verify-sync-schedule-models names the code that each part describes.
   Code: packages/plugin-services/src/obsidian/library-source/
   - schedule.ts runSyncSchedule: the Plan (due, active, subscribed, failures),
     the first run, the loop until(due && active), the 60-minute fiber
     (NO_STREAM_INTERVAL), the recovery fiber (recoveryDelay, RECOVERY_DELAY,
     LONGEST_RECOVERY_DELAY), the synced fiber (Stream.drop(synced, 1)).
   - service.ts: syncStep (a due sync joins the sync that runs: runs.current),
     beginSync (goodSyncs + 1 after a good sync), syncNow (the user's sync,
     syncStep(false)).
   - sync-run.ts makeSyncRuns: begin and current, one sync at a time.
   - library-stream.ts, abstract: the signals subscribed, unsubscribed and
     changed; the model LibraryStream checks the times of the stream.
   One Tick is 5 minutes. Steps between two Ticks happen at the same moment,
   in each order. A sync can end at the moment it starts or any number of
   Ticks later, as a success or a failure.
   Leaves out: a key change, a change of the settings or the Resource Pack
   (reconfigure, followKey, firstSync), the stop of a sync, the Worker that
   stops (halt), the times inside the stream (the model LibraryStream). *)
EXTENDS Naturals

CONSTANTS K, M,                    \* HourBound: own syncs in 60 min <= K + M * the changes that the stream reports in them
          MaxCh,                   \* the most changes that the stream reports in the window
          CheckWindow,             \* TRUE: open the window of HourBound
          Users,                   \* TRUE: the user can press Sync now (syncNow)
          RealChanges,             \* TRUE: the stream reports changes of the library (topicUpdated)
          Refusals,                \* TRUE: the stream server can refuse the key (4403)
          RearmAfterFire,          \* FALSE: code (the recovery fiber compares failures with the count it captured) | TRUE: proposed fix
          RecoveryPerFailure,      \* FALSE: code | TRUE: ef2184d02, each failed run forks its own 5-minute recovery
          NoStreamWhileSubscribed, \* FALSE: code | TRUE: control, the 60-minute timer runs on while subscribed
          DueIgnoresActive,        \* FALSE: code | TRUE: control, the loop waits for due only
          DueClearedAfterRun       \* FALSE: code | TRUE: control, change({ due: false }) after run

NoStreamTicks == 12                \* NO_STREAM_INTERVAL: 60 min
MaxFail == 5                       \* failures saturate here: recoveryDelay(5) = 80 min, cut to 60 min
Delay(f) == IF f >= MaxFail THEN 12 ELSE 2^(f - 1)   \* recoveryDelay: 5 min * 2^(f-1), at most 60 min
WindowTicks == 12                  \* 60 min
Min(a, b) == IF a < b THEN a ELSE b
Bump(f) == Min(f + 1, MaxFail)
Cap == K + M * MaxCh + 1

VARIABLES
  due, active, subscribed, failures,   \* the Plan of runSyncSchedule
  nsWait, nsLeft,                      \* the 60-minute fiber: waits for subscribed, nsLeft Ticks left
  rPhase, rF, rLeft, rBump,            \* the recovery fiber: idle | wait | fired, the failures it captured
  rArmed, rExpired,                    \* RecoveryPerFailure: recoveries armed at this moment, and due to fire
  loop,                                \* first | wait | run: the loop of runSyncSchedule
  sync,                                \* none | running: the one sync of makeSyncRuns
  sPhase, sFailed,                     \* the stream: down | up | off | refused, and a close in this session
  why, bogus,                          \* the causes of due since the loop last took it
  started,                             \* an own sync started at this moment
  hNoCause, hInactive, hEarly, hTwin, hReturn2,   \* history of broken promises
  gQuiet, gRun, gOwed, gOwedAge, gOwedN, gChange, \* the promises, kept apart from the code
  sinceReturn,                         \* the user came back at this moment: 0, and 1 after a sync for a timer; else 9
  wPhase, wAge, wS, wCh                \* the window of HourBound

vars == <<due, active, subscribed, failures, nsWait, nsLeft, rPhase, rF, rLeft, rBump,
          rArmed, rExpired, loop, sync, sPhase, sFailed, why, bogus, started,
          hNoCause, hInactive, hEarly, hTwin, hReturn2,
          gQuiet, gRun, gOwed, gOwedAge, gOwedN, gChange, sinceReturn,
          wPhase, wAge, wS, wCh>>

recoveryVars == <<rPhase, rF, rLeft, rBump, rArmed, rExpired>>
ghostVars == <<gQuiet, gRun, gOwed, gOwedAge, gOwedN>>
windowVars == <<wPhase, wAge, wS, wCh>>
histVars == <<hNoCause, hInactive, hEarly, hTwin, hReturn2>>

Init ==
  /\ due = FALSE /\ active \in BOOLEAN /\ subscribed = FALSE /\ failures = 0
  /\ nsWait = TRUE /\ nsLeft = NoStreamTicks
  /\ rPhase = "idle" /\ rF = 0 /\ rLeft = 0 /\ rBump = FALSE /\ rArmed = 0 /\ rExpired = 0
  /\ loop = "first" /\ sync = "none"
  /\ sPhase = "down" /\ sFailed = FALSE
  /\ why = {} /\ bogus = FALSE /\ started = FALSE
  /\ hNoCause = FALSE /\ hInactive = FALSE /\ hEarly = FALSE /\ hTwin = FALSE /\ hReturn2 = FALSE
  /\ gQuiet = 0 /\ gRun = 0 /\ gOwed = FALSE /\ gOwedAge = 0 /\ gOwedN = 1 /\ gChange = FALSE
  /\ sinceReturn = 9
  /\ wPhase = "before" /\ wAge = 0 /\ wS = 0 /\ wCh = 0

\* ---------- counting ----------
InWindow == wPhase = "open"
CountOwnStart == wS' = IF InWindow THEN Min(wS + 1, Cap) ELSE wS
CanReportChange == ~(InWindow /\ wCh >= MaxCh)
CountChange == wCh' = IF InWindow THEN wCh + 1 ELSE wCh

\* The first run and each run after due: syncStep(true) joins the running sync or begins one.
OwnSyncStarts(cause) ==
  /\ sync' = "running"
  /\ CountOwnStart
  /\ started' = TRUE
  /\ sinceReturn' = IF sinceReturn = 0 /\ "timer" \in cause THEN 1 ELSE sinceReturn
  /\ hNoCause' = (hNoCause \/ cause = {} \/ bogus)
  /\ hInactive' = (hInactive \/ (~active /\ cause # {"start"}))
  /\ hTwin' = (hTwin \/ (started /\ cause = {"timer"}))
  /\ hReturn2' = (hReturn2 \/ (sinceReturn = 1 /\ "stream" \in cause))

\* ---------- the loop of runSyncSchedule ----------
LoopRunsFirst ==                    \* yield* run, at plugin start
  /\ loop = "first"
  /\ loop' = "run"
  /\ OwnSyncStarts({"start"})
  /\ UNCHANGED <<due, active, subscribed, failures, nsWait, nsLeft, recoveryVars, sPhase, sFailed,
                 why, bogus, hEarly, ghostVars, gChange, wPhase, wAge, wCh>>

LoopTakesDue ==                     \* until(due && active), change({ due: false }), run
  /\ loop = "wait" /\ due /\ (active \/ DueIgnoresActive)
  /\ due' = DueClearedAfterRun
  /\ loop' = "run"
  /\ why' = {} /\ bogus' = FALSE /\ gChange' = FALSE
  /\ IF sync = "running"
       THEN /\ UNCHANGED <<sync, started, sinceReturn, histVars, wS>>   \* joins: runs.current
       ELSE OwnSyncStarts(why)
  /\ UNCHANGED <<active, subscribed, failures, nsWait, nsLeft, recoveryVars, sPhase, sFailed,
                 hEarly, ghostVars, wPhase, wAge, wCh>>

\* A failed run: failures + 1. RecoveryPerFailure: the run forks its own recovery.
FailureGhost ==
  /\ gRun' = Bump(gRun)
  /\ IF gOwed THEN UNCHANGED <<gOwed, gOwedAge, gOwedN>>
              ELSE gOwed' = TRUE /\ gOwedAge' = 0 /\ gOwedN' = Bump(gRun)

SyncEnds(ok) ==
  /\ sync = "running"
  /\ sync' = "none"
  /\ IF ok
       THEN /\ failures' = 0                    \* the synced fiber and the run: failures 0
            /\ gRun' = 0 /\ gOwed' = FALSE /\ gOwedAge' = 0 /\ gOwedN' = 1
            /\ rArmed' = 0 /\ rExpired' = 0      \* RecoveryPerFailure: a good sync ends each wait
            /\ rBump' = (rPhase = "fired" \/ rBump)
            /\ UNCHANGED <<rPhase, rF, rLeft>>
       ELSE IF loop = "run"
         THEN /\ failures' = Bump(failures)
              /\ FailureGhost
              /\ rArmed' = IF RecoveryPerFailure THEN Min(rArmed + 1, 3) ELSE 0
              /\ rBump' = (rPhase = "fired" \/ rBump)
              /\ UNCHANGED <<rPhase, rF, rLeft, rExpired>>
         ELSE UNCHANGED <<failures, ghostVars, recoveryVars>>  \* a failed sync of the user only
  /\ loop' = IF loop = "run" THEN "wait" ELSE loop
  /\ due' = IF loop = "run" /\ DueClearedAfterRun THEN FALSE ELSE due
  /\ sPhase' = IF ok /\ sPhase = "refused" THEN "off" ELSE sPhase   \* after 4403: goodSyncs passed the count it saw
  /\ UNCHANGED <<active, subscribed, nsWait, nsLeft, sFailed, why, bogus, started,
                 histVars, gQuiet, gChange, sinceReturn, windowVars>>

UserSyncs ==                         \* syncNow: joins the running sync or begins one
  /\ Users /\ active /\ sync = "none"
  /\ sync' = "running"
  /\ UNCHANGED <<due, active, subscribed, failures, nsWait, nsLeft, recoveryVars, loop,
                 sPhase, sFailed, why, bogus, started, histVars, ghostVars, gChange,
                 sinceReturn, windowVars>>

\* ---------- the user (activity.ts, abstract: any order of focus and input) ----------
UserLeaves ==
  /\ active /\ active' = FALSE
  /\ UNCHANGED <<due, subscribed, failures, nsWait, nsLeft, recoveryVars, loop, sync,
                 sPhase, sFailed, why, bogus, started, histVars, ghostVars, gChange,
                 sinceReturn, windowVars>>

UserReturns ==
  /\ ~active /\ active' = TRUE
  /\ sinceReturn' = 0
  /\ UNCHANGED <<due, subscribed, failures, nsWait, nsLeft, recoveryVars, loop, sync,
                 sPhase, sFailed, why, bogus, started, histVars, ghostVars, gChange, windowVars>>

\* ---------- the stream, abstract (library-stream.ts) ----------
StreamDue(kind) ==
  /\ due' = TRUE /\ why' = why \cup {kind} /\ gChange' = TRUE /\ CountChange

StreamSubscribes ==                  \* subscriptionsCreated: emit subscribed, and changed after a failure
  /\ sPhase = "down" /\ (sFailed => CanReportChange)
  /\ sPhase' = "up" /\ subscribed' = TRUE /\ gQuiet' = 0
  /\ nsWait' = NoStreamWhileSubscribed /\ nsLeft' = IF NoStreamWhileSubscribed THEN nsLeft ELSE 0
  /\ IF sFailed THEN StreamDue("stream") ELSE UNCHANGED <<due, why, gChange, wCh>>
  /\ UNCHANGED <<active, failures, recoveryVars, loop, sync, sFailed, bogus, started, histVars,
                 gRun, gOwed, gOwedAge, gOwedN, sinceReturn, wPhase, wAge, wS>>

StreamChanges ==                     \* a topicUpdated past the committed version
  /\ RealChanges /\ sPhase = "up" /\ CanReportChange
  /\ StreamDue("stream")
  /\ UNCHANGED <<active, subscribed, failures, nsWait, nsLeft, recoveryVars, loop, sync,
                 sPhase, sFailed, bogus, started, histVars, ghostVars, sinceReturn,
                 wPhase, wAge, wS>>

StreamCloses ==                      \* the socket closes: emit unsubscribed; sleep, then wait for the user
  /\ sPhase \in {"down", "up"}
  /\ sPhase' = "off" /\ sFailed' = TRUE /\ subscribed' = FALSE
  /\ IF subscribed /\ ~NoStreamWhileSubscribed
       THEN nsWait' = TRUE /\ nsLeft' = NoStreamTicks
       ELSE UNCHANGED <<nsWait, nsLeft>>
  /\ UNCHANGED <<due, active, failures, recoveryVars, loop, sync, why, bogus, started, histVars,
                 ghostVars, gChange, sinceReturn, windowVars>>

StreamRefusesKey ==                  \* close 4403 before subscriptionsCreated: emit changed, wait for a good sync
  /\ Refusals /\ sPhase = "down" /\ CanReportChange
  /\ sPhase' = "refused" /\ sFailed' = TRUE
  /\ StreamDue("stream")
  /\ UNCHANGED <<active, subscribed, failures, nsWait, nsLeft, recoveryVars, loop, sync, bogus,
                 started, histVars, ghostVars, sinceReturn, wPhase, wAge, wS>>

StreamConnects ==                    \* after the retry wait, waitFor(active): connect again
  /\ sPhase = "off" /\ active
  /\ sPhase' = "down"
  /\ UNCHANGED <<due, active, subscribed, failures, nsWait, nsLeft, recoveryVars, loop, sync,
                 sFailed, why, bogus, started, histVars, ghostVars, gChange, sinceReturn, windowVars>>

\* ---------- the 60-minute fiber ----------
NoStreamFires ==                     \* timeoutOrElse: change({ due: true }), then wait again
  /\ nsWait /\ nsLeft = 0
  /\ due' = TRUE /\ why' = why \cup {"timer"} /\ nsLeft' = NoStreamTicks
  /\ bogus' = (bogus \/ gQuiet < NoStreamTicks)
  /\ gQuiet' = 0
  /\ UNCHANGED <<active, subscribed, failures, nsWait, recoveryVars, loop, sync, sPhase, sFailed,
                 started, histVars, gRun, gOwed, gOwedAge, gOwedN, gChange, sinceReturn, windowVars>>

\* ---------- the recovery fiber ----------
RecoveryEarly == ~gOwed \/ gOwedAge < Delay(gOwedN)

RecoveryArms ==                      \* until(failures > 0), get the failures, sleep recoveryDelay
  /\ ~RecoveryPerFailure /\ rPhase = "idle" /\ failures > 0
  /\ rPhase' = "wait" /\ rF' = failures /\ rLeft' = Delay(failures) /\ rBump' = FALSE
  /\ UNCHANGED <<due, active, subscribed, failures, nsWait, nsLeft, rArmed, rExpired, loop, sync,
                 sPhase, sFailed, why, bogus, started, histVars, ghostVars, gChange, sinceReturn, windowVars>>

RecoveryEnds ==                      \* until(failures === 0) wins the race
  /\ ~RecoveryPerFailure /\ rPhase = "wait" /\ failures = 0
  /\ rPhase' = "idle" /\ rF' = 0 /\ rLeft' = 0
  /\ UNCHANGED <<due, active, subscribed, failures, nsWait, nsLeft, rBump, rArmed, rExpired,
                 loop, sync, sPhase, sFailed, why, bogus, started, histVars, ghostVars, gChange,
                 sinceReturn, windowVars>>

RecoveryFires ==                     \* the timeout wins: change({ due: true })
  /\ ~RecoveryPerFailure /\ rPhase = "wait" /\ rLeft = 0
  /\ rPhase' = "fired" /\ rBump' = FALSE
  /\ due' = TRUE /\ why' = why \cup {"timer"}
  /\ hEarly' = (hEarly \/ RecoveryEarly)
  /\ gOwed' = FALSE /\ gOwedAge' = 0 /\ gOwedN' = 1
  /\ UNCHANGED <<active, subscribed, failures, nsWait, nsLeft, rF, rLeft, rArmed, rExpired, loop, sync,
                 sPhase, sFailed, bogus, started, hNoCause, hInactive, hTwin, hReturn2,
                 gQuiet, gRun, gChange, sinceReturn, windowVars>>

RecoveryWaitsAgain ==                \* until(failures !== the captured count)
  /\ ~RecoveryPerFailure /\ rPhase = "fired"
  /\ rBump \/ (failures # rF /\ ~RearmAfterFire)
  /\ rPhase' = "idle" /\ rBump' = FALSE /\ rF' = 0
  /\ UNCHANGED <<due, active, subscribed, failures, nsWait, nsLeft, rLeft, rArmed, rExpired,
                 loop, sync, sPhase, sFailed, why, bogus, started, histVars, ghostVars, gChange,
                 sinceReturn, windowVars>>

ForkedRecoveryFires ==               \* ef2184d02: one of the forked 5-minute waits ends
  /\ RecoveryPerFailure /\ rExpired > 0
  /\ rExpired' = rExpired - 1
  /\ due' = TRUE /\ why' = why \cup {"timer"}
  /\ hEarly' = (hEarly \/ RecoveryEarly)
  /\ gOwed' = FALSE /\ gOwedAge' = 0 /\ gOwedN' = 1
  /\ UNCHANGED <<active, subscribed, failures, nsWait, nsLeft, rPhase, rF, rLeft, rBump, rArmed,
                 loop, sync, sPhase, sFailed, bogus, started, hNoCause, hInactive, hTwin, hReturn2,
                 gQuiet, gRun, gChange, sinceReturn, windowVars>>

\* ---------- time ----------
\* A fiber that the runtime wakes acts at the moment it wakes: no Tick before it.
Urgent ==
  \/ loop = "first"
  \/ (loop = "wait" /\ due /\ (active \/ DueIgnoresActive))
  \/ (nsWait /\ nsLeft = 0)
  \/ ENABLED RecoveryArms \/ ENABLED RecoveryEnds \/ ENABLED RecoveryFires
  \/ ENABLED RecoveryWaitsAgain \/ ENABLED ForkedRecoveryFires

Tick ==
  /\ ~Urgent
  /\ nsLeft' = IF nsWait THEN nsLeft - 1 ELSE nsLeft
  /\ rLeft' = IF rPhase = "wait" THEN rLeft - 1 ELSE rLeft
  /\ rExpired' = rArmed /\ rArmed' = 0
  /\ started' = FALSE /\ sinceReturn' = 9
  /\ gQuiet' = IF subscribed THEN 0 ELSE Min(gQuiet + 1, NoStreamTicks)
  /\ gOwedAge' = IF gOwed THEN Min(gOwedAge + 1, 12) ELSE gOwedAge
  /\ IF InWindow
       THEN /\ wAge' = wAge + 1
            /\ wPhase' = IF wAge + 1 = WindowTicks THEN "done" ELSE "open"
       ELSE UNCHANGED <<wAge, wPhase>>
  /\ UNCHANGED <<due, active, subscribed, failures, nsWait, rPhase, rF, rBump, loop, sync,
                 sPhase, sFailed, why, bogus, histVars, gRun, gOwed, gOwedN, gChange, wS, wCh>>

OpenWindow ==
  /\ CheckWindow /\ wPhase = "before"
  /\ wPhase' = "open" /\ wAge' = 0
  /\ UNCHANGED <<due, active, subscribed, failures, nsWait, nsLeft, recoveryVars, loop, sync,
                 sPhase, sFailed, why, bogus, started, histVars, ghostVars, gChange, sinceReturn, wS, wCh>>

\* An outside event (a sync that ends, the user, the stream) comes after the fibers that woke.
Outside ==
  \/ SyncEnds(TRUE) \/ SyncEnds(FALSE) \/ UserSyncs \/ UserLeaves \/ UserReturns
  \/ StreamSubscribes \/ StreamChanges \/ StreamCloses \/ StreamRefusesKey \/ StreamConnects

Next ==
  \/ LoopRunsFirst \/ LoopTakesDue \/ (~Urgent /\ Outside)
  \/ NoStreamFires \/ RecoveryArms \/ RecoveryEnds \/ RecoveryFires \/ RecoveryWaitsAgain \/ ForkedRecoveryFires
  \/ Tick \/ OpenWindow

Spec == Init /\ [][Next]_vars

\* A VIEW merges the states that differ only in a variable that no checked rule reads and no step reads.
\* RulesView: the configs that leave out TimersMerge and OneSyncAtReturn. BoundView: the configs of HourBound.
RulesView == <<due, active, subscribed, failures, nsWait, nsLeft, rPhase, rF, rLeft, rBump, rArmed, rExpired,
               loop, sync, sPhase, sFailed, why, bogus, hNoCause, hInactive, hEarly,
               gQuiet, gRun, gOwed, gOwedAge, gOwedN, gChange, wPhase, wAge, wS, wCh>>
BoundView == <<due, active, subscribed, failures, nsWait, nsLeft, rPhase, rF, rLeft, rBump, rArmed, rExpired,
               loop, sync, sPhase, sFailed, wPhase, wAge, wS, wCh>>

\* ---------- rules ----------
\* P1. Each own sync has a cause: the plugin start, the stream, the 60-minute timer
\*     after 60 minutes with no subscription, or a recovery.
SyncHasCause == ~hNoCause
\* P2. At most one recovery waits.
OneRecovery == (IF rPhase = "wait" THEN 1 ELSE 0) + rArmed + rExpired <= 1
\* P2. A recovery comes no sooner than 5 min * 2^(n-1), at most 60 min, after the n-th failed run in a row
\*     that came after the last recovery, and never after a good sync with no failure since.
RecoveryWaits == ~hEarly
\* P1. A change that the stream reports while a sync runs or waits is followed by one more sync.
ChangeServed == (loop = "wait" /\ gChange) => due
\* P4. While the user is not active, no own sync starts, except the sync at plugin start.
InactiveNoSync == ~hInactive
\* P5. In each 60 minutes, the own syncs are at most K + M * the changes that the stream reports in them.
HourBound == InWindow => wS <= K + M * wCh
\* Notes of the verifier of #1117 (observation rows)
TimersMerge == ~hTwin
OneSyncAtReturn == ~hReturn2
==============================================================================
