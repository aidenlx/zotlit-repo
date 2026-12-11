----------------------------- MODULE LibraryStream -----------------------------
(* When ZotLit connects to the Zotero stream, and when the stream makes a sync due.
   The skill verify-sync-schedule-models names the code that each part describes.
   Code: packages/plugin-services/src/obsidian/library-source/library-stream.ts,
   the session of one key: the loop for (;;) of connection, delayAfter
   (FIRST_RETRY, LONGEST_RETRY, RATE_LIMIT_WAIT), the reset of failures after a
   subscription of LONGEST_RETRY, the refused key (invalidKey: emit changed, wait
   for ports.synced to pass the count it saw), waitFor(ports.active).
   One Tick is 10 seconds: the retry that the stream server sends in connected
   (retryTime 10 of zotero-stream-server, the same as FIRST_RETRY).
   The model counts what the session makes: connections, and the changed that it
   emits itself (a subscription after a failure, a refused key). A topicUpdated
   changes no state of the session, so the model leaves it out.
   Leaves out: a key change (switchMap starts a new session), a retry other than
   10 s in connected, committed and changesNothing, the scope that closes. *)
EXTENDS Naturals

CONSTANTS MaxConn,             \* ConnectBound: the most connections in 60 min
          MaxSelf,             \* ResyncBound: the most changed that the session emits itself in 60 min
          CheckWindow,         \* "none" | "connections" | "resyncs": what the window counts
          RefuseAfterSubscribe, \* FALSE: the stream server sends 4403 only before subscriptionsCreated
          ResetAtSubscribe,    \* FALSE: code | TRUE: ef2184d02, failures = 0 at each subscription
          RefusalSkipsWait     \* FALSE: code | TRUE: bed4f90fa, continue after the good sync that follows 4403

Retry == 1                     \* retryMs: 10 s
Longest == 60                  \* LONGEST_RETRY: 10 min
RateWait == 6                  \* RATE_LIMIT_WAIT: 1 min
MaxFail == 7                   \* 10 s * 2^6 = 640 s > 10 min: the wait no longer grows
WindowTicks == 360             \* 60 min
Min(a, b) == IF a < b THEN a ELSE b
Max(a, b) == IF a > b THEN a ELSE b
Backoff(f, r) == LET b == Min(Retry * 2^(f - 1), Longest)    \* delayAfter
                 IN IF r = "rateLimited" THEN Max(b, RateWait) ELSE b
Bound == IF CheckWindow = "connections" THEN MaxConn ELSE MaxSelf

VARIABLES
  phase,          \* start | open | up | refused | sleep: the session
  failures,       \* failures of the session, saturated at MaxFail
  upFor,          \* Ticks since subscriptionsCreated, at most Longest
  left,           \* Ticks of Effect.sleep(delayAfter(...)) left
  active,         \* ports.active
  gRun, gWait, gReason, gSynced, gUp,   \* the promise, kept apart from the code
  hEarly, hInactive,                    \* history of broken promises
  wPhase, wAge, wN                      \* the window of ConnectBound or ResyncBound

vars == <<phase, failures, upFor, left, active, gRun, gWait, gReason, gSynced, gUp,
          hEarly, hInactive, wPhase, wAge, wN>>
ghostVars == <<gRun, gWait, gReason, gSynced, gUp>>
windowVars == <<wPhase, wAge, wN>>

Init ==
  /\ phase = "start" /\ failures = 0 /\ upFor = 0 /\ left = 0 /\ active \in BOOLEAN
  /\ gRun = 0 /\ gWait = 0 /\ gReason = "none" /\ gSynced = FALSE /\ gUp = 0
  /\ hEarly = FALSE /\ hInactive = FALSE
  /\ wPhase = "before" /\ wAge = 0 /\ wN = 0

InWindow == wPhase = "open"
\* A counted step can open the window: the most steps in 60 minutes are in a window that starts at one.
Count(kind) ==
  IF CheckWindow = kind /\ wPhase = "before"
    THEN \/ /\ wPhase' = "open" /\ wAge' = 0 /\ wN' = 1
         \/ UNCHANGED <<wPhase, wAge, wN>>
    ELSE /\ wN' = IF InWindow /\ CheckWindow = kind THEN Min(wN + 1, Bound + 1) ELSE wN
         /\ UNCHANGED <<wPhase, wAge>>
Early == gWait < Backoff(gRun, gReason) \/ (gReason = "invalidKey" /\ ~gSynced)

SessionStarts ==                 \* the first connection of the session (the plugin starts, or a key)
  /\ phase = "start"
  /\ phase' = "open" /\ Count("connections")
  /\ UNCHANGED <<failures, upFor, left, active, ghostVars, hEarly, hInactive>>

