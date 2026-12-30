---------------------------- MODULE ReaderShell ----------------------------
(* The shell of ZotLit Reader: what is open on the screen, and what each press,
   tap, key and outside event does to it. One state machine for each form: a
   phone, a phone on its side, a narrow pane, a wide pane.
   Code: packages/pdf-reader/src/core/shell. s is the ShellState with the same
   fields (host is hidesHostBars), and an action is the event of step() with the
   same name.
   One step is all that an event does before the browser gets control back. Two
   things come in a later task, so they are steps of their own: FormFollows and
   PassageFound.
   With Faults = {} the model is the design. Each fault is a broken variant.
   ASSUMED: a pane is on a tablet with a trackpad and a keyboard, so it does all
   that a desktop does, and touch. A window of a tablet that gets narrow is a
   phone to Obsidian, and a phone that unfolds is a tablet (Sizes = AllSizes).
   The skill verify-reader-shell-models tells what the model leaves out. *)
EXTENDS Naturals, FiniteSets

CONSTANTS
  Sizes,   \* what a device can have room for
  Faults,  \* the broken variants that are on
  Still    \* the outside facts that do not move in this config
AllFaults == {
  "tap-keeps-the-words",       \* small: a tap on the chosen words shuts their steps and keeps them chosen
  "opening-keeps-the-words",   \* what takes the place of the steps leaves the words chosen
  "press-while-writing",       \* a long press during the writing chooses words that get no steps
  "link-drops-the-words",      \* a link closes the card and does not save the typed words
  "landing-does-not-wait",     \* the passage of a link is found while the person types, and the paper goes there
  "answer-takes-the-place",    \* a late answer closes what is open
  "answer-ends-away",          \* a late answer hides the bars of Obsidian, also behind another tab
  "sync-at-once",              \* a mark that is deleted in Zotero goes during the writing
  "turn-hides-the-host-bars",  \* a turn with the bars of Obsidian out hides them again
  "away-is-a-dead-end",        \* phone: with the bars of Obsidian out, nothing brings the bar of the reader back
  "card-over-the-sheet",       \* small: a card opens and the list stays under it
  "field-over-card",           \* wide: a touch in the search field shows the results beside a card
  "list-over-others",          \* wide: a floating list opens over a tool, a card, Display or the search
  "words-beside-the-list",     \* wide: words get their steps beside a floating list
  "unpin-over-others",         \* wide: the list that is let loose floats over what is open
  "row-card-over-tool",        \* wide: a card from the menu of a row leaves the tool on
  "undo-without-close",        \* wide: a message with Undo has no Close
  "escape-skips-the-lines",    \* wide: Escape does not reach the toast and the line of a link
  "need-beside-others",        \* the line "needs you" shows beside a toast and a floating list
  "number-beside-pages",       \* wide: the page number stays beside the field for the page
  "tool-hides-the-number",     \* small: the page number goes while a tool is on
  "line-ignores-the-chip",     \* phone: the line shows Back while the chip beside the target shows it
  "form-does-not-wait",        \* another layout starts during the writing
  "form-ends-the-tool",        \* another layout ends the tool
  "form-forgets",              \* another layout loses the search, Display, the pages, the line and the message
  "chosen-before-tool",        \* wide to narrow: the card of a mark chosen in the list opens over a tool
  "closed-list-comes-back",    \* narrow to wide: a pinned list opens although the person closed it
  "pinned-list-floats",        \* wide: a pinned list with no room floats by itself
  "hidden-tab-is-narrow" }     \* behind another tab the width is 0, and that is read as "narrow"
AllFacts == {"need", "back", "tab", "outside", "size"}

AllSizes == {"phone", "side", "narrow", "tight", "roomy"}

ASSUME Sizes \subseteq AllSizes /\ Sizes \cap {"phone", "roomy"} # {}
ASSUME Faults \subseteq AllFaults
ASSUME Still \subseteq AllFacts

Has(f) == f \in Faults
Moves(f) == f \notin Still

VARIABLE s

FormOf(z) == IF z \in {"tight", "roomy"} THEN "wide" ELSE z

