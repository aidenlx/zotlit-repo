----------------------------- MODULE LibraryStream -----------------------------
(* When ZotLit connects to the Zotero stream, and when the stream makes a sync due.
   The skill verify-sync-schedule-models names the code that each part describes.
   Code: packages/plugin-services/src/obsidian/library-source/library-stream.ts,
   the session of one key: the loop for (;;) of connection, delayAfter
   (FIRST_RETRY, LONGEST_RETRY, RATE_LIMIT_WAIT), the reset of failures after a
   subscription of LONGEST_RETRY, the refused key (invalidKey: emit changed, wait
   for ports.synced to pass the count it saw), waitFor(ports.active), and
   untilNetworkReturns (makeWake of @zotlit/shared/wait on ports.networkReturns):
   it ends the wait after a dropped socket, but not the retry of the server.
   The model counts what the session makes: connections, and the changed that it
   emits itself (a subscription after a failure, a refused key). A topicUpdated
   changes no state of the session, so the model leaves it out. *)
EXTENDS Naturals

CONSTANTS MaxConn,              \* ConnectBound: the most connections in 60 min, past one for each return of the network that ends a wait
          MaxSelf,              \* ResyncBound: the most changed that the session emits itself in 60 min, past one for each such return
          CheckWindow,          \* what the window counts
          RefuseAfterSubscribe, \* FALSE: the stream server sends 4403 only before subscriptionsCreated
          ResetAtSubscribe,     \* FALSE: code | TRUE: ef2184d02, failures = 0 at each subscription
          RefusalSkipsWait,     \* FALSE: code | TRUE: bed4f90fa, continue after the good sync that follows 4403
          ReconnectIgnoresActive, \* FALSE: code | TRUE: control, no waitFor(ports.active) after the sleep
          SubscriptionTimeLost,  \* FALSE: code | TRUE: control, no subscribedAt = now at subscriptionsCreated
          WakesMerged,           \* TRUE: code (makeWake: one wake in 10 s) | FALSE: control, each return wakes
          WakeKeepsRetry,        \* TRUE: code (a return does not end the retry of the server) | FALSE: control
          WakeEndsEveryWait      \* FALSE: code (only a dropped socket) | TRUE: control, also after a 4429, a 4400 and a 4403

ASSUME /\ {MaxConn, MaxSelf} \subseteq Nat
       /\ CheckWindow \in {"none", "connections", "resyncs"}
       /\ {RefuseAfterSubscribe, ResetAtSubscribe, RefusalSkipsWait, ReconnectIgnoresActive,
           SubscriptionTimeLost, WakesMerged, WakeKeepsRetry, WakeEndsEveryWait} \subseteq BOOLEAN

Retry == 1                      \* retryMs: 10 s
Longest == 60                   \* LONGEST_RETRY
RateWait == 6                   \* RATE_LIMIT_WAIT
WindowTicks == 360
Min(a, b) == IF a < b THEN a ELSE b
Max(a, b) == IF a > b THEN a ELSE b
Backoff(f, r) == LET b == Min(Retry * 2^(f - 1), Longest)    \* delayAfter
                 IN IF r = "rateLimited" THEN Max(b, RateWait) ELSE b
\* The count of failures past which delayAfter stays at LONGEST_RETRY.
MaxFail == IF Retry = 0 THEN 1 ELSE CHOOSE f \in 1..Longest :
             Backoff(f, "dropped") = Longest /\ (f = 1 \/ Backoff(f - 1, "dropped") < Longest)
Bound == IF CheckWindow = "connections" THEN MaxConn ELSE MaxSelf
\* The promise, apart from delayAfter: 10 s, 2 times longer for each close in a row, to 10 minutes;
\* at least 1 minute after a 4429. A change of the code values above does not change it.
PromiseLongest == 60
PromisedWait(n, r) == LET b == Min(2^(n - 1), PromiseLongest)
                      IN IF r = "rateLimited" THEN Max(b, 6) ELSE b
