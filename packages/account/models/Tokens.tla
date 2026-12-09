---------------------------- MODULE Tokens ----------------------------
(* To-be F23/F25 (design 2026-12-07): the plugin account row of vault A
   (desktop or Mobile: the row is the same), its access token, refresh with
   rotation and the 10 s reuse window, the /me read through apps/api with the
   Redis check, and a second vault B of the same account (C8). A vault ends
   on the server by a reset or change with "Sign out everywhere else", a
   delete (cause "cred"), or "Sign out all vaults" on the account page (cause
   "list", F27; the site has no per-vault sign-out, X21). A refresh that the
   plugin knows it did not send (navigator.onLine is false) sets no unsettled
   mark (RefreshNotSent, 2026-12-07); every other failure sets it.
   Better Auth facts used:
   - a refresh rotates the row (OPA:1872-1900) and keeps the answer for the
     reuse window (OPA:1877-1878, 2061-2074);
   - inside the window the same answer is replayed (OPA:2524-2532);
   - after the window a reused token tears down the refresh rows of the
     (client, user) pair, so of every vault (OPA:1795-1826, 2538);
   - a JWT access token is not revoked by that tear-down (3.6b).        *)
EXTENDS Integers, TLC

CONSTANTS
  Policy,         \* after a refresh with no answer:
                  \* "autoDrop": design (F23, D4 option 1: resend only within 5 s; then drop the
                  \*   tokens with "ZotLit lost the connection and could not keep you signed in.
                  \*   Sign in again." and never send the old token)
                  \* "nextRead": control (the 2026-12-06 rule: try again at the next read)
                  \* "auto": control (retry when the network is back, never drop)
  Window,         \* TRUE: refreshTokenReuseInterval 10 s | FALSE: 0 (negative control)
  WipeScope,      \* "pair": Better Auth tears down every refresh row of (client, user) (OPA:1795-1826)
                  \* "family": own before-hook ends only the rows of the reused token's vault
  SlowNetwork,    \* a request sent inside the window can reach the server after it
  Single401Drops, \* TRUE: one 401 drops the session (negative control of F23)
  AsIs401,        \* TRUE: a 401 only shows "could not load" (as-is B9, negative control)
  ShowRetryAt,    \* FALSE: warnings without "Try again at HH:MM" (negative control U4)
  ClientTimeout,  \* FALSE: no 15 s time-out (negative control U5)
  LoadingButtons, \* FALSE: the loading row has no button (negative control U1)
  EndedText,      \* "neutral": design "ZotLit signed you out of this vault. Sign in again."
                  \* "causes": control (the text names reset, change, delete)
  WithB,          \* TRUE: vault B reads and expires (FALSE only for the chart)
  WithCred,       \* TRUE: a reset, change or delete can end the vaults (FALSE only for the chart)
  FaultSet,       \* "all" | "answers" (429, 426, 503 only) | "network" (loss, hang, lost answers, a stray 401)
  Faults,         \* network loss, lost answers, Redis down, 429, 426, transient 401
  Unsent,         \* a refresh while navigator.onLine is false (session.ts notSent):
                  \* "known": design (2026-12-07): the plugin sends nothing and sets no unsettled
                  \*   mark; the row keeps Signed in with "No connection." and the next request
                  \*   refreshes normally
                  \* "marks": control (the model before 2026-12-09): it sets the mark as a lost answer does
                  \* "anyFailure": control: every failed refresh counts as not sent and sets no mark
  DropEndsRow     \* TRUE: design | FALSE: control, the 5 s drop clears the tokens and the row stays Signed in

F(x) == Faults /\ (FaultSet = "all" \/ FaultSet = x)


VARIABLES
  net, redisUp, hang, t401, strayDone, cred, cause, wipeA, wipeB, why, \* environment and server facts; why: cause behind "ended"
                                                  \* net: "up" | "down" | "offline" (down, and navigator.onLine is false)
  famA, lag, phase, accA, preA,                   \* vault A on the server; phase: none|margin|late|closed
  row, notice, warning, waitOn, shownAt, pc, forced, unsettled, passed, fresh,  \* plugin A
  reached,                                         \* a refresh of these tokens may have reached the cloud, with no answer seen
  famB, accB, preB, rowB                           \* vault B

env  == <<net, redisUp, hang, t401, strayDone, cred, cause, wipeA, wipeB, why>>
srvA == <<famA, lag, phase, accA, preA>>
plA  == <<row, notice, warning, waitOn, shownAt, pc, forced, unsettled, passed, fresh, reached>>
vB   == <<famB, accB, preB, rowB>>
vars == <<env, srvA, plA, vB>>

SignedInRows == {"loading", "read", "warn"}
open == phase \in {"margin", "late"}

Init ==
  /\ net = "up" /\ redisUp = TRUE /\ hang = FALSE /\ t401 = FALSE /\ cred = FALSE /\ cause = "none"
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
YouCheckAgain ==      \* opening the settings page or "Check again" (P4)
  /\ row \in {"read", "warn"} /\ pc = "idle" /\ ~waitOn /\ warning # "updateRequired"
  /\ ~(Policy = "autoDrop" /\ unsettled /\ phase # "margin")
  /\ row' = "loading"
  /\ pc' = IF accA = "expired" \/ unsettled THEN "refresh" ELSE "me"
  /\ UNCHANGED <<env, srvA, notice, warning, waitOn, shownAt, forced, unsettled, passed, fresh, reached, vB>>

YouSignInAgain ==     \* the Authorize or DeviceCode model ends in AttemptSucceeded
  /\ row = "out"
  /\ row' = "loading" /\ notice' = "none" /\ pc' = "me" /\ fresh' = FALSE
  /\ famA' = "live" /\ lag' = 0 /\ phase' = "none" /\ accA' = "valid" /\ preA' = FALSE
  /\ wipeA' = "none" /\ reached' = FALSE
  /\ UNCHANGED <<net, redisUp, hang, t401, strayDone, cred, cause, wipeB, why, warning, waitOn, shownAt, forced, unsettled, passed, vB>>

\* ---------- /me through apps/api (3.6b) ----------
MeAnswered(second) ==
  /\ pc = IF second THEN "me2" ELSE "me"
  /\ net = "up" /\ ~hang
  /\ \/ /\ ~redisUp /\ Warn("unavailable", TRUE)               \* 503 + Retry-After 30
        /\ UNCHANGED <<t401, strayDone, srvA, unsettled, passed>>
     \/ /\ F("answers") /\ redisUp /\ Warn("tooMany", TRUE)          \* 429 + Retry-After
        /\ UNCHANGED <<t401, strayDone, srvA, unsettled, passed>>
     \/ /\ F("answers") /\ redisUp /\ Warn("updateRequired", FALSE)  \* 426
        /\ UNCHANGED <<t401, strayDone, srvA, unsettled, passed>>
     \/ /\ redisUp /\ (AccRefused \/ t401 \/ accA = "expired")  \* 401
        /\ t401' = FALSE /\ UNCHANGED strayDone
        /\ IF AsIs401 THEN Warn("other", FALSE) /\ UNCHANGED <<srvA, unsettled, passed>>
           ELSE IF second \/ Single401Drops
                THEN DropA("ended") /\ why' = (IF AccRefused THEN cause ELSE "stray") /\ UNCHANGED <<famA, lag, phase, preA>>
           ELSE /\ pc' = "refresh" /\ forced' = TRUE
                /\ UNCHANGED <<srvA, row, notice, warning, waitOn, shownAt, unsettled, passed>>
     \/ /\ redisUp /\ ~AccRefused /\ ~t401 /\ accA = "valid"    \* 200
        /\ row' = "read" /\ warning' = "none" /\ waitOn' = FALSE /\ shownAt' = FALSE
        /\ pc' = "idle" /\ forced' = FALSE
        /\ UNCHANGED <<t401, strayDone, srvA, unsettled, passed>>
  /\ fresh' = TRUE
  /\ IF row' = "out" THEN TRUE ELSE why' = why /\ notice' = notice
  /\ UNCHANGED <<net, redisUp, hang, cred, cause, wipeA, wipeB, reached, vB>>
FirstRead == MeAnswered(FALSE)
SecondRead == MeAnswered(TRUE)

\* no answer: the 15 s time-out ends the wait (U5); the plugin cannot tell whether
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

\* navigator.onLine is false at the send: no refresh leaves the plugin, so no mark
\* (session.ts notSent, the log "An account refresh was not sent")
RefreshNotSent ==
  /\ pc = "refresh" /\ net = "offline" /\ Unsent # "marks"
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
  /\ UNCHANGED <<net, redisUp, hang, t401, strayDone, cred, cause, accB, preB, rowB>>

\* the server rotated, the answer is lost (the plugin keeps the old token)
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
  /\ UNCHANGED <<redisUp, hang, t401, strayDone, cred, cause, wipeA, wipeB, why, srvA, plA, vB>>
NetworkIsBack ==
  /\ net # "up" /\ net' = "up"
  /\ IF Policy \in {"auto", "autoDrop"} /\ unsettled /\ phase = "margin" /\ pc = "idle" /\ row = "warn"
       THEN pc' = "refresh" /\ row' = "loading"                \* retry at once, inside the window
       ELSE UNCHANGED <<pc, row>>
  /\ UNCHANGED <<redisUp, hang, t401, strayDone, cred, cause, wipeA, wipeB, why, srvA, notice, warning, waitOn, shownAt, forced, unsettled, passed, fresh, reached, vB>>
ServerHangs == F("network") /\ ~hang /\ hang' = TRUE
  /\ UNCHANGED <<net, redisUp, t401, strayDone, cred, cause, wipeA, wipeB, why, srvA, plA, vB>>
ServerAnswersAgain == hang /\ hang' = FALSE
  /\ UNCHANGED <<net, redisUp, t401, strayDone, cred, cause, wipeA, wipeB, why, srvA, plA, vB>>
RedisFails == F("answers") /\ redisUp /\ redisUp' = FALSE
  /\ UNCHANGED <<net, hang, t401, strayDone, cred, cause, wipeA, wipeB, why, srvA, plA, vB>>
RedisIsBack == ~redisUp /\ redisUp' = TRUE
  /\ UNCHANGED <<net, hang, t401, strayDone, cred, cause, wipeA, wipeB, why, srvA, plA, vB>>
\* a one-off 401 that is not a credential change (O7 same-second edge, key roll-over)
OneStray401 == F("network") /\ ~t401 /\ ~cred /\ ~strayDone /\ t401' = TRUE /\ strayDone' = TRUE
  /\ UNCHANGED <<net, redisUp, hang, cred, cause, wipeA, wipeB, why, srvA, plA, vB>>
RetryTimePasses == waitOn /\ waitOn' = FALSE
  /\ UNCHANGED <<env, srvA, row, notice, warning, shownAt, pc, forced, unsettled, passed, fresh, reached, vB>>
AccessTokenAExpires == accA = "valid" /\ pc = "idle" /\ accA' = "expired"   \* 1 hour: never inside one read
  /\ UNCHANGED <<env, famA, lag, phase, preA, plA, vB>>
AccessTokenBExpires == WithB /\ accB = "valid" /\ accB' = "expired"
  /\ UNCHANGED <<env, srvA, plA, famB, preB, rowB>>

\* reset or change with the box on, or delete, on the site (CrossClient model)
CredentialsChangeElsewhere ==
  /\ WithCred /\ ~cred /\ cred' = TRUE /\ cause' = "cred"
  /\ famA' = "wiped" /\ famB' = "wiped"
  /\ wipeA' = (IF famA = "live" THEN "cred" ELSE wipeA) /\ wipeB' = (IF famB = "live" THEN "cred" ELSE wipeB)
  /\ UNCHANGED why
  /\ preA' = (accA # "none") /\ preB' = TRUE
  /\ fresh' = FALSE
  /\ UNCHANGED <<net, redisUp, hang, t401, strayDone, lag, phase, accA, row, notice, warning, waitOn, shownAt, pc, forced, unsettled, passed, reached, accB, rowB>>

\* "Sign out all vaults" on the account page (F27, VaultList model): every vault
SignOutAllVaults ==
  /\ ~cred /\ cred' = TRUE /\ cause' = "list"
  /\ famA' = "wiped" /\ wipeA' = (IF famA = "live" THEN "list" ELSE wipeA) /\ preA' = (accA # "none")
  /\ IF WithB
       THEN famB' = "wiped" /\ wipeB' = (IF famB = "live" THEN "list" ELSE wipeB) /\ preB' = TRUE
       ELSE UNCHANGED <<famB, wipeB, preB>>                             \* vault B left out (chart)
  /\ UNCHANGED why
  /\ fresh' = FALSE
  /\ UNCHANGED <<net, redisUp, hang, t401, strayDone, lag, phase, accA, row, notice, warning, waitOn, shownAt, pc, forced, unsettled, passed, reached, accB, rowB>>

\* vault B reads its account (its own refresh is plain: no faults)
BReads == WithB /\
  /\ rowB = "read"
  /\ IF accB = "valid" /\ ~(cred /\ preB) THEN UNCHANGED <<famB, accB, preB, rowB>>
     ELSE IF famB = "live" THEN accB' = "valid" /\ preB' = FALSE /\ UNCHANGED <<famB, rowB>>
     ELSE rowB' = "ended" /\ UNCHANGED <<famB, accB, preB>>
  /\ UNCHANGED <<env, srvA, plA>>

YouSignOut ==         \* details in the SignOut model
  /\ row \in SignedInRows
  /\ DropA("none") /\ UNCHANGED <<env, famA, lag, phase, preA, fresh, vB>>

Next ==
  \/ YouCheckAgain \/ YouSignInAgain \/ FirstRead \/ SecondRead \/ NoAnswer \/ RefreshNotSent
  \/ TokenAnswered \/ TokenAnswerLost \/ HalfWindowPasses \/ WindowEnds
  \/ NetworkFails \/ NetworkIsBack \/ ServerHangs \/ ServerAnswersAgain
  \/ RedisFails \/ RedisIsBack \/ OneStray401 \/ RetryTimePasses
  \/ AccessTokenAExpires \/ AccessTokenBExpires \/ CredentialsChangeElsewhere \/ SignOutAllVaults
  \/ BReads \/ YouSignOut

Spec == Init /\ [][Next]_vars
          /\ WF_vars(FirstRead \/ SecondRead \/ TokenAnswered \/ NoAnswer \/ RefreshNotSent)
          /\ WF_vars(NetworkIsBack)

\* ---------- rules ----------
HoldsTokens == accA # "none"
\* U2: one UI state per server state: the row says "signed in" only while the vault holds tokens
U2_OneUiState == (row \in SignedInRows) = HoldsTokens
\* U2 / F23 text: "ZotLit signed you out of this vault." shows only when the
\* server ended this vault; the "causes" text also needs a reset, change or delete
U2_EndedTextTrue == notice = "ended" => why \in (IF EndedText = "causes" THEN {"cred"} ELSE {"cred", "list", "reuse"})
\* C8 / F18 step 4: what happens in vault A never ends vault B
C8_OtherVaultKept == wipeB # "reuse"
\* R9: after its own answer, vault A shows "signed in" only when the server lets it in
AUsable == (accA = "valid" /\ ~AccRefused) \/ famA = "live"
R9_AfterOwnRequest == (fresh /\ pc = "idle" /\ (row = "read" \/ warning = "other")) => AUsable
\* U1: a way forward in every row state
Buttons == CASE row = "out" -> {"signIn", "useCode"}
             [] row = "loading" -> IF LoadingButtons THEN {"signOut"} ELSE {}
             [] row = "read" -> {"checkAgain", "manage", "signOut"}
             [] OTHER -> {"manage", "signOut"} \cup (IF waitOn \/ warning = "updateRequired" THEN {} ELSE {"checkAgain"})
U1_WayForward == Buttons # {}
\* U4: a wait shows its time, and Check again is off until then
U4_WaitShown == warning \in {"unavailable", "tooMany"} /\ waitOn => shownAt
\* F23 (2026-12-07): "ZotLit lost the connection" shows only after a refresh that may have reached the cloud
U2_ConnLostTextTrue == notice = "connLost" => reached
\* the unsettled mark: tokens that a refresh may have used stay marked until an answer settles them
C8_MaybeUsedMarked == (reached /\ HoldsTokens) => unsettled
\* U5: busy always ends
U5_BusyEnds == [](row = "loading" => <>(row # "loading"))
=============================================================================
