---------------------------- MODULE Tokens ----------------------------
(* The account row of vault A in the plugin (desktop or mobile: the row is
   the same), its access token, the refresh with rotation and the reuse
   window of the cloud, the account read (GET /v1/account) of the api, a
   restart of Obsidian, and a second vault B of the same account. The skill
   verify-account-models names the code that each part describes.
   A vault ends on the cloud by a password reset or change with "Sign out
   everywhere else", an account delete (cause "cred"), or "Sign out all
   vaults" on the account page (cause "list"; the site has no sign-out of
   one vault).
   The cloud, as @zotlit/cloud-contract and @zotlit/cloud-testing give it:
   - a refresh retires the refresh token that it used and issues a new one
     of the same family: the sign-in of one vault;
   - a resend of the retired token gets the same new refresh token again
     while nobody used that new token, however long the gap is
     (zotlit-cloud#345), and within REFRESH_REUSE_SECONDS (10 s) in any case;
   - any other resend is a reuse: it gets invalid_grant and ends the family
     of that token, so only the sign-in of that vault (zotlit-cloud#134).
     Only this vault holds its tokens here, so the new token of a lost
     answer is always unused;
   - the account read can answer 401, 426, 429, or 503 (ServiceUnavailable)
     with Retry-After.
   When a refresh gets no answer, the plugin keeps its tokens and the
   unsettled mark, and sends the same refresh token again at the next read
   that the account host answers; the answer of the cloud settles it.
   Obsidian can also end while a refresh is in flight: no code runs, so the
   vault keeps the old token with no mark, and the next start sends it.
   The refusal of the token of an ended sign-in names the cause (sign_in_end):
   "reuse", "signed-out" or "password". An account delete leaves no reason,
   so the refusal names none. The plugin keeps the end that it learned in the
   place of the tokens, and a signed-out row shows it until a sign-in succeeds.
   Leaves out: under WipeScope "pair" the api also refuses the access tokens
   that vault B had; here vault B keeps its access token until it expires
   and learns of the end at its next refresh. OtherVaultKept is checked when
   the sign-ins end, so this changes no verdict.                       *)
EXTENDS Integers, TLC

CONSTANTS
  Resend,         \* "unused": design: a resend gets the answer again while the new token was never used
                  \* "window": control, the cloud before zotlit-cloud#345: only within 10 s of the rotation
                  \* "never": control: no resend gets the answer again
  WipeScope,      \* "family": a reuse ends only the sign-in of the reused token's vault (zotlit-cloud#134)
                  \* "pair": history, the cloud before zotlit-cloud#134: a reuse ends each sign-in of (client, user)
  Single401Drops, \* TRUE: one 401 drops the session (negative control)
  AsIs401,        \* TRUE: a 401 only shows "could not load" (the old row, negative control)
  ShowRetryAt,    \* FALSE: warnings without "Try again at HH:MM" (negative control of WaitShown)
  ClientTimeout,  \* FALSE: no 15 s time-out (negative control of BusyEnds)
  LoadingButtons, \* FALSE: the loading row has no button (negative control of WayForward)
  EndedText,      \* "told": design: the text names the cause that the refusal gives, and no cause when it gives none
                  \* "causes": control (the text names a new password after each end)
  EndKept,        \* "untilSignIn": design: the end is in the session record, and the row keeps it through a sign-in
                  \* "untilRestart": control: a restart forgets it
                  \* "untilAttempt": control: a sign-in that you cancel, or that fails, takes its place
  WithB,          \* TRUE: vault B reads and expires (FALSE only for the chart)
  WithCred,       \* TRUE: a reset, change or delete can end the vaults (FALSE only for the chart)
  WithRestart,    \* TRUE: Obsidian can end, also during a refresh, and start again (FALSE only for the chart)
  FaultSet,       \* "all" | "answers" (429, 426, 503 only) | "network" (loss, hang, lost answers, a stray 401)
  Faults,         \* network loss, lost answers, 503, 429, 426, transient 401
  Unsent,         \* "known": design: a refresh that never left sets no mark
                  \* "marks": control: it sets the mark as a lost answer does
                  \* "anyFailure": control: every failed refresh counts as not sent and sets no mark
  DropEndsRow,    \* TRUE: design | FALSE: control, the end at invalid_grant clears the tokens and the row stays Signed in
  ResendRefusal,  \* "ends": design: invalid_grant ends the session, also for a resend with the mark
                  \* "keeps": control: invalid_grant to a resend with the mark counts as a lost answer
  MarkStored      \* TRUE: design: the mark is in the session record | FALSE: control, a restart forgets it

F(x) == Faults /\ (FaultSet = "all" \/ FaultSet = x)


VARIABLES
  net, apiUp, hang, t401, strayDone, cred, cause, wipeA, wipeB, why, \* environment and server facts; why: cause behind "ended"
                                                  \* net: "up" | "down" | "offline" (down, and navigator.onLine is false)
  famA, lag, phase, accA, preA,                   \* vault A on the cloud; phase: "open" in the 10 s after a rotation, else "closed"
  row, notice, warning, waitOn, shownAt, pc, forced, unsettled, fresh,  \* plugin A
  told,                                            \* the cause that the ended text names; "unknown": it names none
  reached,                                         \* the plugin saw a refresh of these tokens end with no answer, and it may have reached the cloud
  refused,                                         \* the cloud answered invalid_grant to these tokens
  restarted,                                       \* Obsidian started again (one time)
  famB, accB, preB, rowB                           \* vault B

env  == <<net, apiUp, hang, t401, strayDone, cred, cause, wipeA, wipeB, why>>
srvA == <<famA, lag, phase, accA, preA>>
plA  == <<row, notice, warning, waitOn, shownAt, pc, forced, unsettled, fresh, told, reached, refused, restarted>>
vB   == <<famB, accB, preB, rowB>>
vars == <<env, srvA, plA, vB>>

SignedInRows == {"loading", "read", "warn"}
replay == Resend = "unused" \/ (Resend = "window" /\ phase = "open")
reuse == famA = "live" /\ lag = 1 /\ ~replay
late == IF phase = "open" THEN "early" ELSE "reuse"

Init ==
  /\ net = "up" /\ apiUp = TRUE /\ hang = FALSE /\ t401 = FALSE /\ cred = FALSE /\ cause = "none"
  /\ wipeA = "none" /\ wipeB = "none" /\ why = "none" /\ strayDone = FALSE
  /\ famA = "live" /\ lag = 0 /\ phase = "closed" /\ accA = "valid" /\ preA = FALSE
  /\ row = "read" /\ notice = "none" /\ warning = "none" /\ waitOn = FALSE /\ shownAt = FALSE
  /\ pc = "idle" /\ forced = FALSE /\ unsettled = FALSE /\ fresh = TRUE /\ reached = FALSE
  /\ refused = FALSE /\ restarted = FALSE /\ told = "none"
  /\ famB = "live" /\ accB = "valid" /\ preB = FALSE /\ rowB = "read"

Warn(w, wait) ==
  /\ row' = "warn" /\ warning' = w /\ waitOn' = wait /\ shownAt' = (wait /\ ShowRetryAt)
  /\ pc' = "idle" /\ forced' = FALSE

DropA(n) ==
  /\ row' = "out" /\ notice' = n /\ warning' = "none" /\ waitOn' = FALSE /\ shownAt' = FALSE
  /\ pc' = "idle" /\ forced' = FALSE /\ unsettled' = FALSE
  /\ accA' = "none" /\ reached' = reached

AccRefused == cred /\ preA

\* the cause that the refusal of a token names, by the cause of its end;
\* "cred" is a new password or an account delete, and the delete names none
Named(w) == IF EndedText = "causes" THEN {"cred"}
            ELSE CASE w \in {"reuse", "early"} -> {"reuse"}
                   [] w = "cred" -> {"cred", "unknown"}
                   [] OTHER -> {w}

ReuseEnds(w) ==
  /\ famA' = "wiped" /\ wipeA' = w
  /\ famB' = IF WipeScope = "pair" THEN "wiped" ELSE famB
  /\ wipeB' = IF WipeScope = "pair" /\ famB = "live" THEN "reuse" ELSE wipeB

GrantRefused(w) ==
  /\ refused' = TRUE
  /\ IF ResendRefusal = "keeps" /\ unsettled
       THEN Warn("connection", FALSE) /\ UNCHANGED <<accA, notice, unsettled, why, told>>
     ELSE IF DropEndsRow
       THEN DropA("ended") /\ why' = w /\ told' \in Named(w)
     ELSE /\ Warn("other", FALSE) /\ accA' = "none" /\ unsettled' = FALSE /\ why' = w
          /\ UNCHANGED <<notice, told>>

\* ---------- the person ----------
YouCheckAgain ==      \* opening the settings page or "Check again"
  /\ row \in {"read", "warn"} /\ pc = "idle" /\ ~waitOn /\ warning # "updateRequired"
  /\ row' = "loading"
  /\ pc' = IF accA = "expired" \/ unsettled THEN "refresh" ELSE "me"
  /\ UNCHANGED <<env, srvA, notice, warning, waitOn, shownAt, forced, unsettled, fresh, told, reached, refused, restarted, vB>>

YouSignInAgain ==     \* a browser or code sign-in succeeds
  /\ row = "out"
  /\ row' = "loading" /\ notice' = "none" /\ pc' = "me" /\ fresh' = FALSE
  /\ famA' = "live" /\ lag' = 0 /\ phase' = "closed" /\ accA' = "valid" /\ preA' = FALSE
  /\ wipeA' = "none" /\ reached' = FALSE /\ refused' = FALSE /\ told' = "none"
  /\ UNCHANGED <<net, apiUp, hang, t401, strayDone, cred, cause, wipeB, why, warning, waitOn, shownAt, forced, unsettled, restarted, vB>>

\* the row while the sign-in is in progress is left out: it says nothing of the end
YouCancelSignInOrItFails ==
  /\ row = "out"
  /\ IF EndKept # "untilAttempt" THEN UNCHANGED <<notice, told>> ELSE notice' = "none" /\ told' = "none"
  /\ UNCHANGED <<env, srvA, row, warning, waitOn, shownAt, pc, forced, unsettled, fresh, reached, refused, restarted, vB>>

\* Obsidian quits while no request is in flight and starts again: the record
\* keeps the refresh token, and the mark only under MarkStored, and no access token
Restart ==
  /\ WithRestart /\ ~restarted /\ accA # "none" /\ pc = "idle"
  /\ restarted' = TRUE
  /\ accA' = "expired" /\ row' = "loading" /\ pc' = "refresh" /\ forced' = FALSE
  /\ warning' = "none" /\ waitOn' = FALSE /\ shownAt' = FALSE
  /\ unsettled' = (unsettled /\ MarkStored)
  /\ UNCHANGED <<env, famA, lag, phase, preA, notice, fresh, told, reached, refused, vB>>

\* Obsidian starts again in a vault with no tokens: "untilRestart" forgets the end
RestartSignedOut ==
  /\ WithRestart /\ ~restarted /\ row = "out"
  /\ restarted' = TRUE
  /\ IF EndKept # "untilRestart" THEN UNCHANGED <<notice, told>> ELSE notice' = "none" /\ told' = "none"
  /\ UNCHANGED <<env, srvA, row, warning, waitOn, shownAt, pc, forced, unsettled, fresh, reached, refused, vB>>

\* Obsidian ends after the cloud rotated the token and before the plugin stored
\* the new one: a kill, a crash or a page that the system ends
KilledDuringRefresh ==
  /\ WithRestart /\ ~restarted /\ pc = "refresh" /\ net = "up" /\ ~hang /\ famA = "live" /\ ~reuse
  /\ restarted' = TRUE
  /\ lag' = 1 /\ phase' = IF lag = 1 THEN phase ELSE "open"
  /\ accA' = "expired" /\ row' = "loading" /\ forced' = FALSE
  /\ warning' = "none" /\ waitOn' = FALSE /\ shownAt' = FALSE
  /\ unsettled' = (unsettled /\ MarkStored)
  /\ UNCHANGED <<env, famA, preA, notice, pc, fresh, told, reached, refused, vB>>

\* ---------- the account read (GET /v1/account) of the api ----------
MeAnswered(second) ==
  /\ pc = IF second THEN "me2" ELSE "me"
  /\ net = "up" /\ ~hang /\ accA # "none"
  /\ \/ /\ ~apiUp /\ Warn("unavailable", TRUE)                 \* 503 + Retry-After 30
        /\ UNCHANGED <<t401, strayDone, srvA, unsettled>>
     \/ /\ F("answers") /\ apiUp /\ Warn("tooMany", TRUE)            \* 429 + Retry-After
        /\ UNCHANGED <<t401, strayDone, srvA, unsettled>>
     \/ /\ F("answers") /\ apiUp /\ Warn("updateRequired", FALSE)    \* 426
        /\ UNCHANGED <<t401, strayDone, srvA, unsettled>>
     \/ /\ apiUp /\ (AccRefused \/ t401 \/ accA = "expired")    \* 401
        /\ t401' = FALSE /\ UNCHANGED strayDone
        /\ IF AsIs401 THEN Warn("other", FALSE) /\ UNCHANGED <<srvA, unsettled>>
           ELSE IF second \/ Single401Drops
                THEN DropA("ended") /\ why' = (IF AccRefused THEN cause ELSE "stray")
                     /\ told' = (IF EndedText = "causes" THEN "cred" ELSE "unknown") /\ UNCHANGED <<famA, lag, phase, preA>>
           ELSE /\ pc' = "refresh" /\ forced' = TRUE
                /\ UNCHANGED <<srvA, row, notice, warning, waitOn, shownAt, unsettled>>
     \/ /\ apiUp /\ ~AccRefused /\ ~t401 /\ accA = "valid"      \* 200
        /\ row' = "read" /\ warning' = "none" /\ waitOn' = FALSE /\ shownAt' = FALSE
        /\ pc' = "idle" /\ forced' = FALSE
        /\ UNCHANGED <<t401, strayDone, srvA, unsettled>>
  /\ fresh' = TRUE
  /\ IF row' = "out" THEN TRUE ELSE why' = why /\ notice' = notice /\ told' = told
  /\ UNCHANGED <<net, apiUp, hang, cred, cause, wipeA, wipeB, reached, refused, restarted, vB>>
FirstRead == MeAnswered(FALSE)
SecondRead == MeAnswered(TRUE)

\* a read with no tokens fails before it leaves (AccountSignedOut); only a
\* row that an end left Signed in reads with no tokens
ReadWithoutTokens ==
  /\ pc \in {"me", "me2"} /\ accA = "none"
  /\ Warn("other", FALSE)
  /\ UNCHANGED <<env, srvA, notice, unsettled, fresh, told, reached, refused, restarted, vB>>

\* no answer: the 15 s time-out ends the wait, or the request failed before
\* the cloud read it; the plugin cannot tell whether a refresh reached the
\* cloud, so it keeps its tokens and sets the unsettled mark
NoAnswer ==
  /\ pc \in {"me", "me2", "refresh"}
  /\ (net # "up" \/ (hang /\ ClientTimeout))
  /\ ~(pc = "refresh" /\ net = "offline" /\ Unsent # "marks")
  /\ Warn("connection", FALSE)
  /\ unsettled' = (unsettled \/ (pc = "refresh" /\ Unsent # "anyFailure"))
  /\ reached' = (reached \/ (pc = "refresh" /\ net # "offline"))
  /\ UNCHANGED <<env, srvA, notice, fresh, told, refused, restarted, vB>>

\* navigator.onLine is false, or the account host does not answer the
\* request with no token that goes before each refresh: nothing is sent
RefreshNotSent ==
  /\ pc = "refresh" /\ Unsent # "marks"
  /\ net \in {"offline", "down"}
  /\ Warn("connection", FALSE)
  /\ UNCHANGED <<env, srvA, notice, unsettled, fresh, told, reached, refused, restarted, vB>>

\* ---------- refresh at /oauth2/token ----------
TokenAnswered ==
  /\ pc = "refresh" /\ net = "up" /\ ~hang
  /\ \/ /\ famA = "wiped"                                       \* invalid_grant
        /\ GrantRefused(wipeA)
        /\ UNCHANGED <<famA, lag, phase, preA, wipeA, wipeB, reached, famB>>
     \/ /\ reuse                                                 \* a reuse: the cloud ends the family, invalid_grant
        /\ ReuseEnds(late) /\ GrantRefused(late)
        /\ UNCHANGED <<lag, phase, preA, reached>>
     \/ /\ famA = "live" /\ ~reuse                              \* rotation or replay: success
        /\ lag' = 0
        /\ phase' = IF lag = 1 THEN phase ELSE "open"
        /\ accA' = "valid" /\ preA' = (lag = 1 /\ preA)          \* a replay gives the same token
        /\ pc' = (IF forced THEN "me2" ELSE "me") /\ unsettled' = FALSE /\ reached' = FALSE
        /\ UNCHANGED <<famA, famB, wipeA, wipeB, why, row, notice, warning, waitOn, shownAt, forced, told, refused>>
  /\ fresh' = TRUE
  /\ UNCHANGED <<net, apiUp, hang, t401, strayDone, cred, cause, accB, preB, rowB, restarted>>

\* the cloud read the refresh and its answer is lost (the plugin keeps the old token)
TokenAnswerLost ==
  /\ F("network") /\ pc = "refresh" /\ net = "up" /\ ~hang
  /\ IF famA = "wiped"
       THEN UNCHANGED <<famA, lag, phase, wipeA, wipeB, famB>>
     ELSE IF reuse
       THEN ReuseEnds(late) /\ UNCHANGED <<lag, phase>>
     ELSE /\ lag' = 1
          /\ phase' = IF lag = 1 THEN phase ELSE "open"
          /\ UNCHANGED <<famA, wipeA, wipeB, famB>>
  /\ Warn("connection", FALSE) /\ unsettled' = (unsettled \/ Unsent # "anyFailure")
  /\ reached' = TRUE
  /\ UNCHANGED <<net, apiUp, hang, t401, strayDone, cred, cause, why, accA, preA, notice, fresh, told, refused, restarted, accB, preB, rowB>>

\* 10 s pass after the rotation
WindowEnds ==
  /\ phase = "open" /\ phase' = "closed"
  /\ UNCHANGED <<env, famA, lag, accA, preA, plA, vB>>

\* ---------- environment ----------
NetworkFails == F("network") /\ net = "up" /\ net' \in {"down", "offline"}
  /\ UNCHANGED <<apiUp, hang, t401, strayDone, cred, cause, wipeA, wipeB, why, srvA, plA, vB>>
NetworkIsBack == net # "up" /\ net' = "up"
  /\ UNCHANGED <<apiUp, hang, t401, strayDone, cred, cause, wipeA, wipeB, why, srvA, plA, vB>>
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
  /\ UNCHANGED <<env, srvA, row, notice, warning, shownAt, pc, forced, unsettled, fresh, told, reached, refused, restarted, vB>>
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
  /\ UNCHANGED <<net, apiUp, hang, t401, strayDone, lag, phase, accA, row, notice, warning, waitOn, shownAt, pc, forced, unsettled, told, reached, refused, restarted, accB, rowB>>

\* "Sign out all vaults" on the account page: every vault
SignOutAllVaults ==
  /\ ~cred /\ cred' = TRUE /\ cause' = "list"
  /\ famA' = "wiped" /\ wipeA' = (IF famA = "live" THEN "list" ELSE wipeA) /\ preA' = (accA # "none")
  /\ IF WithB
       THEN famB' = "wiped" /\ wipeB' = (IF famB = "live" THEN "list" ELSE wipeB) /\ preB' = TRUE
       ELSE UNCHANGED <<famB, wipeB, preB>>                             \* vault B left out (chart)
  /\ UNCHANGED why
  /\ fresh' = FALSE
  /\ UNCHANGED <<net, apiUp, hang, t401, strayDone, lag, phase, accA, row, notice, warning, waitOn, shownAt, pc, forced, unsettled, told, reached, refused, restarted, accB, rowB>>

\* vault B reads its account (its own refresh is plain: no faults)
BReads == WithB /\
  /\ rowB = "read"
  /\ IF accB = "valid" /\ ~(cred /\ preB) THEN UNCHANGED <<famB, accB, preB, rowB>>
     ELSE IF famB = "live" THEN accB' = "valid" /\ preB' = FALSE /\ UNCHANGED <<famB, rowB>>
     ELSE rowB' = "ended" /\ UNCHANGED <<famB, accB, preB>>
  /\ UNCHANGED <<env, srvA, plA>>

YouSignOut ==         \* the revocation and the sign-out page are left out
  /\ row \in SignedInRows
  /\ DropA("none") /\ refused' = FALSE
  /\ UNCHANGED <<env, famA, lag, phase, preA, fresh, told, restarted, vB>>

Next ==
  \/ YouCheckAgain \/ YouSignInAgain \/ YouCancelSignInOrItFails \/ Restart \/ RestartSignedOut \/ KilledDuringRefresh \/ FirstRead \/ SecondRead \/ ReadWithoutTokens \/ NoAnswer \/ RefreshNotSent
  \/ TokenAnswered \/ TokenAnswerLost \/ WindowEnds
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
\* the ended text shows only when the cloud ended this vault, and a cause
\* that it names is the cause of the end
EndedTextTrue == notice = "ended" =>
  /\ why \in {"cred", "list", "reuse", "early"}
  /\ told \in {"unknown", IF why = "early" THEN "reuse" ELSE why}
\* a vault that the cloud ended says so until a sign-in succeeds, also after a restart
\* and after a sign-in that you cancelled or that failed
EndShownUntilSignIn == (refused /\ row = "out") => notice = "ended"
\* what happens in vault A never ends vault B
OtherVaultKept == wipeB # "reuse"
\* a resend that reaches the cloud within 10 s of the rotation gets the answer again
ResendInWindowKept == wipeA # "early"
\* a vault that nobody signed out stays signed in, after lost answers and kills at any time
StaysSignedIn == wipeA \notin {"reuse", "early"} /\ (~cred => notice # "ended")
\* after its own answer, vault A shows "signed in" only when the cloud lets it in
AUsable == (accA = "valid" /\ ~AccRefused) \/ famA = "live"
SignedInAfterOwnAnswer == (fresh /\ pc = "idle" /\ (row = "read" \/ warning = "other")) => AUsable
\* a way forward in every row state
Buttons == CASE row = "out" -> {"signIn", IF notice = "ended" THEN "manage" ELSE "useCode"}
             [] row = "loading" -> IF LoadingButtons THEN {"signOut"} ELSE {}
             [] row = "read" -> {"checkAgain", "manage", "signOut"}
             [] OTHER -> {"manage", "signOut"} \cup (IF waitOn \/ warning = "updateRequired" THEN {} ELSE {"checkAgain"})
WayForward == Buttons # {}
\* a wait shows its time, and Check again is off until then
WaitShown == warning \in {"unavailable", "tooMany"} /\ waitOn => shownAt
\* the unsettled mark: tokens that a refresh may have used stay marked until an answer settles them
MaybeUsedMarked == (reached /\ HoldsTokens) => unsettled
\* a refresh that never left the device sets no mark
MarkOnlyAfterSend == unsettled => reached
\* a refresh token that the cloud refused with invalid_grant is never sent again
RefusedTokenNotSent == refused => pc # "refresh"
\* a loading row always ends
BusyEnds == [](row = "loading" => <>(row # "loading"))
=============================================================================