PromisedRetry == 1              \* the shortest wait after a close, also when the network returns
PromiseMaxFail == CHOOSE n \in 1..PromiseLongest :
                    PromisedWait(n, "dropped") = PromiseLongest /\ (n = 1 \/ PromisedWait(n - 1, "dropped") < PromiseLongest)

VARIABLES
  phase,          \* start | open | up | refused | sleep: the session
  failures,
  upFor,          \* closedAt - subscribedAt in Ticks, at most Longest
  left,           \* Ticks of Effect.sleep(delayAfter(...)) left
  retryLeft,      \* Ticks of sleepForRetry(retryMs) left, which a return does not end
  wakeable,       \* the reason of the close lets a return end the wait
  wokeNow,        \* makeWake woke at this moment: wokeAt is less than 10 s ago
  active,         \* ports.active
  closesInARow, waited, lastReason, syncedSinceRefusal,   \* the promise, kept apart from the code
  subscribedFor,  \* the promise: Ticks since the subscriptionsCreated of the server, at most PromiseLongest
  returnedInWait, \* the promise: the network returned since the last close
  returnPaid,     \* the returns of this moment paid for a step in the window
  connectedEarly, connectedWhileInactive,
  window, windowAge, countInWindow

vars == <<phase, failures, upFor, left, retryLeft, wakeable, wokeNow, active, closesInARow, waited, lastReason,
          syncedSinceRefusal, subscribedFor, returnedInWait, returnPaid, connectedEarly, connectedWhileInactive, window, windowAge, countInWindow>>
ghostVars == <<closesInARow, waited, lastReason, syncedSinceRefusal, subscribedFor>>
windowVars == <<window, windowAge, countInWindow>>
wakeVars == <<retryLeft, wakeable, wokeNow, returnedInWait, returnPaid>>

Init ==
  /\ phase = "start" /\ failures = 0 /\ upFor = 0 /\ left = 0 /\ active \in BOOLEAN
  /\ closesInARow = 0 /\ waited = 0 /\ lastReason = "none" /\ syncedSinceRefusal = FALSE
  /\ subscribedFor = 0
  /\ retryLeft = 0 /\ wakeable = FALSE /\ wokeNow = FALSE /\ returnedInWait = FALSE /\ returnPaid = FALSE
  /\ connectedEarly = FALSE /\ connectedWhileInactive = FALSE
  /\ window = "before" /\ windowAge = 0 /\ countInWindow = 0

InWindow == window = "open"
\* A counted step can open the window: the most steps in 60 minutes are in a window that starts at one.
Count(kind) ==
  IF CheckWindow = kind /\ window = "before"
    THEN \/ /\ window' = "open" /\ windowAge' = 0 /\ countInWindow' = 1
         \/ UNCHANGED windowVars
    ELSE /\ countInWindow' = IF InWindow /\ CheckWindow = kind THEN Min(countInWindow + 1, Bound + 1) ELSE countInWindow
         /\ UNCHANGED <<window, windowAge>>
Early == \/ waited < IF lastReason = "dropped" /\ returnedInWait THEN PromisedRetry
                                                              ELSE PromisedWait(closesInARow, lastReason)
         \/ (lastReason = "invalidKey" /\ ~syncedSinceRefusal)

SessionStarts ==                 \* the first connection of the session (the plugin starts, or a key)
  /\ phase = "start"
  /\ phase' = "open" /\ Count("connections")
  /\ UNCHANGED <<failures, upFor, left, active, ghostVars, connectedEarly, connectedWhileInactive>>

Subscribes ==                    \* subscriptionsCreated with a subscription: emit subscribed, changed after a failure
  /\ phase = "open"
  /\ phase' = "up" /\ subscribedFor' = 0
  /\ upFor' = IF SubscriptionTimeLost THEN Longest ELSE 0   \* subscribedAt stays 0: closedAt - 0 is large
  /\ IF failures > 0 THEN Count("resyncs") ELSE UNCHANGED windowVars
  /\ failures' = IF ResetAtSubscribe THEN 0 ELSE failures
  /\ UNCHANGED <<left, active, closesInARow, waited, lastReason, syncedSinceRefusal,
                 connectedEarly, connectedWhileInactive>>