TypeOK ==
  /\ s \in [
       form    : {"phone", "side", "narrow", "wide"},           \* the layout that is on
       size    : AllSizes,                                      \* what there is room for; roomy: the list fits beside the paper
       bar     : {"full", "thin", "away"},                      \* small: the row of the bar; away: the bars of Obsidian are out
       surface : {"none", "strip", "card", "said", "toast"},    \* the steps of the chosen words, the card of a mark, a message at the words, a message at the edge
       undo    : BOOLEAN,                                       \* the message has Undo
       writing : BOOLEAN,                                       \* the cursor is in a field of the card
       unsaved : BOOLEAN,                                       \* words were typed there and are not saved
       panel   : {"none", "display", "pages", "search", "list"},\* list: the sheet of the small forms
       folded  : BOOLEAN,                                       \* the results of the search are folded
       tool    : {"off", "on", "panel"},                        \* panel: with its colors and sizes
       passage : {"none", "looking", "told"},                   \* the line of a link to a passage
       sidebar : {"closed", "docked", "floating"},              \* the list of the wide form
       pin     : BOOLEAN,                                       \* the list stands beside the paper when there is room
       kept    : BOOLEAN,                                       \* a pinned list is open, or waits for its room
       chosen  : BOOLEAN,                                       \* a mark is chosen in the list, with no card
       sel     : BOOLEAN,                                       \* words are chosen
       back    : {"none", "near", "far"},                       \* a link was followed: Back stands beside the target, or not
       need    : BOOLEAN,                                       \* something needs the person, and was not put off
       front   : BOOLEAN,                                       \* no other tab is over the reader
       host    : BOOLEAN ]                                      \* the bars of Obsidian are hidden
  /\ s.undo => s.surface \in {"said", "toast"}
  /\ s.writing => s.surface = "card"
  /\ s.folded => s.panel = "search"
  /\ s.kept => s.pin
  /\ s.sidebar = "docked" => s.kept /\ s.size = "roomy"
  /\ IF s.form = "wide" THEN s.bar = "full" /\ s.panel # "list"
     ELSE s.surface # "toast" /\ s.sidebar = "closed" /\ ~s.chosen

Start == IF "roomy" \in Sizes THEN "roomy" ELSE "phone"
Init == s = [form |-> FormOf(Start), size |-> Start,
             bar |-> "full", surface |-> "none", undo |-> FALSE, writing |-> FALSE, unsaved |-> FALSE,
             panel |-> "none", folded |-> FALSE, tool |-> "off", passage |-> "none", sidebar |-> "closed",
             pin |-> TRUE, kept |-> FALSE, chosen |-> FALSE, sel |-> FALSE, back |-> "none",
             need |-> FALSE, front |-> TRUE, host |-> Start = "phone"]

(***************************************************************************)
(* What is open                                                            *)
(***************************************************************************)
Small(x) == x.form # "wide"
Phone(x) == x.form \in {"phone", "side"}
If(c, t) == IF c THEN {t} ELSE {}