Subscribes ==                    \* subscriptionsCreated with a subscription: emit subscribed, changed after a failure
  /\ phase = "open"
  /\ phase' = "up" /\ upFor' = 0 /\ gUp' = 0
  /\ IF failures > 0 THEN Count("resyncs") ELSE UNCHANGED windowVars
  /\ failures' = IF ResetAtSubscribe THEN 0 ELSE failures
  /\ UNCHANGED <<left, active, gRun, gWait, gReason, gSynced, hEarly, hInactive>>

Closes(r) ==                     \* the socket closes with reason r; failures++
  /\ phase \in {"open", "up"}
  /\ r = "invalidKey" => (phase = "open" \/ RefuseAfterSubscribe)
  /\ LET kept == IF phase = "up" /\ upFor >= Longest /\ ~ResetAtSubscribe THEN 0 ELSE failures
         f == Min(kept + 1, MaxFail)
     IN /\ failures' = f
        /\ IF r = "invalidKey"
             THEN phase' = "refused" /\ left' = left /\ Count("resyncs")   \* emit changed, wait for a good sync
             ELSE phase' = "sleep" /\ left' = Backoff(f, r) /\ UNCHANGED windowVars
  /\ gRun' = Min((IF phase = "up" /\ gUp >= Longest THEN 0 ELSE gRun) + 1, MaxFail)
  /\ gWait' = 0 /\ gReason' = r /\ gSynced' = FALSE
  /\ upFor' = 0 /\ gUp' = 0
  /\ UNCHANGED <<active, hEarly, hInactive>>

GoodSync ==                      \* ports.synced passes the count that it saw at the 4403
  /\ phase = "refused"
  /\ gSynced' = TRUE /\ gWait' = 0
  /\ IF RefusalSkipsWait
       THEN /\ phase' = "open" /\ left' = left /\ Count("connections")
            /\ hEarly' = TRUE                         \* gWait' = 0 < every backoff
            /\ hInactive' = (hInactive \/ ~active)
       ELSE /\ phase' = "sleep" /\ left' = Backoff(failures, "invalidKey")
            /\ UNCHANGED <<windowVars, hEarly, hInactive>>
  /\ UNCHANGED <<failures, upFor, active, gRun, gReason, gUp>>

Reconnects ==                    \* the sleep ended and waitFor(ports.active) passed: connection again
  /\ phase = "sleep" /\ left = 0 /\ active
  /\ phase' = "open" /\ Count("connections")
  /\ hEarly' = (hEarly \/ Early)
  /\ UNCHANGED <<failures, upFor, left, active, ghostVars, hInactive>>

UserLeaves ==
  /\ active /\ active' = FALSE
  /\ UNCHANGED <<phase, failures, upFor, left, ghostVars, hEarly, hInactive, windowVars>>

UserReturns ==
  /\ ~active /\ active' = TRUE
  /\ UNCHANGED <<phase, failures, upFor, left, ghostVars, hEarly, hInactive, windowVars>>

Tick ==
  /\ phase # "start"
  /\ left' = IF phase = "sleep" /\ left > 0 THEN left - 1 ELSE left
  /\ upFor' = IF phase = "up" THEN Min(upFor + 1, Longest) ELSE upFor
  /\ gUp' = IF phase = "up" THEN Min(gUp + 1, Longest) ELSE gUp
  /\ gWait' = Min(gWait + 1, Longest)
  /\ IF InWindow
       THEN /\ wAge' = wAge + 1
            /\ wPhase' = IF wAge + 1 = WindowTicks THEN "done" ELSE "open"
       ELSE UNCHANGED <<wAge, wPhase>>
  /\ UNCHANGED <<phase, failures, active, gRun, gReason, gSynced, hEarly, hInactive, wN>>

Next ==
  \/ SessionStarts \/ Subscribes
  \/ Closes("dropped") \/ Closes("rateLimited") \/ Closes("invalidKey")
  \/ GoodSync \/ Reconnects \/ UserLeaves \/ UserReturns \/ Tick

Spec == Init /\ [][Next]_vars

\* The configs of the bounds read only the code and the window.
BoundView == <<phase, failures, upFor, left, active, wPhase, wAge, wN>>

\* ---------- rules ----------
\* P3. After a close, the next connection waits 10 s * 2^(n-1), at most 10 min, where n counts the closes
\*     since the last subscription that stayed up 10 min; at least 1 min after a 4429; after a 4403,
\*     a good sync first, and the wait from that sync.
BackoffKept == ~hEarly
\* P4. While the user is not active, no connection starts, except the first of the session.
InactiveNoConnect == ~hInactive
\* P5. In each 60 minutes, at most MaxConn connections start.
ConnectBound == (InWindow /\ CheckWindow = "connections") => wN <= MaxConn
\* P5. In each 60 minutes, the session itself emits changed at most MaxSelf times.
ResyncBound == (InWindow /\ CheckWindow = "resyncs") => wN <= MaxSelf
==============================================================================