Closes(r) ==                     \* the socket closes with reason r; failures++
  /\ phase \in {"open", "up"}
  /\ r = "invalidKey" => (phase = "open" \/ RefuseAfterSubscribe)
  /\ LET kept == IF phase = "up" /\ upFor >= Longest /\ ~ResetAtSubscribe THEN 0 ELSE failures
         f == Min(kept + 1, MaxFail)
     IN /\ failures' = f
        /\ IF r = "invalidKey"
             THEN phase' = "refused" /\ left' = left /\ Count("resyncs")   \* emit changed, wait for a good sync
             ELSE phase' = "sleep" /\ left' = Backoff(f, r) /\ UNCHANGED windowVars
  /\ closesInARow' = Min((IF phase = "up" /\ subscribedFor >= PromiseLongest THEN 0 ELSE closesInARow) + 1,
                         PromiseMaxFail)
  /\ waited' = 0 /\ lastReason' = r /\ syncedSinceRefusal' = FALSE
  /\ retryLeft' = Retry /\ wakeable' = (r = "dropped" \/ WakeEndsEveryWait) /\ returnedInWait' = FALSE
  /\ UNCHANGED <<wokeNow, returnPaid>>
  /\ upFor' = 0 /\ subscribedFor' = 0
  /\ UNCHANGED <<active, connectedEarly, connectedWhileInactive>>

GoodSync ==                      \* ports.synced passes the count that it saw at the 4403
  /\ phase = "refused"
  /\ syncedSinceRefusal' = TRUE /\ waited' = 0
  /\ UNCHANGED <<failures, upFor, active, closesInARow, lastReason, subscribedFor>>
  /\ IF RefusalSkipsWait
       THEN /\ phase' = "open" /\ left' = left /\ Count("connections")
            /\ connectedEarly' = (connectedEarly \/ Early')
            /\ connectedWhileInactive' = (connectedWhileInactive \/ ~active)
       ELSE /\ phase' = "sleep" /\ left' = Backoff(failures, "invalidKey")
            /\ UNCHANGED <<windowVars, connectedEarly, connectedWhileInactive>>

Reconnects ==                    \* the sleep ended and waitFor(ports.active) passed: connection again
  /\ phase = "sleep" /\ left = 0 /\ (active \/ ReconnectIgnoresActive)
  /\ phase' = "open" /\ Count("connections")
  /\ connectedEarly' = (connectedEarly \/ Early)
  /\ connectedWhileInactive' = (connectedWhileInactive \/ ~active)
  /\ UNCHANGED <<failures, upFor, left, active, ghostVars>>

\* The returns that end a wait at one moment pay for one connection or one changed that the window counted before them.
PayForStep ==
  IF InWindow /\ countInWindow > 0 /\ ~returnPaid
    THEN countInWindow' = countInWindow - 1 /\ returnPaid' = TRUE
    ELSE UNCHANGED <<countInWindow, returnPaid>>

NetworkReturns ==                \* an online event: untilNetworkReturns ends the sleep, and the retry of the server stays
  /\ phase # "start"
  /\ IF phase = "sleep" /\ left > 0 /\ wakeable /\ ~(WakesMerged /\ wokeNow)
       THEN left' = (IF WakeKeepsRetry THEN Min(left, retryLeft) ELSE 0) /\ wokeNow' = TRUE /\ PayForStep
       ELSE UNCHANGED <<left, wokeNow, returnPaid, countInWindow>>
  /\ returnedInWait' = TRUE
  /\ UNCHANGED <<phase, failures, upFor, active, retryLeft, wakeable, ghostVars, connectedEarly,
                 connectedWhileInactive, window, windowAge>>

UserLeaves ==
  /\ active /\ active' = FALSE
  /\ UNCHANGED <<phase, failures, upFor, left, ghostVars, connectedEarly, connectedWhileInactive, windowVars>>

