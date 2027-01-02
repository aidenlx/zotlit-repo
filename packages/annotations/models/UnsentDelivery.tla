---------------------------- MODULE UnsentDelivery ----------------------------
(* Annotations on their way to Zotero: two, or one with a local Zotero (IsLocal),
   each in My Library or in one group, one text each. Or one with an editor that
   stays open when its mark goes (EditorStays), or one that the user makes in a
   field, on a device whose disk is behind while the user types (TypesNew).
   Code: packages/annotations/src/core/unsent-annotation.
   One step of the code that nothing can divide is one action. A request arrives
   when it leaves, or never; its answer comes later, or never. A local Zotero can
   get a write after the connection broke (transit).
   ASSUMED: a write succeeds in the end. Each loss spends Budget, so the losses
   end. An annotation in Stuck breaks this: Zotero fails each write of it.
   The skill verify-unsent-delivery-models tells what the model leaves out. *)
EXTENDS Naturals, FiniteSets

CONSTANTS
  GroupAt,   \* the annotations in the group; the others are in My Library
  Budget,    \* how many things the user, the computer, the network and the group do
  Stuck,     \* the annotations whose writes Zotero fails for ever
  Faults     \* the broken variants that are on
AllFaults == {
  "reads-closed-group",     \* the sender reads in a group that refuses
  "refused-read-forgets",   \* a refused read ends the open request
  "join-not-learned",       \* no new answer for a group that comes back
  "role-not-learned",       \* no new answer when the role in the group changes
  "checks-per-record",      \* one check of the access for each annotation
  "rejected-is-evidence",   \* after 412, the text of that request counts as arrived
  "oldest-first",           \* a failing annotation keeps its turn
  "sends-no-version",       \* a write replaces whatever Zotero has
  "retries-with-new-key",   \* a second create gets a new key
  "never-reads-after-412",  \* after 412 the sender sends again with no read
  "drops-clean-delete",     \* a delete that waits for nothing else is dropped
  "reads-need-edit",        \* no read of a lost answer in a library that is read-only for me
  "closes-each-group",      \* each group counts as closed
  "undo-answers-keep",      \* Undo of a delete ends the question "Deleted in Zotero"
  "restores-with-old-key",  \* a local Zotero gets a deleted annotation back under its old key
  "writes-with-no-read",    \* no read goes before a write to a local Zotero
  "trash-reads-as-gone",    \* a mark in the trash of a local Zotero counts as not there
  "reads-at-once",          \* a lost write to a local Zotero is read before it can arrive
  "refuses-late-keys",      \* the editor of a mark that a sync removed takes no word
  "sends-open-draft",       \* a new mark goes to Zotero while its field is open
  "ends-with-view",         \* the field of a new mark takes its words with it
  "quit-without-flush" }    \* a quit does not wait for the last words
ASSUME Faults \subseteq AllFaults
Has(f) == f \in Faults

A == {1, 2}
\* A config of one annotation puts One and Yes in place of these.
Annotations == A                           \* those that the user has or makes
IsLocal == FALSE                           \* a local Zotero, not zotero.org
EditorStays == FALSE                       \* the user can type after a sync removed the mark
TypesNew == FALSE                          \* a new mark starts in a field, and a letter is in the memory first
One == {1}
Yes == TRUE
No == "-"                                  \* no value
Mine == {"d1", "d2"}                       \* typed on the device
Texts == {"base", "c"} \cup Mine           \* c: written on the computer
Gone == "none"                             \* Zotero does not have it
Removed == "removed"                       \* the computer deleted it
Absent == {Gone, Removed}
Truths == {"edit", "no-permission", "group-read-only"} \cup (IF IsLocal THEN {} ELSE {"unreachable"})

VARIABLES
  z,        \* what Zotero has, also in its trash
  bin,      \* it is in the trash of the local Zotero
  transit,  \* a write that comes after its connection broke, or NoTransit
  rec,      \* the unsent record, or NoRec
  out,      \* the request with an answer on its way, or NoOut
  net,      \* the network is there
  truth,    \* what the group gives
  news,     \* the group has another version than at the last read that a sync started
  bel,      \* the last answer about it (online-access.ts)
  doubt,    \* Zotero refused what that answer allows. "ask": no answer since
  touched,  \* the user changed it after that answer (in the group)
  late,     \* which one has the later turn (dueAt), 0: there are not two
  undo,     \* the text that Undo of a delete brings back
  open,     \* the text of a mark that a sync removed under its open editor
  field,    \* the field of a new mark is open (TypesNew)
  disk,     \* the record that the disk has (TypesNew)
  typed,    \* how many texts the user typed
  left,     \* what is left of Budget
  \* ghosts
  mine,     \* the last text of the user that Zotero never had and the user did not give up
  mineOff,  \* the same text of a mark that the user deleted, for its Undo
  back,     \* the user took a delete back
  off,      \* the user wants it deleted, until Zotero does not have it or the user takes it back
  asked,    \* the user saw "Deleted in Zotero", and gave no answer
  unseen,   \* the computer changed or deleted it, and the user did not see that
  unheard,  \* the last write has no known answer
  fresh,    \* the last answer about the access is newer than the last change of it
  delog,    \* its key is in the delete log of the local Zotero
  over, twice, checks

vars == <<z, bin, transit, rec, out, net, truth, news, bel, doubt, touched, late, undo, open, field, disk, typed, left,
          mine, mineOff, back, off, asked, unseen, unheard, fresh, delog, over, twice, checks>>

NoRec == [w |-> "none", copy |-> No, stale |-> FALSE, seen |-> No, to |-> No, th |-> No,
          before |-> No, saw |-> No, dth |-> No, dl |-> "ready", req |-> No, bin |-> FALSE]
NoOut == [i |-> 0, rq |-> No, ans |-> No, item |-> No, stale |-> FALSE, old |-> FALSE, bin |-> FALSE]
NoTransit == [i |-> 0, item |-> No, over |-> No]
Still == transit = NoTransit
Away(i) == z[i] \in Absent \/ bin[i]

