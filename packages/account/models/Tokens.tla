---------------------------- MODULE Tokens ----------------------------
(* The account row of vault A in the plugin (desktop or mobile: the row is
   the same), its access token, the refresh with rotation and the reuse
   window of the cloud, the account read (GET /v1/account) of the api, and a
   second vault B of the same account. The skill verify-account-models
   names the code that each part describes.
   A vault ends on the cloud by a password reset or change with "Sign out
   everywhere else", an account delete (cause "cred"), or "Sign out all
   vaults" on the account page (cause "list"; the site has no sign-out of
   one vault). A refresh that the plugin knows it did not send sets no
   unsettled mark (RefreshNotSent): navigator.onLine is false, or, while no
   mark is set, the account host did not answer the request with no token
   that the plugin sends just before a refresh. Every failure of a refresh
   that was sent sets it.
   The cloud, as @zotlit/cloud-contract and @zotlit/cloud-testing give it:
   - a refresh retires the refresh token that it used and issues a new one;
   - a resend of the retired token within REFRESH_REUSE_SECONDS (10 s) gets
     the same answer again;
   - a later resend is a reuse: it gets invalid_grant and ends each sign-in
     of the account (client, user), so of every vault;
   - the account read can answer 401, 426, 429, or 503 (ServiceUnavailable)
     with Retry-After.
   Leaves out: after a reuse the api also refuses the access tokens issued
   before it; here vault B keeps its access token until it expires and
   learns of the end at its next refresh. OtherVaultKept is checked when
   the sign-ins end, so this changes no verdict.                       *)
EXTENDS Integers, TLC