UserReturns ==
  /\ ~active /\ active' = TRUE
  /\ UNCHANGED <<phase, failures, upFor, left, ghostVars, connectedEarly, connectedWhileInactive, windowVars>>

Tick ==
  /\ phase # "start"
  /\ left' = IF phase = "sleep" /\ left > 0 THEN left - 1 ELSE left
  /\ retryLeft' = IF phase = "sleep" /\ retryLeft > 0 THEN retryLeft - 1 ELSE retryLeft
  /\ wokeNow' = FALSE /\ returnPaid' = FALSE
  /\ upFor' = IF phase = "up" THEN Min(upFor + 1, Longest) ELSE upFor
  /\ subscribedFor' = IF phase = "up" THEN Min(subscribedFor + 1, PromiseLongest) ELSE subscribedFor
  /\ waited' = Min(waited + 1, PromiseLongest)
  /\ IF InWindow
       THEN /\ windowAge' = windowAge + 1
            /\ window' = IF windowAge + 1 = WindowTicks THEN "done" ELSE "open"
       ELSE UNCHANGED <<windowAge, window>>
  /\ UNCHANGED <<phase, failures, active, wakeable, closesInARow, lastReason, syncedSinceRefusal, returnedInWait,
                 connectedEarly, connectedWhileInactive, countInWindow>>

Next ==
  \/ /\ SessionStarts \/ Subscribes \/ GoodSync \/ Reconnects \/ UserLeaves \/ UserReturns
     /\ UNCHANGED wakeVars
  \/ Closes("dropped") \/ Closes("rateLimited") \/ Closes("refused") \/ Closes("invalidKey")
  \/ NetworkReturns \/ Tick

Spec == Init /\ [][Next]_vars

\* A VIEW merges the states that differ only in the variables that it leaves out. The runner
\* refuses a config with VIEW BoundView that checks a rule outside BoundViewRules.
\* Only a return during a sleep reads retryLeft and wakeable, and each close writes both.
WakeInView == IF phase = "sleep" /\ left > 0 /\ wakeable THEN <<retryLeft>> ELSE <<>>
BoundView == <<phase, failures, upFor, left, WakeInView, wokeNow, returnPaid, active, window, windowAge, countInWindow>>
BoundViewRules == {"ConnectBound", "ResyncBound"}

TypeOK ==
  /\ phase \in {"start", "open", "up", "refused", "sleep"}
  /\ failures \in 0..MaxFail /\ closesInARow \in 0..PromiseMaxFail
  /\ upFor \in 0..Longest /\ left \in 0..Longest
  /\ waited \in 0..PromiseLongest /\ subscribedFor \in 0..PromiseLongest
  /\ lastReason \in {"none", "dropped", "rateLimited", "refused", "invalidKey"}
  /\ retryLeft \in 0..Retry
  /\ {wakeable, wokeNow, returnedInWait, returnPaid, active, syncedSinceRefusal, connectedEarly, connectedWhileInactive} \subseteq BOOLEAN
  /\ window \in {"before", "open", "done"} /\ windowAge \in 0..WindowTicks
  /\ countInWindow \in 0..(Bound + 1)

\* P3. After a close, the next connection waits 10 s * 2^(n-1), at most 10 min, where n counts the closes
\*     since the last subscription that stayed up 10 min; at least 1 min after a 4429; after a 4403,
\*     a good sync first, and the wait from that sync. A return of the network ends the wait after a
\*     dropped socket, but no sooner than the 10 s that the server asks for.
BackoffKept == ~connectedEarly
\* P4. While the user is not active, no connection starts, except the first of the session.
InactiveNoConnect == ~connectedWhileInactive
\* P5. In each 60 minutes, at most MaxConn connections start, and one more for each return of the network
\*     that ends a wait. Returns less than 10 s apart are one.
ConnectBound == (InWindow /\ CheckWindow = "connections") => countInWindow <= MaxConn
\* P5. In each 60 minutes, the session itself emits changed at most MaxSelf times, and one more for each such return.
ResyncBound == (InWindow /\ CheckWindow = "resyncs") => countInWindow <= MaxSelf
==============================================================================
