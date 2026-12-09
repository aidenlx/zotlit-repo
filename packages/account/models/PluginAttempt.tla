---------------------------- MODULE PluginAttempt ----------------------------
(* The sign-in attempt of the plugin (vault A), composed: the browser sign-in
   and the code sign-in share one Account row (option a of #921).
   Code: packages/account/src/core/sign-in-attempt.ts: signIn, startCode,
   signInWithCode, cancel (Account.cancelSignIn), finishSignIn, pollCode,
   receiveCallback, the start-up (endRoutes, ObsidianRestarts); the row is
   Account.row (state.ts). The skill verify-account-models names the code
   that each part describes.
   Leaves out: the poll waits (slow_down, refusals, lost polls; table tests of
   pollStep), the pages of the cloud, other vaults, the notices.        *)
EXTENDS Integers, FiniteSets, TLC

CONSTANTS MaxAtt,              \* attempt ids 1..MaxAtt
          Dup,                 \* callbacks that one browser attempt can send (a link opened twice)
          MaxRestarts,
          CancelAlwaysClears,  \* FALSE: design | TRUE: control, Cancel cleared the poll also when refused (an earlier defect, fixed)
          CodeStartEndsRoutes, \* TRUE: design | FALSE: control, a code start kept the routes of a killed app (an earlier defect, fixed)
          FinishChecksAttempt, \* TRUE: design (finishSignIn checks the attempt in the lock) | FALSE: control
          ExpiryChecked,       \* TRUE: design (a callback after the 10 min of its route fails) | FALSE: control
          SyncConsume,         \* TRUE: design (route read to consume in one step) | FALSE: control, an await between
          CancelClearsPoll     \* TRUE: design | FALSE: control, Cancel leaves the poll running

Ids == 1..MaxAtt

VARIABLES row, via, att, sess, read, poll, pollAtt, cbRead, wait, req,
          routes, tx, withdrawn, expired, ended, cbs, checking, exch,
          next, lastStarted, cancelled, consumed, double, lateUse, restarts
vars == <<row, via, att, sess, read, poll, pollAtt, cbRead, wait, req,
          routes, tx, withdrawn, expired, ended, cbs, checking, exch,
          next, lastStarted, cancelled, consumed, double, lateUse, restarts>>

Init == /\ row = "out" /\ via = "none" /\ att = 0 /\ sess = 0 /\ read = "none"
        /\ poll = "none" /\ pollAtt = 0 /\ cbRead = FALSE /\ wait = "none" /\ req = 0
        /\ routes = {} /\ tx = {} /\ withdrawn = {} /\ expired = {} /\ ended = {}
        /\ cbs = [i \in Ids |-> 0] /\ checking = [i \in Ids |-> 0] /\ exch = {}
        /\ next = 1 /\ lastStarted = 0 /\ cancelled = {} /\ consumed = {}
        /\ double = FALSE /\ lateUse = FALSE /\ restarts = 0

StartsAnew == row = "out" \/ (row = "signingIn" /\ via = "refusedEnded")
Waits(i) == row = "signingIn" /\ att = i

\* ---------- you ----------
YouSignInInTheBrowser ==   \* signIn: SignInStarted, endRoutes, pending.begin, the page opens
  /\ next \in Ids /\ StartsAnew
  /\ row' = "signingIn" /\ via' = "browser" /\ att' = next /\ next' = next + 1 /\ lastStarted' = next
  /\ routes' = {next} /\ tx' = {next} /\ withdrawn' = {} /\ cbs' = [cbs EXCEPT ![next] = Dup]
  /\ UNCHANGED <<sess, read, poll, pollAtt, cbRead, wait, req, expired, ended, checking, exch,
                 cancelled, consumed, double, lateUse, restarts>>

YouUseACode ==             \* startCode (in the lock), then the code request
  /\ next \in Ids
  /\ \/ /\ StartsAnew
        /\ routes' = IF CodeStartEndsRoutes THEN {} ELSE routes
        /\ tx' = IF CodeStartEndsRoutes THEN {} ELSE tx
        /\ withdrawn' = IF CodeStartEndsRoutes THEN {} ELSE withdrawn
        /\ UNCHANGED <<ended, cancelled>>
     \/ /\ row = "signingIn" /\ via = "browser"    \* SwitchedToCode, withdraw the browser attempt
        /\ withdrawn' = withdrawn \cup {att} /\ tx' = tx \ {att} /\ ended' = ended \cup {att}
        /\ cancelled' = cancelled \cup {att}
        /\ UNCHANGED routes
  /\ row' = "signingIn" /\ via' = "getting" /\ att' = next /\ next' = next + 1 /\ lastStarted' = next
  /\ req' = next /\ wait' = "none"
  /\ UNCHANGED <<sess, read, poll, pollAtt, cbRead, expired, cbs, checking, exch, consumed, double, lateUse, restarts>>

YouCancel ==               \* cancelSignIn
  /\ row \in {"signingIn", "in"}
  /\ IF row = "signingIn"
       THEN /\ row' = "out" /\ via' = "none" /\ cancelled' = cancelled \cup {att}
            /\ IF via = "browser"
                 THEN withdrawn' = withdrawn \cup {att} /\ tx' = tx \ {att} /\ ended' = ended \cup {att}
                 ELSE UNCHANGED <<withdrawn, tx, ended>>
            /\ poll' = IF CancelClearsPoll THEN "none" ELSE poll
            /\ wait' = "none"
       ELSE /\ poll' = IF CancelAlwaysClears THEN "none" ELSE poll
            /\ wait' = IF CancelAlwaysClears THEN "none" ELSE wait
            /\ UNCHANGED <<row, via, cancelled, withdrawn, tx, ended>>
  /\ UNCHANGED <<att, sess, read, pollAtt, cbRead, req, routes, expired, cbs, checking, exch,
                 next, lastStarted, consumed, double, lateUse, restarts>>

YouSignOut ==
  /\ row = "in" /\ row' = "out" /\ read' = "none"
  /\ UNCHANGED <<via, att, sess, poll, pollAtt, cbRead, wait, req, routes, tx, withdrawn, expired, ended,
                 cbs, checking, exch, next, lastStarted, cancelled, consumed, double, lateUse, restarts>>

ObsidianRestarts ==        \* a killed app; the start-up ends the expired routes, all routes when signed in
  /\ restarts < MaxRestarts /\ restarts' = restarts + 1
  /\ row' = (IF row = "in" THEN "in" ELSE "out") /\ via' = "none"
  /\ read' = IF row = "in" THEN "done" ELSE "none"
  /\ poll' = "none" /\ cbRead' = FALSE /\ wait' = "none" /\ req' = 0 /\ checking' = [i \in Ids |-> 0] /\ exch' = {}
  /\ LET kept == IF row = "in" THEN {} ELSE routes \ expired
     IN /\ routes' = kept /\ tx' = tx \cap kept /\ withdrawn' = withdrawn \cap kept
        /\ ended' = withdrawn \cap kept
  /\ UNCHANGED <<att, sess, pollAtt, expired, cbs, next, lastStarted, cancelled, consumed, double, lateUse>>

\* ---------- the cloud and the clock ----------
CodeAnswer ==              \* the device code request answers
  /\ req # 0 /\ req' = 0
  /\ IF Waits(req) /\ via = "getting"
       THEN \/ via' = "shown" /\ poll' = "polling" /\ pollAtt' = req /\ UNCHANGED <<row, wait>>
            \/ via' = "refused" /\ wait' = "running" /\ UNCHANGED <<row, poll, pollAtt>>
            \/ row' = "out" /\ via' = "none" /\ UNCHANGED <<poll, pollAtt, wait>>
       ELSE UNCHANGED <<row, via, poll, pollAtt, wait>>
  /\ UNCHANGED <<att, sess, read, cbRead, routes, tx, withdrawn, expired, ended, cbs, checking, exch,
                 next, lastStarted, cancelled, consumed, double, lateUse, restarts>>

StartTimePasses ==
  /\ wait = "running" /\ wait' = "none"
  /\ via' = IF row = "signingIn" /\ via = "refused" THEN "refusedEnded" ELSE via
  /\ UNCHANGED <<row, att, sess, read, poll, pollAtt, cbRead, req, routes, tx, withdrawn, expired, ended,
                 cbs, checking, exch, next, lastStarted, cancelled, consumed, double, lateUse, restarts>>

PollAnswers ==             \* pollCode: allowed, or expired or denied
  /\ poll = "polling"
  /\ \/ /\ IF Waits(pollAtt) \/ ~FinishChecksAttempt
             THEN row' = "in" /\ via' = "none" /\ sess' = pollAtt /\ read' = "loading" /\ poll' = "reading"
             ELSE UNCHANGED <<row, via, sess, read>> /\ poll' = "none"
     \/ /\ IF Waits(pollAtt) THEN row' = "out" /\ via' = "none" ELSE UNCHANGED <<row, via>>
        /\ poll' = "none" /\ UNCHANGED <<sess, read>>
  /\ UNCHANGED <<att, pollAtt, cbRead, wait, req, routes, tx, withdrawn, expired, ended, cbs, checking, exch,
                 next, lastStarted, cancelled, consumed, double, lateUse, restarts>>

ReadAnswers ==             \* the first account read ends (AccountLoaded or AccountLoadFailed)
  /\ poll = "reading" \/ cbRead
  /\ read' = IF row = "in" THEN "done" ELSE read
  /\ poll' = (IF poll = "reading" THEN "none" ELSE poll) /\ cbRead' = FALSE
  /\ UNCHANGED <<row, via, att, sess, pollAtt, wait, req, routes, tx, withdrawn, expired, ended, cbs,
                 checking, exch, next, lastStarted, cancelled, consumed, double, lateUse, restarts>>

RouteExpires(i) ==
  /\ i \in routes \ expired /\ expired' = expired \cup {i}
  /\ UNCHANGED <<row, via, att, sess, read, poll, pollAtt, cbRead, wait, req, routes, tx, withdrawn, ended,
                 cbs, checking, exch, next, lastStarted, cancelled, consumed, double, lateUse, restarts>>

\* ---------- a callback link of attempt i reaches vault A (receiveCallback) ----------
Consume(i) ==
  /\ routes' = routes \ {i} /\ tx' = tx \ {i} /\ withdrawn' = withdrawn \ {i} /\ ended' = ended \cup {i}
  /\ exch' = exch \cup {i} /\ consumed' = consumed \cup {i}
  /\ double' = (double \/ i \in consumed)

CallbackArrives(i) ==
  /\ cbs[i] > 0 /\ cbs' = [cbs EXCEPT ![i] = @ - 1]
  /\ LET resumed == StartsAnew /\ i \in routes /\ i \notin ended
         row2 == IF resumed THEN "signingIn" ELSE row
         att2 == IF resumed THEN i ELSE att
     IN CASE i \in ended /\ i \in withdrawn ->                       \* Withdrawn: end the route
               /\ routes' = routes \ {i} /\ withdrawn' = withdrawn \ {i} /\ tx' = tx \ {i}
               /\ UNCHANGED <<row, via, att, ended, exch, consumed, double, lateUse, checking>>
          [] i \notin routes \/ i \in ended ->                       \* used or unknown state
               UNCHANGED <<row, via, att, routes, tx, withdrawn, ended, exch, consumed, double, lateUse, checking>>
          [] ~(row2 = "signingIn" /\ att2 = i) ->                    \* not the attempt that waits
               UNCHANGED <<row, via, att, routes, tx, withdrawn, ended, exch, consumed, double, lateUse, checking>>
          [] ExpiryChecked /\ i \in expired ->                       \* expired: end the route, fail the attempt
               /\ routes' = routes \ {i} /\ tx' = tx \ {i} /\ ended' = ended \cup {i}
               /\ row' = "out" /\ via' = "none" /\ att' = att2
               /\ UNCHANGED <<withdrawn, exch, consumed, double, lateUse, checking>>
          [] i \notin tx ->                                          \* no transaction: consume, fail
               /\ routes' = routes \ {i} /\ ended' = ended \cup {i} /\ row' = "out" /\ via' = "none" /\ att' = att2
               /\ UNCHANGED <<tx, withdrawn, exch, consumed, double, lateUse, checking>>
          [] SyncConsume ->
               /\ row' = row2 /\ via' = (IF resumed THEN "browser" ELSE via) /\ att' = att2
               /\ lateUse' = (lateUse \/ i \in expired)
               /\ Consume(i) /\ UNCHANGED checking
          [] OTHER ->
               /\ row' = row2 /\ via' = (IF resumed THEN "browser" ELSE via) /\ att' = att2
               /\ checking' = [checking EXCEPT ![i] = @ + 1] /\ lateUse' = (lateUse \/ i \in expired)
               /\ UNCHANGED <<routes, tx, withdrawn, ended, exch, consumed, double>>
  /\ UNCHANGED <<sess, read, poll, pollAtt, cbRead, wait, req, expired, next, lastStarted, cancelled, restarts>>

ConsumeAfterAwait(i) ==    \* control only: the consume after an await
  /\ checking[i] > 0 /\ checking' = [checking EXCEPT ![i] = @ - 1] /\ Consume(i)
  /\ UNCHANGED <<row, via, att, sess, read, poll, pollAtt, cbRead, wait, req, expired, cbs,
                 next, lastStarted, cancelled, lateUse, restarts>>

ExchangeAnswers(i) ==      \* exchangeCode, then finishSignIn in the lock and the read
  /\ i \in exch /\ exch' = exch \ {i}
  /\ \/ /\ IF Waits(i) \/ ~FinishChecksAttempt
             THEN row' = "in" /\ via' = "none" /\ sess' = i /\ read' = "loading" /\ cbRead' = TRUE
             ELSE UNCHANGED <<row, via, sess, read, cbRead>>
     \/ /\ IF Waits(i) THEN row' = "out" /\ via' = "none" ELSE UNCHANGED <<row, via>>   \* exchange fails
        /\ UNCHANGED <<sess, read, cbRead>>
  /\ UNCHANGED <<att, poll, pollAtt, wait, req, routes, tx, withdrawn, expired, ended, cbs, checking,
                 next, lastStarted, cancelled, consumed, double, lateUse, restarts>>

Done == UNCHANGED vars

Next == \/ YouSignInInTheBrowser \/ YouUseACode \/ YouCancel \/ YouSignOut \/ ObsidianRestarts
        \/ CodeAnswer \/ StartTimePasses \/ PollAnswers \/ ReadAnswers
        \/ \E i \in Ids : RouteExpires(i) \/ CallbackArrives(i) \/ ConsumeAfterAwait(i) \/ ExchangeAnswers(i)
        \/ Done
Spec == Init /\ [][Next]_vars

\* ---------- rules ----------
\* a "Loading" account row always has a read that will end it
R_ReadRuns == (row = "in" /\ read = "loading") => (poll = "reading" \/ cbRead)
\* the vault signs in only with the sign-in that you started last
R_SignInIsYours == row = "in" => sess = lastStarted
\* an attempt that you cancelled or left for a code signs in no vault
R_CancelHolds == row = "in" => sess \notin cancelled
\* a callback that comes after the 10 min of its route goes to no exchange
R_ExpiredRouteUnused == ~lateUse
\* one callback code goes to the cloud once
R_OneExchangePerCode == ~double
\* the code poll runs only for the code attempt that waits
R_PollFollowsAttempt == poll = "polling" => Waits(pollAtt)
=============================================================================