Things(x) == ({x.surface, x.panel} \ {"none"})
        \cup If(x.panel = "search" /\ ~x.folded, "results")
        \cup If(x.sidebar # "closed", "list")
        \cup If(x.tool # "off", "tool")
        \cup If(x.passage # "none", "passage")
\* A list beside the paper is a part of the room, and not a thing that is open over it.
Open(x) == Things(x) \ If(x.sidebar = "docked", "list")
AtRest(x) == Open(x) = {} /\ x.bar # "away"
Typing(x) == x.writing \/ x.panel = "pages" \/ "results" \in Things(x)
\* The size changed during the writing: the form follows before anything else happens.
Settled(x) == x.writing \/ FormOf(x.size) = x.form

(***************************************************************************)
(* What the reader sees at the edges                                       *)
(***************************************************************************)
NeedShown(x) ==
  /\ x.need /\ x.front
  /\ IF Has("need-beside-others") THEN Open(x) \subseteq {"toast", "list"} ELSE AtRest(x)
PagePlaces(x) ==
  If(x.panel = "pages", "field")
  \cup (IF Small(x)
        THEN If(AtRest(x) \/ (x.tool # "off" /\ ~Has("tool-hides-the-number")), "line")
        ELSE If(x.panel # "pages" \/ Has("number-beside-pages"), "card"))
\* With the arrows of Obsidian in sight the line has no Back.
BackPlaces(x) ==
  If(x.back = "near", "chip")
  \cup If(Phone(x) /\ AtRest(x) /\ (x.back = "far" \/ (x.back = "near" /\ Has("line-ignores-the-chip"))), "line")

(***************************************************************************)
(* What closes what                                                        *)
(***************************************************************************)
AtWords == {"strip", "card", "said"}
\* The wide form: what can stand beside what. A pair has no order, so the order of two presses never matters.
Together(a, b) ==
  \/ "passage" \in {a, b}                                                  \* the line of a link has a place of its own
  \/ "toast" \in {a, b} /\ {a, b} \cap AtWords = {}                        \* so has the toast, but there is one message at a time
  \/ "search" \in {a, b} /\ {a, b} \subseteq AtWords \cup {"search", "results"} \* the field stays over a card, and the results fold

\* What stands beside the words goes: the typed words are saved, and the chosen words are let go.
Close(x) == [x EXCEPT !.surface = "none", !.undo = FALSE, !.writing = FALSE, !.unsaved = FALSE, !.sel = FALSE]
\* A pinned list that floats for want of room goes on waiting for its room.
HideList(x) == [x EXCEPT !.sidebar = "closed", !.kept = @ /\ x.sidebar = "floating"]
Drop(x, out) ==
  LET y == IF x.surface \in out THEN Close(x) ELSE x
      z == IF "list" \in out THEN HideList(y) ELSE y
  IN [z EXCEPT !.panel = IF @ \in out THEN "none" ELSE @,
               !.folded = "search" \notin out /\ (@ \/ "results" \in out),
               !.tool = IF "tool" \in out THEN "off" ELSE @,
               !.passage = IF "passage" \in out THEN "none" ELSE @]
\* The small forms: the bar holds one thing. That goes, and the row of the reader is back.
Leave(x) == [Close(x) EXCEPT !.panel = "none", !.folded = FALSE, !.tool = "off", !.passage = "none",
                             !.bar = IF @ = "away" THEN "full" ELSE @,
                             !.host = IF x.bar = "away" THEN Phone(x) /\ x.front ELSE @]
Shut(x, t) == IF Small(x) THEN Leave(x) ELSE Drop(x, {t})
MakeRoom(x, t) ==
  LET y == IF Small(x) THEN Leave(x) ELSE Drop(x, {u \in Open(x) : ~Together(t, u)})
  IN IF Has("opening-keeps-the-words") THEN [y EXCEPT !.sel = x.sel] ELSE y

\* What lies over the paper of the wide form, or stands beside its words.
Over(x) == AtWords \cup {"toast", "display", "pages", "search"} \cup If(x.sidebar = "floating", "list")
Clear(x) == IF Small(x) THEN Leave(x) ELSE [Drop(x, Over(x)) EXCEPT !.chosen = FALSE]
\* The paper went to another place, so the way back of a link ends.
Moved(x) == [x EXCEPT !.back = "none", !.bar = IF @ = "thin" THEN "full" ELSE @]
Jump(x) == Moved(Clear(x))
\* A finger on the paper takes the chip with Back away.
Tapped(x) == [x EXCEPT !.back = IF @ = "near" THEN "far" ELSE @]

(***************************************************************************)
(* What opens                                                              *)
(***************************************************************************)
OpenCard(x) == [MakeRoom(x, "card") EXCEPT !.surface = "card", !.chosen = FALSE,
                  !.panel = IF x.panel = "list" /\ Has("card-over-the-sheet") THEN "list" ELSE @]
Say(x, at, undo) == [MakeRoom(x, at) EXCEPT !.surface = at, !.undo = undo]
Places(x) == IF Small(x) THEN {"said"} ELSE {"said", "toast"} \* wide: at the words when they are in sight
ShowResults(x) == [MakeRoom(x, "results") EXCEPT !.panel = "search", !.folded = FALSE]
Beside(x) == x.pin /\ x.size = "roomy"
ShowList(x) == [x EXCEPT !.sidebar = IF Beside(x) THEN "docked" ELSE "floating", !.kept = x.pin]

(***************************************************************************)
(* The form                                                                *)
(***************************************************************************)
\* The bar has one place, so of several things the first of this order has it.
ToSmall(x) ==
  LET b == [Close(x) EXCEPT !.form = FormOf(x.size), !.panel = "none", !.folded = FALSE, !.tool = "off",
                            !.passage = "none", !.sidebar = "closed", !.chosen = FALSE]
  IN CASE x.surface = "strip" -> [b EXCEPT !.surface = "strip", !.sel = x.sel]
       [] x.surface = "card" -> [b EXCEPT !.surface = "card"]
       [] x.chosen /\ x.tool # "off" /\ Has("chosen-before-tool") -> [b EXCEPT !.surface = "card", !.tool = "on"]
       [] x.tool # "off" -> [b EXCEPT !.tool = "on"]
       [] x.panel # "none" -> [b EXCEPT !.panel = x.panel, !.folded = x.folded]
       [] x.sidebar # "closed" -> [b EXCEPT !.panel = "list"]
       [] x.passage # "none" -> [b EXCEPT !.passage = x.passage]
       [] x.surface # "none" -> [b EXCEPT !.surface = "said", !.undo = x.undo]
       [] x.chosen -> [b EXCEPT !.surface = "card"]
       [] OTHER -> b
ToLarge(x) ==
  LET b == [x EXCEPT !.form = "wide", !.bar = "full", !.panel = IF @ = "list" THEN "none" ELSE @]
  IN IF \/ x.panel = "list"
        \/ Beside(x) /\ (x.kept \/ Has("closed-list-comes-back"))
     THEN ShowList(b) ELSE b
\* Only a phone can have the bars of Obsidian out.
Fit(x) == LET y == [x EXCEPT !.bar = IF @ = "away" /\ ~Phone(x) THEN "full" ELSE @]
          IN [y EXCEPT !.host = Phone(y) /\ y.front /\ (y.bar # "away" \/ Has("turn-hides-the-host-bars"))]
Switch(x) ==
  LET y == IF ~Has("form-forgets") THEN x
           ELSE Drop(x, {"said", "toast", "display", "pages", "search", "passage"})
      z == IF Has("form-ends-the-tool") THEN [y EXCEPT !.tool = "off"] ELSE y
  IN Fit(IF Small(z) THEN ToLarge(z) ELSE ToSmall(z))

\* A pinned list with no room goes, and comes back with the room.
Dock(x, z) ==
  LET y == [x EXCEPT !.size = z] IN
  CASE Small(x) -> y
    [] x.sidebar = "docked" -> IF z = "tight" /\ Has("pinned-list-floats") THEN ShowList(y)
                               ELSE [y EXCEPT !.sidebar = "closed"]
    [] z = "roomy" /\ x.kept -> ShowList(y)
    [] OTHER -> y
\* The small forms are one layout, so they change at once, also during the writing.
Sized(x, z) ==
  LET y == [Dock(x, z) EXCEPT !.bar = IF @ = "thin" THEN "full" ELSE @]
  IN CASE Small(x) /\ FormOf(z) # "wide" -> Fit([y EXCEPT !.form = FormOf(z)])
       [] FormOf(z) = x.form -> y
       [] x.writing /\ ~Has("form-does-not-wait") -> y
       [] OTHER -> Switch(y)

(***************************************************************************)
(* Escape and Android Back: one step of the ladder. x: nothing to do.      *)
(***************************************************************************)
Ladder == <<"strip", "card", "said", "toast", "tool", "display", "pages", "search", "passage", "list">>
Skipped == IF Has("escape-skips-the-lines") THEN {"toast", "passage"} ELSE {}
EscapeOf(x) ==
  LET steps == {i \in 1..10 : Ladder[i] \in Open(x) \ Skipped}
  IN CASE x.tool = "panel" -> [x EXCEPT !.tool = "on"]
       [] Small(x) -> IF Open(x) = {} THEN x ELSE Leave(x)
       [] steps # {} -> Drop(x, {Ladder[CHOOSE i \in steps : \A j \in steps : i <= j]})
       [] OTHER -> [x EXCEPT !.chosen = FALSE]

(***************************************************************************)
(* What the person does                                                    *)
(***************************************************************************)
Here == s.front /\ Settled(s) /\ ~(s.bar = "away" /\ Has("away-is-a-dead-end"))
\* The row of the bar is there at rest only. The buttons of the wide form are there always, and so are the keys while nobody types.
Offered == Here /\ (Small(s) => (AtRest(s) /\ s.bar = "full") \/ (~Phone(s) /\ ~Typing(s)))

PressSearch == Offered /\ s' = ShowResults(s)
OpenDisplay ==
  Offered /\ s' = IF s.panel = "display" THEN Shut(s, "display") ELSE [MakeRoom(s, "display") EXCEPT !.panel = "display"]
OpenPages == \* a press on the page number
  Here /\ PagePlaces(s) \cap {"line", "card"} # {} /\ s' = [MakeRoom(s, "pages") EXCEPT !.panel = "pages"]
PressTools == Offered /\ s.tool = "off" /\ s' = [MakeRoom(s, "tool") EXCEPT !.tool = "on"]
PressToolAgain == Here /\ s.tool # "off" /\ s' = [s EXCEPT !.tool = IF @ = "on" THEN "panel" ELSE "on"]
OpenList ==
  /\ Offered /\ "list" \notin Things(s)
  /\ s' = CASE Small(s) -> [MakeRoom(s, "list") EXCEPT !.panel = "list"]
            [] Beside(s) \/ Has("list-over-others") -> ShowList(s)
            [] OTHER -> ShowList(MakeRoom(s, "list"))
PressObsidian == Phone(s) /\ Offered /\ s' = [s EXCEPT !.bar = "away", !.host = FALSE]
PressReaderBar == Here /\ s.bar = "away" /\ s' = Leave(s)
TouchThinLine == Here /\ s.bar = "thin" /\ AtRest(s) /\ s' = [s EXCEPT !.bar = "full"]

\* ----- the paper. With a tool on, a finger on the paper works with the tool.
\* A tap that ends the writing closes the card, and opens nothing.
TapPaper ==
  /\ Here /\ s.tool = "off"
  /\ \E touch \in BOOLEAN : s' = Tapped(
       CASE s.writing -> Shut(s, "card")
         [] ~Small(s) -> [Drop(s, Over(s) \ {"search"}) EXCEPT !.chosen = FALSE]
         [] ~AtRest(s) -> Leave(s)
         [] touch /\ s.form # "side" -> [s EXCEPT !.bar = IF @ = "thin" THEN "full" ELSE "thin"]
         [] OTHER -> s)
TapMark == Here /\ s' = Tapped(IF s.writing THEN Shut(s, "card") ELSE OpenCard(s))
TapChosenWords ==
  Here /\ s.sel /\ s' = IF Small(s) /\ Has("tap-keeps-the-words") THEN [Leave(s) EXCEPT !.sel = TRUE] ELSE s
ChooseWords ==
  /\ Here /\ s.tool = "off"
  /\ IF s.writing THEN Has("press-while-writing") /\ s' = [s EXCEPT !.sel = TRUE]
     ELSE LET y == IF ~Small(s) /\ Has("words-beside-the-list") THEN Drop(s, Open(s) \ {"list"}) ELSE MakeRoom(s, "strip")
          IN s' = Tapped([y EXCEPT !.surface = "strip", !.sel = TRUE])
FollowLink == Moves("back") /\ Here /\ s.tool = "off" /\ ~s.writing /\ s' = [Jump(s) EXCEPT !.back = "near"]
TargetLeaves == s.front /\ s.back = "near" /\ s' = [s EXCEPT !.back = "far"]
TargetReturns == s.front /\ s.back = "far" /\ s' = [s EXCEPT !.back = "near"]
\* Reading on closes only what sits in the bar.
ReadDown ==
  /\ Here /\ Small(s)
  /\ \E touch \in BOOLEAN :
       s' = CASE s.surface = "said" \/ (s.surface = "card" /\ ~s.writing) \/ s.bar = "away" -> Leave(s)
              [] AtRest(s) /\ touch /\ s.form # "side" -> [s EXCEPT !.bar = "thin"]
              [] OTHER -> s
ReadUp ==
  /\ Here /\ Small(s)
  /\ s' = CASE s.surface = "said" \/ (s.surface = "card" /\ ~s.writing) -> Leave(s)
            [] AtRest(s) -> [s EXCEPT !.bar = "full"]
            [] OTHER -> s

\* ----- the words that are chosen
PickColor == Here /\ s.surface = "strip" /\ s' = IF Small(s) THEN OpenCard(s) ELSE Close(s)
CommentOnWords == Here /\ s.surface = "strip" /\ s' = [OpenCard(s) EXCEPT !.writing = TRUE]
CopyWords == Here /\ s.surface = "strip" /\ s' = Say(s, "said", FALSE)
CloseStrip == Here /\ s.surface = "strip" /\ s' = Shut(s, "strip")

\* ----- the card
StartWriting == Here /\ s.surface = "card" /\ ~s.writing /\ s' = [s EXCEPT !.writing = TRUE]
TypeWords == Here /\ s.writing /\ s' = [s EXCEPT !.unsaved = TRUE]
EndWriting == Here /\ s.writing /\ s' = [s EXCEPT !.writing = FALSE, !.unsaved = FALSE] \* the card stays
CloseCard == Here /\ s.surface = "card" /\ s' = Shut(s, "card")
DeleteMark == Here /\ s.surface = "card" /\ ~s.writing /\ \E at \in Places(s) : s' = Say(s, at, TRUE)

\* ----- the message
CloseMessage ==
  Here /\ s.surface \in {"said", "toast"} /\ (Small(s) \/ ~Has("undo-without-close")) /\ s' = Shut(s, s.surface)
PressUndo == Here /\ s.undo /\ s' = Shut(s, s.surface)

\* ----- the tool
CloseTool == Here /\ s.tool # "off" /\ s' = Shut(s, "tool")
DrawOnPaper == Here /\ s.tool = "panel" /\ s' = [s EXCEPT !.tool = "on"]
PlaceNote == Here /\ s.tool # "off" /\ s' = [OpenCard(s) EXCEPT !.writing = TRUE]

\* ----- the panels
ClosePanel == Here /\ s.panel \in {"display", "pages", "search"} /\ s' = Shut(s, s.panel)
UseResult == \* a result of the search, or a page
  /\ Here /\ s.panel \in {"search", "pages"}
  /\ s' = Moved(IF s.panel = "search" THEN [s EXCEPT !.folded = TRUE] ELSE Shut(s, "pages"))
TouchSearchField ==
  Here /\ s.folded /\ s' = IF Has("field-over-card") THEN [s EXCEPT !.folded = FALSE] ELSE ShowResults(s)
GoFromList == Here /\ "list" \in Things(s) /\ ~s.writing /\ s' = Jump(s) \* a page, a heading
ChooseRow == \* the mark of a row
  Here /\ "list" \in Things(s) /\ ~s.writing /\ s' = IF Small(s) THEN OpenCard(Jump(s)) ELSE [Jump(s) EXCEPT !.chosen = TRUE]
CardFromRow == \* the menu of a row
  /\ Here /\ s.sidebar # "closed" /\ ~s.writing
  /\ s' = [OpenCard(s) EXCEPT !.tool = IF Has("row-card-over-tool") THEN s.tool ELSE @]
CloseList == Here /\ "list" \in Things(s) /\ s' = Shut(s, "list")
PinList == Here /\ s.sidebar = "floating" /\ s.size = "roomy" /\ s' = ShowList([s EXCEPT !.pin = TRUE])
UnpinList ==
  /\ Here /\ s.sidebar = "docked"
  /\ s' = ShowList([IF Has("unpin-over-others") THEN s ELSE MakeRoom(s, "list") EXCEPT !.pin = FALSE])
ClosePassage == Here /\ s.passage # "none" /\ s' = Shut(s, "passage")

GoBack == \* the chip, the line, the arrow of Obsidian, Android Back at rest
  Here /\ s.back # "none" /\ ~Typing(s) /\ (~Phone(s) \/ BackPlaces(s) # {}) /\ s' = Jump(s)
Escape == Here /\ s' = EscapeOf(s)

(***************************************************************************)
(* The room, the tab, what comes from outside, and the clock               *)
(***************************************************************************)
Resize == Moves("size") /\ \E z \in Sizes \ {s.size} : s' = Sized(s, z)
FormFollows == ~Settled(s) /\ s' = Switch(s)
GoBehind == \* the writing ends as for each press on another part of the window, and the card stays
  /\ Moves("tab") /\ s.front
  /\ s' = LET y == [s EXCEPT !.front = FALSE, !.host = FALSE, !.writing = FALSE, !.unsaved = FALSE]
          IN IF Has("hidden-tab-is-narrow") THEN Sized(y, "narrow") ELSE y
ComeBack == ~s.front /\ s' = [s EXCEPT !.front = TRUE, !.host = Phone(s) /\ s.bar # "away"]

\* Nobody pressed these now, so they wait: an answer until nothing is open, a passage that was found until
\* nobody types, a mark that was deleted in Zotero until the writing in its card ends.
LateAnswer ==
  /\ Moves("outside")
  /\ \/ Here /\ AtRest(s)
     \/ Here /\ s.bar # "away" /\ ~s.writing /\ Has("answer-takes-the-place")
     \/ s.bar = "away" /\ Has("answer-ends-away")
  /\ \E at \in Places(s) :
       s' = LET y == Say(s, at, FALSE) IN IF Has("answer-ends-away") THEN [y EXCEPT !.host = Phone(s)] ELSE y
PassageFound == \* told: the line tells what is not as the link says
  /\ Moves("outside") /\ Here /\ s.passage = "looking" /\ (~Typing(s) \/ Has("landing-does-not-wait"))
  /\ \E told \in BOOLEAN : s' = [Jump(s) EXCEPT !.passage = IF told THEN "told" ELSE "none"]
PassageMissing == Moves("outside") /\ Here /\ s.passage = "looking" /\ s' = [s EXCEPT !.passage = "told"]
MarkGoes ==
  Moves("outside") /\ s.surface = "card" /\ (~s.writing \/ Has("sync-at-once")) /\ s' = Shut(s, "card")

\* The person pressed the link, in a note or in another app. So it does not wait: it ends the writing and saves the words.
LinkArrives ==
  /\ Moves("outside")
  /\ s' = [Clear(s) EXCEPT !.passage = "looking", !.unsaved = s.unsaved /\ Has("link-drops-the-words")]
MessageEnds == s.surface \in {"said", "toast"} /\ ~s.undo /\ s' = Shut(s, s.surface)
NeedComes == Moves("need") /\ ~s.need /\ s' = [s EXCEPT !.need = TRUE]
NeedGoes == s.need /\ s' = [s EXCEPT !.need = FALSE] \* done, or put off with its Close

Next ==
  \/ PressSearch \/ OpenDisplay \/ OpenPages \/ PressTools \/ PressToolAgain \/ OpenList
  \/ PressObsidian \/ PressReaderBar \/ TouchThinLine
  \/ TapPaper \/ TapMark \/ TapChosenWords \/ ChooseWords \/ FollowLink \/ TargetLeaves \/ TargetReturns
  \/ ReadDown \/ ReadUp
  \/ PickColor \/ CommentOnWords \/ CopyWords \/ CloseStrip
  \/ StartWriting \/ TypeWords \/ EndWriting \/ CloseCard \/ DeleteMark \/ CloseMessage \/ PressUndo
  \/ CloseTool \/ DrawOnPaper \/ PlaceNote
  \/ ClosePanel \/ UseResult \/ TouchSearchField \/ GoFromList \/ ChooseRow \/ CardFromRow
  \/ CloseList \/ PinList \/ UnpinList \/ ClosePassage \/ GoBack \/ Escape
  \/ Resize \/ FormFollows \/ GoBehind \/ ComeBack
  \/ LateAnswer \/ PassageFound \/ PassageMissing \/ MarkGoes \/ LinkArrives \/ MessageEnds
  \/ NeedComes \/ NeedGoes

Spec == Init /\ [][Next]_s

(***************************************************************************)
(* The rules. Each one is a promise to the reader.                         *)
(***************************************************************************)
\* Phone and narrow: the bar holds one thing.
OneThingInTheBar ==
  Small(s) => Cardinality((Things(s) \ {"results"}) \cup If(s.bar = "away", "away")) <= 1

\* Wide: Display, the field for the page, a tool and a floating list stand alone, apart from the toast and
\* the line of a link. The results of the search never stand beside a card, words or a message at the words.
WideCombinations ==
  ~Small(s) =>
    /\ Open(s) \cap {"display", "pages", "tool", "list"} # {} => Cardinality(Open(s) \ {"toast", "passage"}) = 1
    /\ "results" \in Open(s) => Open(s) \cap AtWords = {}

\* Each thing that is open has a button that closes it. A message with no Undo goes by itself. Principle 14.
EachHasAnExit ==
  Here => \A t \in Open(s) \ {"results"} :
    CASE t = "strip" -> ENABLED CloseStrip
      [] t = "card" -> ENABLED CloseCard
      [] t \in {"said", "toast"} -> ENABLED CloseMessage \/ ~s.undo
      [] t \in {"display", "pages", "search"} -> ENABLED ClosePanel
      [] t = "list" -> ENABLED CloseList
      [] t = "tool" -> ENABLED CloseTool
      [] t = "passage" -> ENABLED ClosePassage

\* Escape again and again ends at the paper.
RECURSIVE EscapeTimes(_, _)
EscapeTimes(x, n) == IF n = 0 THEN x ELSE EscapeTimes(EscapeOf(x), n - 1)
EscapeReachesRest == Here => Open(EscapeTimes(s, 10)) = {}

\* Words that are chosen have their steps on the screen. Principles 1 and 14.
ChosenWordsHaveSteps == s.sel => s.surface = "strip"
\* Typed words are saved before their field goes. Principle 20.
TypedWordsAreSaved == s.unsaved => s.writing

OnePageNumber == Cardinality(PagePlaces(s)) <= 1 \* principle 15
\* The page number is on the screen. The bar of a small form shows it at rest and beside a tool. Principle 16.
PageNumberStays ==
  s.front /\ (Small(s) => s.bar # "away" /\ Open(s) \subseteq {"tool"}) => PagePlaces(s) # {}
OneBack == Cardinality(BackPlaces(s)) <= 1 \* principle 9
HostBarsComeBack == s.host = (Phone(s) /\ s.front /\ s.bar # "away") \* principle 26
NeedLineIsQuiet == NeedShown(s) => Open(s) = {} \* principle 19

FormStep == Resize \/ FormFollows
UnaskedStep == LateAnswer \/ PassageFound \/ PassageMissing \/ MarkGoes \/ NeedComes \/ NeedGoes

\* Nothing that the person did not ask for takes the field in which the person writes. A link that the person
\* pressed can, and TypedWordsAreSaved holds then. Principle 20.
NothingTakesTheField ==
  [][(FormStep \/ UnaskedStep) /\ s.writing => s'.writing /\ s'.surface = s.surface]_s
\* The same for the fields of the search and of the page number.
NothingTakesTheQuery ==
  [][UnaskedStep /\ Typing(s) /\ ~s.writing => Typing(s') /\ s'.panel = s.panel]_s
\* An answer that comes late closes nothing, and leaves the bars of Obsidian where they are.
AnswerClosesNothing == [][LateAnswer => Open(s) = {} /\ s'.bar = s.bar]_s

\* Another form keeps the chosen words and the tool.
FormKeepsTheWork ==
  [][ FormStep => /\ s.surface = "strip" => s'.surface = "strip" /\ s'.sel
                  /\ s.tool # "off" => s'.tool # "off" ]_s

\* Another form keeps what is open. The bar has one place, so of several things it keeps the first.
Order == <<"card", "search", "display", "pages", "list", "passage", "said", "toast">>
First(x) ==
  LET open == {i \in 1..8 : Order[i] \in Open(x)}
  IN IF Open(x) \cap {"strip", "tool"} # {} \/ open = {} THEN "none"
     ELSE Order[CHOOSE i \in open : \A j \in open : i <= j]
FormKeepsWhatIsOpen ==
  [][ FormStep => \/ First(s) \in Things(s') \cup {"none"}
                  \/ First(s) = "toast" /\ s'.surface = "said" ]_s

\* Another form opens no list by itself, but the pinned one that waited for its room. Principle 17.
ClosedStaysClosed ==
  [][ FormStep /\ "list" \notin Things(s) /\ "list" \in Things(s') => s.kept /\ s'.sidebar = "docked" ]_s
\* A list floats over the paper only when the person opened it there. Principle 17.
ListFloatsOnRequest ==
  [][ FormStep /\ s'.sidebar = "floating" => s.sidebar = "floating" \/ s.panel = "list" ]_s

\* Another tab in front changes nothing that is open.
TabKeepsWhatIsOpen == [][GoBehind => Things(s) = Things(s')]_s
=============================================================================