HasCopy(r) == r.copy \in Texts
Question(r) == \/ r.w = "save" /\ r.th # No
               \/ r.w = "delete" /\ r.dth # No
               \/ r.w = "gone"
Done(r) == r.w = "absent" \/ (r.w = "save" /\ r.dl # "open" /\ r.to = No /\ ~r.bin)
\* model.ts nextStep
NextRequest(r) == IF r.w = "none" \/ Question(r) \/ Done(r) THEN No
                  ELSE IF r.dl # "ready" /\ ~(Has("retries-with-new-key") /\ r.w = "save" /\ ~HasCopy(r)) THEN "read"
                  ELSE IF r.w = "save" THEN "save"
                  ELSE IF HasCopy(r) /\ ~r.bin THEN "delete" ELSE "read"
\* delivery.ts closedTo: only a write needs the right to edit
Reads(i) == NextRequest(rec[i]) = "read" /\ ~Has("reads-need-edit")
IsClosed(i) == bel = "unreachable" \/ (bel # "edit" /\ ~Reads(i))
Refusal(given) == CASE given = "no-permission" -> "no-write-access"
                    [] given = "unreachable" -> "group-lost"
                    [] OTHER -> "library-read-only"
Closed == {"group-lost", "library-read-only"}
Refusals == {"no-write-access"} \cup Closed
\* delivery.ts wordOf
Word(i) == IF i \notin GroupAt THEN "open"
           ELSE IF Has("closes-each-group") THEN "library-read-only"
           ELSE IF IsClosed(i) THEN (IF touched[i] THEN "unknown" ELSE Refusal(bel))
           ELSE IF doubt = "ask" THEN "unknown"
           ELSE IF doubt = "no" \/ touched[i] THEN "open" ELSE "no-write-access"
\* delivery.ts isTurnedDown
TurnedDown(i) == ~field[i] /\ Word(i) \in Refusals /\ ~Question(rec[i]) /\ NextRequest(rec[i]) # No
\* model.ts shownFields
Shown(i) == LET r == rec[i] IN
  CASE r.w = "none" -> IF Away(i) THEN No ELSE z[i]
    [] r.w = "delete" /\ (r.dth # No \/ ~TurnedDown(i)) -> r.dth
    [] OTHER -> IF r.to # No THEN r.to ELSE r.copy

-----------------------------------------------------------------------------
\* rebase.ts rebasedChange
Rebased(r, seen, to, now) ==
  IF now = to THEN [r EXCEPT !.seen = No, !.to = No, !.th = No]
  ELSE IF now = seen THEN [r EXCEPT !.seen = now, !.to = to, !.th = No]
  ELSE [r EXCEPT !.seen = seen, !.to = to, !.th = now]

Opened(i) == [NoRec EXCEPT !.w = "save", !.copy = z[i]]
Kept(r) == [r EXCEPT !.w = IF Has("undo-answers-keep") THEN "save" ELSE r.before,
                     !.before = No, !.saw = No, !.dth = No]
Edited(r, from, to) ==
  LET s == IF r.w = "delete" THEN Kept(r) ELSE r
      seen == IF s.to # No THEN s.seen ELSE from
  IN IF HasCopy(s) /\ ~(s.to # No /\ s.dl = "open") THEN Rebased(s, seen, to, s.copy)
     ELSE [s EXCEPT !.seen = seen, !.to = to]
ShownIn(r) == IF r.to # No THEN r.to ELSE r.copy
Erased(r) ==
  CASE Has("drops-clean-delete") /\ r.w = "save" /\ r.to = No /\ r.dl = "ready" -> [r EXCEPT !.w = "absent"]
    [] r.w = "delete" -> [r EXCEPT !.saw = IF r.dth # No THEN r.dth ELSE r.saw, !.dth = No]
    [] r.w = "save" /\ r.copy = "never" /\ r.dl = "ready" -> [r EXCEPT !.w = "absent"]
    [] OTHER -> [r EXCEPT !.w = "delete", !.before = r.w, !.saw = ShownIn(r),
                          !.dth = IF r.w = "save" /\ r.th # No THEN r.copy ELSE No]
Whole(t) == [NoRec EXCEPT !.w = "save", !.copy = "unknown", !.to = t]
\* gestures.ts dropped, for an annotation that Zotero has
Dropped(r) == IF r.w = "delete" THEN Kept(r) ELSE [r EXCEPT !.w = "absent"]

\* answers.ts answeredBy
Saved(r, item, stale, binned) ==
  LET kept == r.to # No /\ r.to # r.req IN
  [r EXCEPT !.copy = item, !.stale = stale, !.bin = binned, !.dl = "ready", !.req = No, !.th = No,
            !.seen = IF kept THEN (IF r.req # No THEN item ELSE r.seen) ELSE No,
            !.to = IF kept THEN r.to ELSE No]
Found(r, item, stale, binned) ==
  LET ours == r.req = item
      b == [r EXCEPT !.copy = item, !.stale = stale, !.bin = binned, !.dl = "ready", !.req = No]
      c == IF r.to = No THEN b ELSE Rebased(b, IF ours THEN item ELSE r.seen, r.to, item)
      same == item = r.saw \/ (r.to # No /\ item = r.seen) \/ ours
  IN IF binned /\ (r.w = "delete" \/ (~r.bin /\ r.to = No)) THEN [b EXCEPT !.w = "absent"]
     ELSE IF binned /\ ~r.bin THEN [c EXCEPT !.w = "gone"]
     ELSE IF r.w = "delete" THEN [c EXCEPT !.before = "save", !.dth = IF same THEN No ELSE item] ELSE c
Missing(r) ==
  LET b == [r EXCEPT !.dl = "ready", !.req = No]
      whole == Whole(ShownIn(r))
  IN CASE r.w = "delete" -> [b EXCEPT !.w = "absent"]
       [] ~HasCopy(r) -> b
       [] (r.dl = "open" /\ r.req = "delete") \/ r.bin -> whole
       [] r.to = No -> [b EXCEPT !.w = "absent"]
       [] OTHER -> [whole EXCEPT !.w = "gone"]

-----------------------------------------------------------------------------
\* What the user sees of Zotero with this record. A finished record goes, and the replica shows.
Shows(i, r) == \/ Done(r)
               \/ ~Away(i) /\ (z[i] \in {r.th, r.dth} \/ (r.w = "save" /\ r.to = No /\ r.copy = z[i]))
               \/ Away(i) /\ r.w = "gone"
\* unsent-annotations.ts change
Put(i, r) ==
  rec' = [rec EXCEPT ![i] = IF Done(r) THEN NoRec ELSE r]
Sees(i, r) == unseen' = [unseen EXCEPT ![i] = @ /\ ~Shows(i, r)]
\* delivery.ts paced, touched: the one that moves goes behind
Turn(i, moves) == late' = IF \E j \in A : rec'[j] = NoRec THEN 0 ELSE IF moves THEN i ELSE late
Spend == left > 0 /\ left' = left - 1
Touch(i) == /\ touched' = [touched EXCEPT ![i] = i \in GroupAt /\ rec'[i] # NoRec]
            /\ checks' = 0 /\ Turn(i, TRUE) /\ UNCHANGED doubt
Access == <<truth, news, bel, fresh>>
Proof == <<over, twice, asked>>
Wants == <<undo, open, typed, mine, mineOff, back, off>>
Zotero_ == <<z, bin, transit, out, net, Access, unheard, over, twice>>
World_ == <<Zotero_, delog>>

\* unsent-annotations.ts: changeTyped writes a letter later, and each other step writes
\* its record first.
Stores == /\ UNCHANGED field
          /\ disk' = IF ~TypesNew THEN disk
                     ELSE [i \in A |-> IF rec'[i] = rec[i] \/ typed'[i] # typed[i] THEN disk[i] ELSE rec'[i]]

NextText(i) == IF typed[i] = 0 THEN "d1" ELSE "d2"
Type(i) ==
  /\ Spend /\ typed[i] < 2 /\ Shown(i) # No
  /\ ~(rec[i].w = "delete" /\ ~TurnedDown(i))
  /\ LET t == NextText(i)
         r == Edited(IF rec[i].w = "none" THEN Opened(i) ELSE rec[i], Shown(i), t)
     IN /\ Put(i, r) /\ Sees(i, r)
        /\ mine' = [mine EXCEPT ![i] = t]
  /\ typed' = [typed EXCEPT ![i] = @ + 1] /\ undo' = [undo EXCEPT ![i] = No]
  /\ off' = [off EXCEPT ![i] = FALSE]
  /\ Touch(i) /\ UNCHANGED <<open, mineOff, back, asked, World_>>
\* lists.ts removedButEdited: the row stays, so the first word starts a record from it.
TypeLate(i) ==
  /\ Spend /\ typed[i] < 2 /\ open[i] # No /\ rec[i] = NoRec
  /\ LET t == NextText(i)
         r == Edited([NoRec EXCEPT !.w = "save", !.copy = open[i], !.stale = TRUE], open[i], t)
     IN /\ Put(i, IF Has("refuses-late-keys") THEN NoRec ELSE r)
        /\ mine' = [mine EXCEPT ![i] = t]
  /\ unseen' = [unseen EXCEPT ![i] = TRUE]
  /\ typed' = [typed EXCEPT ![i] = @ + 1] /\ undo' = [undo EXCEPT ![i] = No]
  /\ open' = [open EXCEPT ![i] = No] /\ off' = [off EXCEPT ![i] = FALSE]
  /\ Touch(i) /\ UNCHANGED <<mineOff, back, asked, World_>>

Create(i) ==
  /\ i \in Annotations
  /\ Spend /\ typed[i] = 0 /\ rec[i] = NoRec /\ z[i] = Gone /\ undo[i] = No /\ out.i # i
  /\ Put(i, [Whole("d1") EXCEPT !.copy = "never"])
  /\ mine' = [mine EXCEPT ![i] = "d1"] /\ typed' = [typed EXCEPT ![i] = 1]
  /\ off' = [off EXCEPT ![i] = FALSE]
  /\ delog' = [delog EXCEPT ![i] = FALSE]
  /\ Touch(i) /\ UNCHANGED <<undo, open, mineOff, back, asked, unseen, Zotero_>>

\* gestures.ts typeNewAnnotation: the record comes with the first letter.
CreateInField(i) == /\ TypesNew /\ Create(i) /\ field' = [field EXCEPT ![i] = TRUE] /\ UNCHANGED disk
\* The user closes the field, or its view.
CloseField(i) ==
  /\ field[i] /\ field' = [field EXCEPT ![i] = FALSE]
  /\ rec' = IF Has("ends-with-view") THEN [rec EXCEPT ![i] = NoRec] ELSE rec
  /\ disk' = rec' /\ Touch(i) /\ UNCHANGED <<left, Wants, unseen, asked, World_>>
Flush == /\ disk # rec /\ TypesNew /\ disk' = rec
         /\ UNCHANGED <<z, bin, transit, rec, out, net, Access, doubt, touched, late, Wants, field, left, unseen, unheard, delog, Proof, checks>>

\* The user deletes a mark with the text that Zotero has: that text is seen.
Erase(i) ==
  /\ Spend /\ Shown(i) # No /\ ~field[i] /\ (Question(rec[i]) => rec[i].w = "gone")
  /\ LET held == IF rec[i].w = "none" THEN Opened(i) ELSE rec[i]
         r == Erased(held)
     IN /\ Put(i, r)
        /\ unseen' = [unseen EXCEPT ![i] = @ /\ ~Shows(i, r) /\ ShownIn(held) # z[i]]
        /\ undo' = [undo EXCEPT ![i] = ShownIn(held)]
  /\ mine' = [mine EXCEPT ![i] = No] /\ back' = [back EXCEPT ![i] = FALSE]
  /\ mineOff' = [mineOff EXCEPT ![i] = mine[i]] /\ off' = [off EXCEPT ![i] = TRUE]
  /\ Touch(i) /\ UNCHANGED <<open, typed, asked, World_>>

\* gestures.ts undeleted
Undo(i) ==
  /\ Spend /\ undo[i] # No
  /\ LET r == IF rec[i].w = "none" THEN Whole(undo[i]) ELSE Kept(rec[i])
     IN /\ \/ rec[i].w = "delete" /\ rec[i].dth = No
           \/ rec[i].w = "none" /\ Away(i)
        /\ Put(i, r) /\ Sees(i, r)
  /\ undo' = [undo EXCEPT ![i] = No] /\ back' = [back EXCEPT ![i] = z[i] # Removed]
  /\ mine' = [mine EXCEPT ![i] = mineOff[i]] /\ mineOff' = [mineOff EXCEPT ![i] = No]
  /\ off' = [off EXCEPT ![i] = FALSE]
  /\ Touch(i) /\ UNCHANGED <<open, typed, asked, World_>>

\* What the user gives up is no promise more.
Forgets(i) ==
  /\ mineOff' = [mineOff EXCEPT ![i] = No] /\ off' = [off EXCEPT ![i] = FALSE]
  /\ back' = [back EXCEPT ![i] = FALSE] /\ undo' = [undo EXCEPT ![i] = No]
\* gestures.ts answered
KeepMine(i) ==
  /\ Question(rec[i])
  /\ LET r == rec[i]
         n == CASE r.w = "save" -> [r EXCEPT !.seen = r.th, !.th = No]
                [] r.w = "delete" -> Erased(r)
                [] OTHER -> [r EXCEPT !.w = "save"]
     IN Put(i, n) /\ Sees(i, n)
  /\ asked' = [asked EXCEPT ![i] = FALSE]
  /\ Touch(i) /\ UNCHANGED <<left, Wants, World_>>
KeepZotero(i) ==
  /\ Question(rec[i])
  /\ LET r == rec[i]
         n == CASE r.w = "save" -> [r EXCEPT !.seen = No, !.to = No, !.th = No]
                [] r.w = "delete" -> Kept(r)
                [] OTHER -> [r EXCEPT !.w = "absent"]
     IN Put(i, n) /\ Sees(i, n)
  /\ asked' = [asked EXCEPT ![i] = FALSE]
  /\ mine' = [mine EXCEPT ![i] = IF rec[i].w = "delete" THEN mineOff[i] ELSE No]
  /\ Forgets(i) /\ Touch(i) /\ UNCHANGED <<left, open, typed, World_>>

\* "Keep Zotero's version"
Keep(i) ==
  /\ TurnedDown(i) /\ HasCopy(rec[i])
  /\ Put(i, Dropped(rec[i])) /\ Sees(i, Dropped(rec[i])) /\ asked' = asked
  /\ mine' = [mine EXCEPT ![i] = IF rec[i].w = "delete" THEN mineOff[i] ELSE No]
  /\ Forgets(i) /\ Touch(i) /\ UNCHANGED <<left, open, typed, World_>>
\* The question "Discard?" comes when the PDF is gone too, so for each decision.
Discard(i) ==
  /\ TurnedDown(i) \/ Question(rec[i])
  /\ rec' = [rec EXCEPT ![i] = NoRec] /\ unseen' = [unseen EXCEPT ![i] = FALSE]
  /\ mine' = [mine EXCEPT ![i] = No] /\ asked' = [asked EXCEPT ![i] = FALSE]
  /\ Forgets(i) /\ Touch(i) /\ UNCHANGED <<left, open, typed, World_>>
\* gestures.ts retried
TryAgain(i) ==
  /\ Spend /\ TurnedDown(i) /\ rec' = rec
  /\ touched' = [j \in A |-> touched[j] \/ TurnedDown(j)]
  /\ checks' = 0 /\ IF \A j \in A : TurnedDown(j) THEN late' = 2 ELSE Turn(i, TRUE)
  /\ UNCHANGED <<doubt, asked, unseen, Wants, World_>>

-----------------------------------------------------------------------------
OutMoves(i) == IF out.i = i THEN [out EXCEPT !.stale = TRUE] ELSE out
Staled(i) == [rec EXCEPT ![i].stale = HasCopy(rec[i])]
App == <<touched, doubt, late, undo, typed, off, Proof, checks>>
Editors == <<open, App>>

\* By chance the computer can write what the user typed here too. If it writes the
\* former text again, that looks like a save that did not arrive: left out.
\* In a local Zotero, a change can keep the version.
ComputerEdits(i) ==
  /\ Spend /\ ~Away(i)
  /\ \E t \in {"c"} \cup ({rec[i].to, rec[i].req} \cap Mine) :
       /\ t \notin {z[i], rec[i].copy, rec[i].seen, rec[i].saw, undo[i], IF out.i = i THEN out.item ELSE No}
       /\ z' = [z EXCEPT ![i] = t]
       /\ mine' = [mine EXCEPT ![i] = IF @ = t THEN No ELSE @]
       /\ mineOff' = [mineOff EXCEPT ![i] = IF @ = t THEN No ELSE @]
  /\ \/ rec' = Staled(i) /\ out' = OutMoves(i)
     \/ IsLocal /\ UNCHANGED <<rec, out>>
  /\ unseen' = [unseen EXCEPT ![i] = rec[i] # NoRec]
  /\ UNCHANGED <<bin, transit, net, Access, unheard, back, delog, Editors>>
\* It is back from the trash, and ZotLit does not know. A delete now looks like a
\* restore that did not arrive: left out.
JustBack(i) == rec[i].bin /\ rec[i].dl = "open" /\ ~Away(i)
\* The list of Zotero moves it to the trash and keeps the version.
ComputerBins(i) ==
  /\ IsLocal /\ Spend /\ ~Away(i) /\ ~JustBack(i)
  /\ bin' = [bin EXCEPT ![i] = TRUE]
  /\ \/ rec' = Staled(i) /\ out' = OutMoves(i)
     \/ UNCHANGED <<rec, out>>
  /\ back' = [back EXCEPT ![i] = FALSE] /\ unseen' = [unseen EXCEPT ![i] = rec[i] # NoRec]
  /\ UNCHANGED <<z, transit, net, Access, unheard, mine, mineOff, delog, Editors>>
CanTell(i) == rec[i] = NoRec \/ HasCopy(rec[i])
ComputerDeletes(i) ==
  /\ Spend /\ z[i] \notin Absent /\ ~JustBack(i)
  /\ z' = [z EXCEPT ![i] = Removed] /\ bin' = [bin EXCEPT ![i] = FALSE] /\ rec' = Staled(i) /\ out' = OutMoves(i)
  /\ back' = [back EXCEPT ![i] = FALSE]
  /\ unseen' = [unseen EXCEPT ![i] = IF bin[i] THEN @ ELSE rec[i] # NoRec]
  /\ delog' = [delog EXCEPT ![i] = IsLocal /\ CanTell(i)]
  /\ \/ UNCHANGED open
     \/ EditorStays /\ rec[i] = NoRec /\ open' = [open EXCEPT ![i] = z[i]]
  /\ UNCHANGED <<transit, net, Access, unheard, mine, mineOff, App>>
\* A local Zotero syncs with zotero.org. The keys of its delete log go last, so an
\* annotation that came back under one of them is lost.
Syncs ==
  /\ \E i \in A : delog[i]
  /\ delog' = [i \in A |-> FALSE]
  /\ LET Lost(i) == delog[i] /\ z[i] \in Texts
     IN /\ z' = [i \in A |-> IF Lost(i) THEN Gone ELSE z[i]]
        /\ bin' = [i \in A |-> bin[i] /\ ~Lost(i)]
        /\ mine' = [i \in A |-> IF Lost(i) THEN z[i] ELSE mine[i]]
  /\ UNCHANGED <<left, transit, rec, out, net, Access, unheard, mineOff, back, unseen, Editors>>

Unheard == IF out # NoOut /\ out.rq # "read" THEN [unheard EXCEPT ![out.i] = TRUE] ELSE unheard
GoOffline == /\ Spend /\ net /\ net' = FALSE /\ out' = NoOut /\ unheard' = Unheard
             /\ rec' = rec /\ IF out = NoOut THEN late' = late ELSE Turn(out.i, TRUE)
             /\ UNCHANGED <<z, bin, transit, Access, doubt, touched, Wants, unseen, delog, Proof, checks>>
GoOnline == ~net /\ net' = TRUE /\ UNCHANGED <<left, z, bin, transit, rec, out, Access, mine, mineOff, back, unseen, unheard, delog, Editors>>
StartsWith(records) ==
  /\ Spend /\ rec' = records /\ out' = NoOut /\ unheard' = Unheard /\ doubt' = "no" /\ checks' = 0
  /\ news' = ~IsLocal /\ late' = IF \E j \in A : rec'[j] = NoRec THEN 0 ELSE 2
  /\ touched' = [i \in A |-> FALSE] /\ undo' = [i \in A |-> No]
  /\ open' = [i \in A |-> No] /\ field' = [i \in A |-> FALSE]
  /\ disk' = IF TypesNew THEN rec' ELSE disk
  /\ UNCHANGED <<z, bin, transit, net, truth, bel, fresh, typed, mineOff, back, off, unseen, delog, Proof>>
Restart == StartsWith(IF Has("quit-without-flush") THEN disk ELSE rec) /\ UNCHANGED mine
\* The app ends with no event: the words that the disk does not have yet are lost.
Kill == /\ TypesNew /\ StartsWith(disk)
        /\ mine' = [i \in A |-> IF rec[i] = disk[i] THEN mine[i] ELSE No]

\* online-access.ts. What starts a read of the access in this model:
\* 1. A sync that lists another version of the group (follow). An administrator
\*    changes the role, or the user joins. The permission of the key is not in it.
\* 2. The sender, for a record that waits for the answer (Check).
\* 3. The user, on the page that gives the access (AllowEditing).
\* A local Zotero has only 2 and 3: no sync tells about its groups.
GroupChanges ==
  /\ Spend /\ GroupAt # {} /\ \E g \in Truths \ {truth} :
       /\ truth' = g
       /\ news' = CASE IsLocal -> FALSE
                    [] truth = "unreachable" -> ~Has("join-not-learned")
                    [] g = "unreachable" \/ {truth, g} = {"edit", "no-permission"} -> news
                    [] OTHER -> news \/ ~Has("role-not-learned")
  /\ fresh' = FALSE
  /\ UNCHANGED <<z, bin, transit, rec, out, net, bel, doubt, touched, late, Wants, unseen, unheard, delog, Proof, checks>>
Answered(g) == /\ bel' = g /\ fresh' = TRUE /\ touched' = [i \in A |-> FALSE]
               /\ out' = IF out = NoOut THEN NoOut ELSE [out EXCEPT !.old = TRUE]
Learn == /\ net /\ news /\ truth # "unreachable" /\ Answered(truth)
         /\ news' = FALSE /\ doubt' = "no" /\ checks' = 0
         /\ UNCHANGED <<z, bin, transit, rec, net, truth, late, left, Wants, unseen, unheard, delog, Proof>>
AllowEditing == /\ Spend /\ net /\ \E i \in A : TurnedDown(i)
                /\ truth' = IF truth = "no-permission" THEN "edit" ELSE truth
                /\ Answered(truth') /\ doubt' = "no" /\ checks' = 0
                /\ UNCHANGED <<z, bin, transit, rec, net, news, late, Wants, unseen, unheard, delog, Proof>>
UserReturns == /\ Spend /\ doubt # "no" /\ doubt' = "no" /\ checks' = 0
               /\ UNCHANGED <<z, bin, transit, rec, out, net, Access, touched, late, Wants, unseen, unheard, delog, Proof>>

-----------------------------------------------------------------------------
\* delivery.ts nextTodo: of those that are due, the one that did not move last
IsOpen(i) == \/ Word(i) = "open"
             \/ Has("reads-closed-group") /\ NextRequest(rec[i]) = "read"
Due(i) == NextRequest(rec[i]) # No /\ (~field[i] \/ Has("sends-open-draft")) /\ (IsOpen(i) \/ Word(i) = "unknown")
Picks(i) == /\ net /\ out = NoOut /\ Due(i) /\ (Still \/ Has("reads-at-once"))
            /\ \A j \in A \ {i} : Due(j) => IF Has("oldest-first") THEN i < j ELSE late = j
\* annotation-requests.ts reads a mark of a local Zotero before it changes or deletes it, and the read needs no right.
\* What Zotero does with the request, and says
Answer(i, rq) ==
  LET r == rec[i]
      gives == IF i \in GroupAt THEN truth ELSE "edit"
      readsFirst == IsLocal /\ HasCopy(r) /\ ~Has("writes-with-no-read")
      isAsRead == ~readsFirst \/ (z[i] = r.copy /\ bin[i] = r.bin)
      fits == IF HasCopy(r) THEN z[i] \notin Absent /\ (~r.stale \/ Has("sends-no-version")) /\ isAsRead
              ELSE z[i] \in Absent \/ Has("retries-with-new-key") \/ Has("sends-no-version")
  IN IF i \in Stuck /\ rq # "read" THEN "failed"
     ELSE IF readsFirst /\ rq # "read" /\ ~fits THEN "other-version"
     ELSE IF gives = "unreachable" \/ (gives # "edit" /\ rq # "read") THEN "forbidden"
     ELSE IF rq = "read" THEN (IF z[i] \in Absent \/ (bin[i] /\ Has("trash-reads-as-gone")) THEN "no-item" ELSE "item")
     ELSE IF ~fits THEN "other-version"
     ELSE IF rq = "save" THEN "item" ELSE "no-item"

\* sender.ts: what comes back after Zotero deleted it gets a new key, before its request.
NeedsNewKey(i) == /\ IsLocal /\ ~Has("restores-with-old-key")
                  /\ rec[i].copy = "unknown" /\ NextRequest(rec[i]) = "save"
NewKey(i) ==
  /\ Picks(i) /\ IsOpen(i) /\ NeedsNewKey(i)
  /\ rec' = [rec EXCEPT ![i].copy = "never"]
  /\ z' = [z EXCEPT ![i] = Gone] /\ bin' = [bin EXCEPT ![i] = FALSE]
  /\ delog' = [delog EXCEPT ![i] = FALSE] /\ touched' = [touched EXCEPT ![i] = FALSE]
  /\ twice' = (twice \/ ~Away(i))
  /\ UNCHANGED <<transit, out, net, Access, doubt, late, left, Wants, unseen, unheard, over, asked, checks>>

Written(i, text, writes) ==
  /\ z' = IF writes THEN [z EXCEPT ![i] = text] ELSE z
  /\ mine' = IF writes /\ text = mine[i] THEN [mine EXCEPT ![i] = No] ELSE mine
  /\ mineOff' = IF writes /\ text = mineOff[i] THEN [mineOff EXCEPT ![i] = No] ELSE mineOff
  /\ over' = (over \/ (writes /\ unseen[i]))
  /\ unseen' = [unseen EXCEPT ![i] = @ /\ ~writes]
  /\ delog' = [delog EXCEPT ![i] = @ \/ (IsLocal /\ writes /\ text = Gone)]

Send(i, fate) ==
  LET rq == NextRequest(rec[i])
      ans == IF fate = "failed" THEN "failed" ELSE Answer(i, rq)
      fits == rq # "read" /\ ans \in {"item", "no-item"}
      writes == fits /\ fate \notin {"request lost", "late"}
      item == IF ans # "item" THEN No ELSE IF rq = "read" \/ rec[i].to = No THEN z[i] ELSE rec[i].to
      text == IF rq = "delete" THEN Gone ELSE item
      binned == ans = "item" /\ bin[i] /\ (rq = "read" \/ ~rec[i].bin)
  IN
  /\ Picks(i) /\ IsOpen(i) /\ ~NeedsNewKey(i)
  /\ fate = "late" => IsLocal /\ fits /\ Still
  /\ fate = "failed" => i \in Stuck /\ rq = "read"
  /\ IF fate \in {"ok", "failed"} THEN UNCHANGED left ELSE Spend
  /\ Written(i, text, writes)
  /\ bin' = IF writes THEN [bin EXCEPT ![i] = binned] ELSE bin
  /\ transit' = IF fate = "late" THEN [i |-> i, item |-> text, over |-> z[i]] ELSE transit
  /\ rec' = IF rq = "read" THEN rec
            ELSE [rec EXCEPT ![i].dl = "open", ![i].req = IF rq = "save" THEN rec[i].to ELSE "delete",
                             ![i].stale = @ \/ (writes /\ HasCopy(rec[i]))]
  /\ out' = IF fate \in {"ok", "failed"}
            THEN [i |-> i, rq |-> rq, ans |-> ans, item |-> item, stale |-> FALSE, old |-> FALSE, bin |-> binned] ELSE NoOut
  /\ Turn(i, fate \notin {"ok", "failed"})
  /\ twice' = (twice \/ (writes /\ ~HasCopy(rec[i]) /\ z[i] \notin Absent))
  /\ unheard' = IF rq = "read" THEN unheard ELSE [unheard EXCEPT ![i] = fate # "ok"]
  /\ UNCHANGED <<net, Access, doubt, touched, undo, open, typed, back, off, asked, checks>>

Arrives ==
  LET i == transit.i IN
  /\ ~Still /\ transit' = NoTransit
  /\ LET writes == z[i] = transit.over IN
     /\ Written(i, transit.item, writes)
     /\ bin' = [bin EXCEPT ![i] = @ /\ ~writes]
     /\ rec' = [rec EXCEPT ![i].stale = @ \/ (writes /\ HasCopy(rec[i]))]
  /\ UNCHANGED <<out, net, Access, doubt, touched, late, left, undo, open, typed, back, off, asked, unheard, twice, checks>>

Receive ==
  LET i == out.i
      r == rec[i]
      next == CASE out.ans = "item" /\ out.rq = "read" -> Found(r, out.item, out.stale, out.bin)
                [] out.ans = "item" -> Saved(r, out.item, out.stale, out.bin)
                [] out.ans = "no-item" -> Missing(r)
                [] out.ans = "forbidden" /\ (out.rq # "read" \/ Has("refused-read-forgets"))
                     -> [r EXCEPT !.dl = "ready", !.req = No]
                [] out.ans = "other-version" /\ Has("never-reads-after-412") -> [r EXCEPT !.dl = "ready", !.req = No]
                [] out.ans = "other-version" /\ ~Has("rejected-is-evidence") -> [r EXCEPT !.dl = "rejected", !.req = No]
                [] OTHER -> r
      acts == r.w \in {"save", "delete"} /\ next # r
      \* A write with no answer: its own text is no news. And a new mark that Zotero does not
      \* have never came, or a computer deleted it since. Nobody can tell, so it is sent again.
      own == /\ unheard[i] /\ out.rq = "read" /\ ~out.stale
             /\ IF out.ans = "item" THEN r.req = out.item ELSE r.req = "delete" \/ ~HasCopy(r)
  IN
  /\ out # NoOut /\ out' = NoOut
  /\ IF acts THEN Put(i, next) ELSE rec' = rec
  /\ asked' = [asked EXCEPT ![i] = rec'[i].w = "gone" \/ (@ /\ rec'[i] # NoRec)]
  /\ unseen' = [unseen EXCEPT ![i] = @ /\ ~(acts /\ (Shows(i, next) \/ own))]
  /\ unheard' = [unheard EXCEPT ![i] = @ \/ (out.rq # "read" /\ out.ans = "failed")]
  /\ doubt' = IF out.ans = "forbidden" /\ ~out.old /\ ~Has("reads-closed-group")
               THEN "ask"
               ELSE IF i \in GroupAt /\ out.ans \in {"item", "no-item"} THEN "no" ELSE doubt
  /\ checks' = IF out.ans = "forbidden" THEN 0 ELSE checks
  /\ touched' = [touched EXCEPT ![i] = @ /\ rec'[i] # NoRec]
  /\ Turn(i, out.ans \in {"other-version", "failed", "forbidden"})
  /\ UNCHANGED <<z, bin, transit, net, Access, left, Wants, delog, over, twice>>

Check(fate) ==
  /\ \E i \in A : /\ Picks(i) /\ ~IsOpen(i) /\ rec' = rec
       /\ IF fate = "ok"
          THEN /\ UNCHANGED <<left, late>>
               /\ touched' = IF Has("checks-per-record") /\ bel = truth THEN [touched EXCEPT ![i] = FALSE]
                             ELSE [j \in A |-> FALSE]
               /\ bel' = truth /\ fresh' = TRUE
               /\ doubt' = IF bel # truth \/ doubt = "no" THEN "no" ELSE "refusing"
               /\ checks' = IF checks < 2 THEN checks + 1 ELSE 2
          ELSE Spend /\ Turn(i, TRUE) /\ UNCHANGED <<touched, bel, fresh, doubt, checks>>
  /\ UNCHANGED <<z, bin, transit, out, net, truth, news, Wants, unseen, unheard, delog, Proof>>

-----------------------------------------------------------------------------
Init ==
  /\ z \in [A -> {"base", Gone}] /\ \A i \in A \ Annotations : z[i] = Gone
  /\ bin = [i \in A |-> FALSE] /\ transit = NoTransit
  /\ rec = [i \in A |-> NoRec] /\ out = NoOut /\ net = TRUE
  /\ truth = "edit" /\ news = FALSE /\ bel = "edit" /\ fresh = TRUE
  /\ doubt = "no" /\ touched = [i \in A |-> FALSE] /\ late = 0
  /\ undo = [i \in A |-> No] /\ open = [i \in A |-> No] /\ typed = [i \in A |-> 0] /\ left = Budget
  /\ field = [i \in A |-> FALSE] /\ disk = [i \in A |-> NoRec]
  /\ mine = [i \in A |-> No] /\ mineOff = [i \in A |-> No] /\ back = [i \in A |-> FALSE]
  /\ off = [i \in A |-> FALSE] /\ asked = [i \in A |-> FALSE] /\ unseen = [i \in A |-> FALSE] /\ unheard = [i \in A |-> FALSE]
  /\ delog = [i \in A |-> FALSE] /\ over = FALSE /\ twice = FALSE /\ checks = 0

Gesture == \E i \in A : \/ Type(i) \/ TypeLate(i) \/ (~TypesNew /\ Create(i)) \/ Erase(i) \/ Undo(i) \/ KeepMine(i) \/ KeepZotero(i)
                        \/ Keep(i) \/ Discard(i) \/ TryAgain(i)
\* A write that comes late comes in less than a second. Only the user is as quick.
World == /\ Still
         /\ \/ \E i \in A : ComputerEdits(i) \/ ComputerBins(i) \/ ComputerDeletes(i)
            \/ Syncs \/ GoOffline \/ GroupChanges \/ AllowEditing \/ UserReturns
Sender == /\ \/ \E fate \in {"ok", "lost"} : Check(fate)
             \/ \E i \in A, fate \in {"ok", "failed", "request lost", "answer lost", "late"} : Send(i, fate)
             \/ \E i \in A : NewKey(i)
          /\ Stores
Answers == (GoOnline \/ Learn \/ Receive \/ Arrives) /\ Stores
Field == \/ \E i \in A : CreateInField(i) \/ CloseField(i)
         \/ Flush
\* Nothing more happens. The liveness rules tell where that is allowed.
Rest == left = 0 /\ UNCHANGED vars
Next == ((Gesture \/ World) /\ Stores) \/ Field \/ (Still /\ (Restart \/ Kill)) \/ Answers \/ Sender \/ Rest

\* The network comes back, the sender and the sync run, an answer comes or is lost.
Fair == /\ WF_vars(GoOnline /\ Stores) /\ WF_vars(Learn /\ Stores) /\ WF_vars(Sender)
        /\ WF_vars(Receive /\ Stores) /\ WF_vars(Arrives /\ Stores)
Spec == Init /\ [][Next]_vars /\ Fair

-----------------------------------------------------------------------------
(* The promises to the user *)
\* Words that I typed are in Zotero, or here, or I gave them up. A mark that I took back is too.
NothingGoesSilently ==
  \A i \in A : /\ mine[i] # No => rec[i].to = mine[i]
               /\ (back[i] /\ z[i] = Gone) => rec[i].w \in {"save", "gone"}
\* What I deleted goes from Zotero, or waits for it, or I took it back.
DeleteIsKept == \A i \in A : (off[i] /\ ~Away(i)) => rec[i].w = "delete"
\* The question "Deleted in Zotero" stays until I answer it.
QuestionStays == \A i \in A : asked[i] => rec[i].w \in {"gone", "delete"}
\* Zotero gets each annotation one time.
NoSecondAnnotation == ~twice
\* Nobody's newer text or delete goes before I saw it.
NobodyIsOverwritten == ~over
\* Zotero does not get a new mark while I still type in it.
NoHalfMark == \A i \in A : field[i] => z[i] \in Absent
\* One reason, one question to Zotero about the access.
OneCheck == checks <= 1
\* After an answer, "not allowed" is what my rights are.
AnswerIsTrue ==
  fresh => /\ bel = truth
           /\ \A i \in GroupAt : /\ Word(i) \in Closed => Word(i) = Refusal(truth)
                                 /\ truth = "edit" => Word(i) \notin Closed

Asks(i) == Question(rec[i]) \/ TurnedDown(i)
Settled(i) == rec[i] = NoRec \/ field[i]
\* Each annotation arrives, or I am asked, also while another one fails for ever.
EachSettlesOrAsks == \A i \in A \ Stuck : []<>(Settled(i) \/ Asks(i))
\* A lost answer is read when its library can be read, also with no right to edit. Not
\* while Zotero refuses what my rights allow: then it is read when the user returns.
LostIsRead == \A i \in A \ Stuck : []<>((i \in GroupAt /\ (truth = "unreachable" \/ doubt = "refusing")) \/ NextRequest(rec[i]) # "read")
\* What ZotLit knows follows my rights in each group that I can read. The permission
\* of the key is not in a sync: there Zotero refuses the first request.
ByKey == {"edit", "no-permission"}
RightsFollow == []<>(truth = "unreachable" \/ bel = truth \/ {bel, truth} = ByKey)

Text == Texts \cup {No}
TypeOK ==
  /\ z \in [A -> Texts \cup Absent] /\ bin \in [A -> BOOLEAN] /\ \A i \in A : bin[i] => IsLocal /\ z[i] \in Texts
  /\ transit.i \in {0} \cup A /\ {transit.item, transit.over} \subseteq Text \cup Absent
  /\ net \in BOOLEAN /\ truth \in Truths /\ bel \in Truths
  /\ news \in BOOLEAN /\ doubt \in {"no", "ask", "refusing"} /\ late \in {0} \cup A
  /\ touched \in [A -> BOOLEAN] /\ undo \in [A -> Text] /\ open \in [A -> Text] /\ typed \in [A -> 0 .. 2] /\ left \in 0 .. Budget
  /\ field \in [A -> BOOLEAN] /\ (~TypesNew => ~(\E i \in A : field[i] \/ disk[i] # NoRec))
  /\ mine \in [A -> Text] /\ mineOff \in [A -> Text] /\ back \in [A -> BOOLEAN] /\ off \in [A -> BOOLEAN]
  /\ asked \in [A -> BOOLEAN] /\ unseen \in [A -> BOOLEAN] /\ unheard \in [A -> BOOLEAN] /\ fresh \in BOOLEAN
  /\ delog \in [A -> BOOLEAN] /\ over \in BOOLEAN /\ twice \in BOOLEAN /\ checks \in 0 .. 2
  /\ \A i \in A :
       /\ rec[i].w \in {"none", "save", "delete", "gone"}
       /\ rec[i].before \in {No, "save", "gone"}
       /\ rec[i].copy \in Text \cup {"never", "unknown"}
       /\ {rec[i].seen, rec[i].to, rec[i].th, rec[i].saw, rec[i].dth} \subseteq Text
       /\ rec[i].dl \in {"ready", "open", "rejected"} /\ rec[i].req \in Text \cup {"delete"}
       /\ rec[i].stale \in BOOLEAN /\ rec[i].bin \in BOOLEAN
  /\ out.i \in {0} \cup A /\ out.rq \in {No, "read", "save", "delete"} /\ out.item \in Text
  /\ out.ans \in {No, "item", "no-item", "forbidden", "other-version", "failed"}
  /\ out.stale \in BOOLEAN /\ out.bin \in BOOLEAN /\ out.old \in BOOLEAN
=============================================================================