CONSTANTS
  Policy,         \* after a refresh with no answer:
                  \* "autoDrop": design (resend only within 5 s; then drop the
                  \*   tokens with "ZotLit lost the connection and could not keep you signed in.
                  \*   Sign in again." and never send the old token)
                  \* "nextRead": control (the rule of 2026-12-06: try again at the next read)
                  \* "auto": control (retry when the network is back, never drop)
  Window,         \* TRUE: REFRESH_REUSE_SECONDS 10 s | FALSE: 0 (negative control)
  WipeScope,      \* "pair": a reuse ends each sign-in of (client, user), as the cloud does
                  \* "family": an option: a reuse ends only the sign-in of the reused token's vault
  SlowNetwork,    \* a request sent inside the window can reach the server after it
  Single401Drops, \* TRUE: one 401 drops the session (negative control)
  AsIs401,        \* TRUE: a 401 only shows "could not load" (the old row, negative control)
  ShowRetryAt,    \* FALSE: warnings without "Try again at HH:MM" (negative control of WaitShown)
  ClientTimeout,  \* FALSE: no 15 s time-out (negative control of BusyEnds)
  LoadingButtons, \* FALSE: the loading row has no button (negative control of WayForward)
  EndedText,      \* "neutral": design "ZotLit signed you out of this vault. Sign in again."
                  \* "causes": control (the text names reset, change, delete)
  WithB,          \* TRUE: vault B reads and expires (FALSE only for the chart)
  WithCred,       \* TRUE: a reset, change or delete can end the vaults (FALSE only for the chart)
  FaultSet,       \* "all" | "answers" (429, 426, 503 only) | "network" (loss, hang, lost answers, a stray 401)
  Faults,         \* network loss, lost answers, 503, 429, 426, transient 401
  Unsent,         \* a refresh while the network is down (session.ts notSent):
                  \* "known": design (2026-12-07): when navigator.onLine is false or, with no
                  \*   mark, the account host does not answer the request with no token that goes first, the plugin
                  \*   sends nothing and sets no unsettled mark; the row keeps Signed in with
                  \*   "No connection." and the next request
                  \*   refreshes normally
                  \* "marks": control (the model before 2026-12-09): it sets the mark as a lost answer does
                  \* "anyFailure": control: every failed refresh counts as not sent and sets no mark
  DropEndsRow     \* TRUE: design | FALSE: control, the 5 s drop clears the tokens and the row stays Signed in

F(x) == Faults /\ (FaultSet = "all" \/ FaultSet = x)


VARIABLES
  net, apiUp, hang, t401, strayDone, cred, cause, wipeA, wipeB, why, \* environment and server facts; why: cause behind "ended"
                                                  \* net: "up" | "down" | "offline" (down, and navigator.onLine is false)
  famA, lag, phase, accA, preA,                   \* vault A on the cloud; phase: none|margin|late|closed
  row, notice, warning, waitOn, shownAt, pc, forced, unsettled, passed, fresh,  \* plugin A
  reached,                                         \* a refresh of these tokens may have reached the cloud, with no answer seen
  famB, accB, preB, rowB                           \* vault B

env  == <<net, apiUp, hang, t401, strayDone, cred, cause, wipeA, wipeB, why>>
srvA == <<famA, lag, phase, accA, preA>>
plA  == <<row, notice, warning, waitOn, shownAt, pc, forced, unsettled, passed, fresh, reached>>
vB   == <<famB, accB, preB, rowB>>
vars == <<env, srvA, plA, vB>>

SignedInRows == {"loading", "read", "warn"}
open == phase \in {"margin", "late"}

Init ==
  /\ net = "up" /\ apiUp = TRUE /\ hang = FALSE /\ t401 = FALSE /\ cred = FALSE /\ cause = "none"
  /\ wipeA = "none" /\ wipeB = "none" /\ why = "none" /\ strayDone = FALSE
  /\ famA = "live" /\ lag = 0 /\ phase = "none" /\ accA = "valid" /\ preA = FALSE
  /\ row = "read" /\ notice = "none" /\ warning = "none" /\ waitOn = FALSE /\ shownAt = FALSE
  /\ pc = "idle" /\ forced = FALSE /\ unsettled = FALSE /\ passed = FALSE /\ fresh = TRUE /\ reached = FALSE
  /\ famB = "live" /\ accB = "valid" /\ preB = FALSE /\ rowB = "read"

Warn(w, wait) ==
  /\ row' = "warn" /\ warning' = w /\ waitOn' = wait /\ shownAt' = (wait /\ ShowRetryAt)
  /\ pc' = "idle" /\ forced' = FALSE

DropA(n) ==
  /\ row' = "out" /\ notice' = n /\ warning' = "none" /\ waitOn' = FALSE /\ shownAt' = FALSE
  /\ pc' = "idle" /\ forced' = FALSE /\ unsettled' = FALSE /\ passed' = FALSE
  /\ accA' = "none" /\ reached' = reached

AccRefused == cred /\ preA

\* ---------- the person ----------
YouCheckAgain ==      \* opening the settings page or "Check again"
  /\ row \in {"read", "warn"} /\ pc = "idle" /\ ~waitOn /\ warning # "updateRequired"
  /\ ~(Policy = "autoDrop" /\ unsettled /\ phase # "margin")
  /\ row' = "loading"
  /\ pc' = IF accA = "expired" \/ unsettled THEN "refresh" ELSE "me"
  /\ UNCHANGED <<env, srvA, notice, warning, waitOn, shownAt, forced, unsettled, passed, fresh, reached, vB>>

YouSignInAgain ==     \* a browser or code sign-in succeeds
  /\ row = "out"
  /\ row' = "loading" /\ notice' = "none" /\ pc' = "me" /\ fresh' = FALSE
  /\ famA' = "live" /\ lag' = 0 /\ phase' = "none" /\ accA' = "valid" /\ preA' = FALSE
  /\ wipeA' = "none" /\ reached' = FALSE
  /\ UNCHANGED <<net, apiUp, hang, t401, strayDone, cred, cause, wipeB, why, warning, waitOn, shownAt, forced, unsettled, passed, vB>>

\* ---------- the account read (GET /v1/account) of the api ----------
MeAnswered(second) ==
  /\ pc = IF second THEN "me2" ELSE "me"
  /\ net = "up" /\ ~hang
  /\ \/ /\ ~apiUp /\ Warn("unavailable", TRUE)                 \* 503 + Retry-After 30
        /\ UNCHANGED <<t401, strayDone, srvA, unsettled, passed>>
     \/ /\ F("answers") /\ apiUp /\ Warn("tooMany", TRUE)            \* 429 + Retry-After
        /\ UNCHANGED <<t401, strayDone, srvA, unsettled, passed>>
     \/ /\ F("answers") /\ apiUp /\ Warn("updateRequired", FALSE)    \* 426
        /\ UNCHANGED <<t401, strayDone, srvA, unsettled, passed>>
     \/ /\ apiUp /\ (AccRefused \/ t401 \/ accA = "expired")    \* 401
        /\ t401' = FALSE /\ UNCHANGED strayDone
        /\ IF AsIs401 THEN Warn("other", FALSE) /\ UNCHANGED <<srvA, unsettled, passed>>
           ELSE IF second \/ Single401Drops
                THEN DropA("ended") /\ why' = (IF AccRefused THEN cause ELSE "stray") /\ UNCHANGED <<famA, lag, phase, preA>>
           ELSE /\ pc' = "refresh" /\ forced' = TRUE
                /\ UNCHANGED <<srvA, row, notice, warning, waitOn, shownAt, unsettled, passed>>
     \/ /\ apiUp /\ ~AccRefused /\ ~t401 /\ accA = "valid"      \* 200
        /\ row' = "read" /\ warning' = "none" /\ waitOn' = FALSE /\ shownAt' = FALSE
        /\ pc' = "idle" /\ forced' = FALSE
        /\ UNCHANGED <<t401, strayDone, srvA, unsettled, passed>>
  /\ fresh' = TRUE
  /\ IF row' = "out" THEN TRUE ELSE why' = why /\ notice' = notice
  /\ UNCHANGED <<net, apiUp, hang, cred, cause, wipeA, wipeB, reached, vB>>
FirstRead == MeAnswered(FALSE)
SecondRead == MeAnswered(TRUE)

\* no answer: the 15 s time-out ends the wait; the plugin cannot tell whether
\* a refresh reached the cloud, so it sets the unsettled mark
NoAnswer ==
  /\ pc \in {"me", "me2", "refresh"}
  /\ (net # "up" \/ (hang /\ ClientTimeout))
  /\ ~(pc = "refresh" /\ net = "offline" /\ Unsent # "marks")
  /\ Warn("connection", FALSE)
  /\ LET mark == pc = "refresh" /\ Unsent # "anyFailure"
     IN /\ unsettled' = (unsettled \/ mark)
        /\ phase' = IF mark /\ ~unsettled /\ lag = 0 THEN "margin" ELSE phase
  /\ reached' = (reached \/ (pc = "refresh" /\ net # "offline"))
  /\ UNCHANGED <<env, famA, lag, accA, preA, notice, passed, fresh, vB>>

\* the network is down at the send: navigator.onLine is false, or the account host
\* does not answer the request with no token that goes first, so no refresh leaves
\* the plugin and no mark is set (session.ts notSent, the log "An account refresh
\* was not sent"). With the unsettled mark the plugin asks the host nothing: the
\* token may have reached the cloud, so the resend goes out (NoAnswer).
RefreshNotSent ==
  /\ pc = "refresh" /\ Unsent # "marks"
  /\ (net = "offline" \/ (net = "down" /\ ~unsettled))
  /\ Warn("connection", FALSE)
  /\ UNCHANGED <<env, srvA, notice, unsettled, passed, fresh, reached, vB>>

\* ---------- refresh at /oauth2/token ----------
TokenAnswered ==
  /\ pc = "refresh" /\ net = "up" /\ ~hang
  /\ \/ /\ famA = "wiped"                                       \* invalid_grant
        /\ DropA("ended") /\ why' = wipeA /\ UNCHANGED <<famA, lag, phase, preA, famB, wipeA, wipeB>>
     \/ /\ famA = "live" /\ lag = 1 /\ ~open                    \* reuse after the window
        /\ famA' = "wiped"
        /\ famB' = IF WipeScope = "pair" THEN "wiped" ELSE famB
        /\ wipeA' = "reuse" /\ why' = "reuse"
        /\ wipeB' = IF WipeScope = "pair" /\ famB = "live" THEN "reuse" ELSE wipeB
        /\ DropA(IF WipeScope = "family" THEN "connLost" ELSE "ended") /\ UNCHANGED <<lag, phase, preA>>
     \/ /\ famA = "live" /\ (lag = 0 \/ open)                   \* rotation or replay: success
        /\ lag' = 0
        /\ phase' = IF lag = 1 THEN phase ELSE IF Window THEN "margin" ELSE "closed"
        /\ accA' = "valid" /\ preA' = (lag = 1 /\ preA)          \* a replay gives the same token
        /\ pc' = (IF forced THEN "me2" ELSE "me") /\ unsettled' = FALSE /\ passed' = FALSE /\ reached' = FALSE
        /\ UNCHANGED <<famA, famB, wipeA, wipeB, why, row, notice, warning, waitOn, shownAt, forced>>
  /\ fresh' = TRUE
  /\ UNCHANGED <<net, apiUp, hang, t401, strayDone, cred, cause, accB, preB, rowB>>

\* the cloud rotated, the answer is lost (the plugin keeps the old token)
TokenAnswerLost ==
  /\ F("network") /\ pc = "refresh" /\ net = "up" /\ ~hang /\ famA = "live" /\ (lag = 0 \/ open)
  /\ lag' = 1
  /\ phase' = IF lag = 1 THEN phase ELSE IF Window THEN "margin" ELSE "closed"
  /\ Warn("connection", FALSE) /\ unsettled' = (unsettled \/ Unsent # "anyFailure") /\ passed' = FALSE
  /\ reached' = TRUE
  /\ UNCHANGED <<env, famA, accA, preA, notice, fresh, vB>>

\* time after the rotation (or after the lost request): 5 s, then 10 s
TimerDrop ==
  IF DropEndsRow THEN DropA("connLost")
  ELSE /\ accA' = "none" /\ unsettled' = FALSE /\ passed' = FALSE
       /\ UNCHANGED <<row, notice, warning, waitOn, shownAt, pc, forced, reached>>
HalfWindowPasses ==
  /\ phase = "margin" /\ phase' = "late"
  /\ IF Policy = "autoDrop" /\ unsettled /\ pc = "idle"
       THEN TimerDrop /\ UNCHANGED fresh
       ELSE /\ passed' = unsettled
            /\ UNCHANGED <<row, notice, warning, waitOn, shownAt, pc, forced, unsettled, accA, fresh, reached>>
  /\ UNCHANGED <<env, famA, lag, preA, vB>>
WindowEnds ==
  /\ phase = "late" /\ phase' = "closed"
  /\ (pc # "refresh" \/ SlowNetwork)        \* a request sent in time reaches the server in time
  /\ IF Policy = "autoDrop" /\ unsettled /\ pc = "idle"
       THEN TimerDrop /\ UNCHANGED fresh
       ELSE /\ passed' = unsettled
            /\ UNCHANGED <<row, notice, warning, waitOn, shownAt, pc, forced, unsettled, accA, fresh, reached>>
  /\ UNCHANGED <<env, famA, lag, preA, vB>>

\* ---------- environment ----------
NetworkFails == F("network") /\ net = "up" /\ net' \in {"down", "offline"}
  /\ UNCHANGED <<apiUp, hang, t401, strayDone, cred, cause, wipeA, wipeB, why, srvA, plA, vB>>
NetworkIsBack ==
  /\ net # "up" /\ net' = "up"
  /\ IF Policy = "auto" /\ unsettled /\ phase = "margin" /\ pc = "idle" /\ row = "warn"
       THEN pc' = "refresh" /\ row' = "loading"                \* control "auto": retry at once
       ELSE UNCHANGED <<pc, row>>
  /\ UNCHANGED <<apiUp, hang, t401, strayDone, cred, cause, wipeA, wipeB, why, srvA, notice, warning, waitOn, shownAt, forced, unsettled, passed, fresh, reached, vB>>
ServerHangs == F("network") /\ ~hang /\ hang' = TRUE
  /\ UNCHANGED <<net, apiUp, t401, strayDone, cred, cause, wipeA, wipeB, why, srvA, plA, vB>>
ServerAnswersAgain == hang /\ hang' = FALSE
  /\ UNCHANGED <<net, apiUp, t401, strayDone, cred, cause, wipeA, wipeB, why, srvA, plA, vB>>
\* the api answers 503 (ServiceUnavailable) until it is available again
ApiUnavailable == F("answers") /\ apiUp /\ apiUp' = FALSE
  /\ UNCHANGED <<net, hang, t401, strayDone, cred, cause, wipeA, wipeB, why, srvA, plA, vB>>
ApiAvailableAgain == ~apiUp /\ apiUp' = TRUE
  /\ UNCHANGED <<net, hang, t401, strayDone, cred, cause, wipeA, wipeB, why, srvA, plA, vB>>
\* a one-off 401 that is not a credential change (a sign-in in the same second, a key roll-over)
OneStray401 == F("network") /\ ~t401 /\ ~cred /\ ~strayDone /\ t401' = TRUE /\ strayDone' = TRUE
  /\ UNCHANGED <<net, apiUp, hang, cred, cause, wipeA, wipeB, why, srvA, plA, vB>>
RetryTimePasses == waitOn /\ waitOn' = FALSE
  /\ UNCHANGED <<env, srvA, row, notice, warning, shownAt, pc, forced, unsettled, passed, fresh, reached, vB>>
AccessTokenAExpires == accA = "valid" /\ pc = "idle" /\ accA' = "expired"   \* 1 hour: never inside one read
  /\ UNCHANGED <<env, famA, lag, phase, preA, plA, vB>>
AccessTokenBExpires == WithB /\ accB = "valid" /\ accB' = "expired"
  /\ UNCHANGED <<env, srvA, plA, famB, preB, rowB>>

\* a password reset or change with "Sign out everywhere else", or an account delete, on the site
CredentialsChangeElsewhere ==
  /\ WithCred /\ ~cred /\ cred' = TRUE /\ cause' = "cred"
  /\ famA' = "wiped" /\ famB' = "wiped"
  /\ wipeA' = (IF famA = "live" THEN "cred" ELSE wipeA) /\ wipeB' = (IF famB = "live" THEN "cred" ELSE wipeB)
  /\ UNCHANGED why
  /\ preA' = (accA # "none") /\ preB' = TRUE
  /\ fresh' = FALSE
  /\ UNCHANGED <<net, apiUp, hang, t401, strayDone, lag, phase, accA, row, notice, warning, waitOn, shownAt, pc, forced, unsettled, passed, reached, accB, rowB>>

\* "Sign out all vaults" on the account page: every vault
SignOutAllVaults ==
  /\ ~cred /\ cred' = TRUE /\ cause' = "list"
  /\ famA' = "wiped" /\ wipeA' = (IF famA = "live" THEN "list" ELSE wipeA) /\ preA' = (accA # "none")
  /\ IF WithB
       THEN famB' = "wiped" /\ wipeB' = (IF famB = "live" THEN "list" ELSE wipeB) /\ preB' = TRUE
       ELSE UNCHANGED <<famB, wipeB, preB>>                             \* vault B left out (chart)
  /\ UNCHANGED why
  /\ fresh' = FALSE
  /\ UNCHANGED <<net, apiUp, hang, t401, strayDone, lag, phase, accA, row, notice, warning, waitOn, shownAt, pc, forced, unsettled, passed, reached, accB, rowB>>

\* vault B reads its account (its own refresh is plain: no faults)
BReads == WithB /\
  /\ rowB = "read"
  /\ IF accB = "valid" /\ ~(cred /\ preB) THEN UNCHANGED <<famB, accB, preB, rowB>>
     ELSE IF famB = "live" THEN accB' = "valid" /\ preB' = FALSE /\ UNCHANGED <<famB, rowB>>
     ELSE rowB' = "ended" /\ UNCHANGED <<famB, accB, preB>>
  /\ UNCHANGED <<env, srvA, plA>>

YouSignOut ==         \* the revocation and the sign-out page are left out
  /\ row \in SignedInRows
  /\ DropA("none") /\ UNCHANGED <<env, famA, lag, phase, preA, fresh, vB>>

Next ==
  \/ YouCheckAgain \/ YouSignInAgain \/ FirstRead \/ SecondRead \/ NoAnswer \/ RefreshNotSent
  \/ TokenAnswered \/ TokenAnswerLost \/ HalfWindowPasses \/ WindowEnds
  \/ NetworkFails \/ NetworkIsBack \/ ServerHangs \/ ServerAnswersAgain
  \/ ApiUnavailable \/ ApiAvailableAgain \/ OneStray401 \/ RetryTimePasses
  \/ AccessTokenAExpires \/ AccessTokenBExpires \/ CredentialsChangeElsewhere \/ SignOutAllVaults
  \/ BReads \/ YouSignOut

Spec == Init /\ [][Next]_vars
          /\ WF_vars(FirstRead \/ SecondRead \/ TokenAnswered \/ NoAnswer \/ RefreshNotSent)
          /\ WF_vars(NetworkIsBack)

\* ---------- rules ----------
HoldsTokens == accA # "none"
\* the row says "signed in" only while the vault holds tokens
SignedInWithTokens == (row \in SignedInRows) = HoldsTokens
\* "ZotLit signed you out of this vault." shows only when the cloud ended
\* this vault; the "causes" text also needs a reset, change or delete
EndedTextTrue == notice = "ended" => why \in (IF EndedText = "causes" THEN {"cred"} ELSE {"cred", "list", "reuse"})
\* what happens in vault A never ends vault B
OtherVaultKept == wipeB # "reuse"
\* after its own answer, vault A shows "signed in" only when the cloud lets it in
AUsable == (accA = "valid" /\ ~AccRefused) \/ famA = "live"
SignedInAfterOwnAnswer == (fresh /\ pc = "idle" /\ (row = "read" \/ warning = "other")) => AUsable
\* a way forward in every row state
Buttons == CASE row = "out" -> {"signIn", "useCode"}
             [] row = "loading" -> IF LoadingButtons THEN {"signOut"} ELSE {}
             [] row = "read" -> {"checkAgain", "manage", "signOut"}
             [] OTHER -> {"manage", "signOut"} \cup (IF waitOn \/ warning = "updateRequired" THEN {} ELSE {"checkAgain"})
WayForward == Buttons # {}
\* a wait shows its time, and Check again is off until then
WaitShown == warning \in {"unavailable", "tooMany"} /\ waitOn => shownAt
\* "ZotLit lost the connection" shows only after a refresh that may have reached the cloud
ConnLostTextTrue == notice = "connLost" => reached
\* the unsettled mark: tokens that a refresh may have used stay marked until an answer settles them
MaybeUsedMarked == (reached /\ HoldsTokens) => unsettled
\* a loading row always ends
BusyEnds == [](row = "loading" => <>(row # "loading"))
=============================================================================
