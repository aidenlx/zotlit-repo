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
   that a desktop does, and touch. Obsidian counts a window of a tablet under
   600 px as a phone, and an Android phone that unfolds as a tablet, so a size
   can follow each other size (Sizes = AllSizes). A foldable iPhone stays a phone.
   The skill verify-reader-shell-models tells what the model leaves out. *)
EXTENDS Naturals, FiniteSets

CONSTANTS
  Sizes,   \* what a device can have room for
  Faults   \* the broken variants that are on
AllFaults == {
  "control-taps-paper",
  "tap-keeps-the-words",       \* small: a tap on the chosen words shuts their steps and keeps them chosen
  "opening-keeps-the-words",   \* what takes the place of the steps leaves the words chosen
  "press-while-writing",       \* a long press during the writing chooses words that get no steps
  "link-drops-the-words",      \* a link closes the card and does not save the typed words
  "landing-does-not-wait",     \* the passage of a link is found while the person types, and the paper goes there
  "answer-takes-the-place",    \* a late answer closes what is open
  "answer-ends-away",          \* a late answer hides the bars of Obsidian, also behind another tab
  "sync-at-once",              \* a mark that is deleted in Zotero goes during the writing
  "owner-waits",               \* what an extension drew stays behind another tab and during the writing, although the extension went
  "words-wait",                \* the steps of the chosen words stay behind another tab, although the words went
  "tool-takes-the-rest",       \* wide: a tool whose owner puts it down closes what stands beside it too
  "turn-hides-the-host-bars",  \* a turn with the bars of Obsidian out hides them again
  "away-is-a-dead-end",        \* phone: with the bars of Obsidian out, the person can do nothing
  "no-way-to-the-bar",         \* phone: with the bars of Obsidian out, no button brings the bar of the reader back
  "arrow-does-not-count",      \* an arrow of Obsidian moves the paper, and the reader still offers Back
  "arrow-hides-the-host-bars", \* phone: an arrow of Obsidian hides the bar that it is in
  "arrow-pulls-back",          \* a passage is still looked for after an arrow of Obsidian moved the paper, and takes the person away
  "history-closes-the-search", \* Back, and an arrow of Obsidian, close the search
  "page-link-keeps-the-search", \* a link to a page leaves the search open over the place of the link
  "arrow-waits",               \* the reader takes no notice of an arrow of Obsidian during the writing
  "back-at-rest-only",         \* Back beside its target does nothing while something is open
  "used-back-stays",           \* Back stays after it was used
  "line-forgets-back",         \* phone: the line shows no Back when the target is out of sight
  "landing-shows-back",        \* a passage from a note gets Back, as a link in the text
  "landing-pulls-back",        \* a passage is still looked for after the person went elsewhere, and takes them away
  "link-waits",                \* a link that the person pressed waits for the end of the writing
  "scroll-ends-the-writing",   \* small: scrolling closes the card in which the person writes
  "form-loses-undo",           \* another layout keeps the message and loses its Undo
  "escape-closes-all",         \* wide: one Escape closes all that is open
  "escape-skips-the-panel",    \* Escape ends the tool while its colors and sizes are open
  "jump-hides-the-list",       \* wide: a jump closes the list beside the paper
  "jump-ends-the-wish",        \* a pinned list does not come back with the room after a jump from it
  "closed-list-waits",         \* wide: a list that the person closed comes back with the room
  "closed-sheet-waits",        \* small: the same for the sheet
  "sheet-is-no-wish",          \* small: the sheet that the person opened is no wish for the list, so a jump from it leaves none
  "hidden-list-stays-away",    \* wide: a list that went for want of room does not come back with the room
  "need-is-not-told",          \* the line "needs you" never shows
  "coming-back-closes",        \* the tab in front again closes what was open
  "tools-in-the-list",         \* small: the tools are in the list, and not in the bar
  "search-at-rest-only",       \* phone: no search from the chosen words and from the line of a link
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

AllSizes == {"phone", "side", "narrow", "tight", "roomy"}

ASSUME Sizes \subseteq AllSizes /\ Sizes \cap {"phone", "roomy"} # {}
ASSUME Faults \subseteq AllFaults

Has(f) == f \in Faults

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
       kept    : BOOLEAN,                                       \* the pinned list is open, or went for want of room or for a jump and comes back with the room
       chosen  : BOOLEAN,                                       \* a mark is chosen in the list, with no card
       sel     : BOOLEAN,                                       \* words are chosen
       back    : {"none", "near", "far", "host"},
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
  /\ x.need /\ x.front /\ ~Has("need-is-not-told")
  /\ IF Has("need-beside-others") THEN Open(x) \subseteq {"toast", "list"} ELSE AtRest(x)
PagePlaces(x) ==
  If(x.panel = "pages", "field")
  \cup (IF Small(x)
        THEN If(AtRest(x) \/ (x.tool # "off" /\ ~Has("tool-hides-the-number")), "line")
        ELSE If(x.panel # "pages" \/ Has("number-beside-pages"), "card"))
\* With the arrows of Obsidian in sight the line has no Back.
BackPlaces(x) ==
  If(x.back = "near", "chip")
  \cup If(AtRest(x) /\ ((x.back = "far" /\ ~Has("line-forgets-back")) \/ (x.back = "near" /\ Has("line-ignores-the-chip"))), "line")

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
\* A list that another size hid (Dock) or that a jump closed (Clear) comes back. Whatever else closes it ends the wish for it.
HideList(x) == [x EXCEPT !.sidebar = "closed", !.kept = @ /\ x.sidebar = "floating" /\ Has("closed-list-waits")]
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
                             !.kept = @ /\ (x.panel # "list" \/ Has("closed-sheet-waits")),
                             !.host = IF x.bar = "away" THEN Phone(x) /\ x.front ELSE @]
Shut(x, t) == IF Small(x) THEN Leave(x) ELSE Drop(x, {t})
MakeRoom(x, t) ==
  LET y == IF Small(x) THEN Leave(x) ELSE Drop(x, {u \in Open(x) : ~Together(t, u)})
  IN IF Has("opening-keeps-the-words") THEN [y EXCEPT !.sel = x.sel] ELSE y

\* What lies over the paper of the wide form, or stands beside its words.
Over(x) == AtWords \cup {"toast", "display", "pages", "search"} \cup If(x.sidebar = "floating", "list")
\* It gives way to another place of the paper.
Clear(x) ==
  LET y == IF Small(x) THEN Leave(x)
           ELSE [Drop(x, Over(x) \cup If(Has("jump-hides-the-list"), "list")) EXCEPT !.chosen = FALSE]
  IN IF Has("jump-ends-the-wish") THEN y ELSE [y EXCEPT !.kept = x.kept]
\* The paper went to another place, so the way back of a link ends, and a passage is not looked for any more.
Moved(x) == [x EXCEPT !.back = "none", !.bar = IF @ = "thin" THEN "full" ELSE @,
                      !.passage = IF @ = "looking" /\ ~Has("landing-pulls-back") THEN "none" ELSE @]
Jump(x) == Moved(Clear(x))
\* A step in the history of the tab, by the reader or by Obsidian, leaves the bars of Obsidian where they are, and the search.
Elsewhere(x) ==
  CASE x.bar = "away" -> Moved(x)
    [] x.panel # "search" \/ Has("history-closes-the-search") -> Jump(x)
    [] Small(x) -> Moved(x)
    [] OTHER -> Moved([Drop(x, Over(x) \ {"search"}) EXCEPT !.chosen = FALSE, !.kept = x.kept])
\* A finger on the paper takes the chip with Back away.
Tapped(x) == [x EXCEPT !.back = "none"]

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
       [] x.surface # "none" -> [b EXCEPT !.surface = "said", !.undo = x.undo /\ ~Has("form-loses-undo")]
       [] x.chosen -> [b EXCEPT !.surface = "card"]
       [] OTHER -> b
ToLarge(x) ==
  LET b == [x EXCEPT !.form = "wide", !.bar = "full", !.panel = IF @ = "list" THEN "none" ELSE @]
  IN IF \/ x.panel = "list"
        \/ Beside(x) /\ ((x.kept /\ ~Has("hidden-list-stays-away")) \/ Has("closed-list-comes-back"))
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
    [] z = "roomy" /\ x.kept /\ ~Has("hidden-list-stays-away") -> ShowList(y)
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
  IN CASE x.tool = "panel" /\ ~Has("escape-skips-the-panel") -> [x EXCEPT !.tool = "on"]
       [] Small(x) -> IF Open(x) = {} THEN x ELSE Leave(x)
       [] steps # {} /\ Has("escape-closes-all") -> Drop(x, Open(x))
       [] steps # {} -> Drop(x, {Ladder[CHOOSE i \in steps : \A j \in steps : i <= j]})
       [] OTHER -> [x EXCEPT !.chosen = FALSE]

(***************************************************************************)
(* What the person does                                                    *)
(***************************************************************************)
Here == s.front /\ Settled(s) /\ ~(s.bar = "away" /\ Has("away-is-a-dead-end"))
\* The row of the bar is there at rest only. The buttons of the wide form are there always, and so are the keys while nobody types.
Offered == Here /\ (Small(s) => (AtRest(s) /\ s.bar = "full") \/ (~Phone(s) /\ ~Typing(s)))

PressSearch == \* also from the chosen words, and from the line of a passage that is not there
  /\ \/ Offered
     \/ Here /\ (s.surface = "strip" \/ s.passage = "told") /\ ~Has("search-at-rest-only")
  /\ s' = ShowResults(s)
OpenDisplay ==
  Offered /\ s' = IF s.panel = "display" THEN Shut(s, "display") ELSE [MakeRoom(s, "display") EXCEPT !.panel = "display"]
OpenPages == \* a press on the page number
  Here /\ PagePlaces(s) \cap {"line", "card"} # {} /\ s' = [MakeRoom(s, "pages") EXCEPT !.panel = "pages"]
PressTools ==
  /\ Offered /\ s.tool = "off" /\ (Has("tools-in-the-list") /\ Small(s) => s.panel = "list")
  /\ s' = [MakeRoom(s, "tool") EXCEPT !.tool = "on"]
PressToolAgain == Here /\ s.tool # "off" /\ s' = [s EXCEPT !.tool = IF @ = "on" THEN "panel" ELSE "on"]
OpenList ==
  /\ Offered /\ "list" \notin Things(s)
  /\ s' = CASE Small(s) -> [MakeRoom(s, "list") EXCEPT !.panel = "list", !.kept = IF Has("sheet-is-no-wish") THEN @ ELSE s.pin]
            [] Beside(s) \/ Has("list-over-others") -> ShowList(s)
            [] OTHER -> ShowList(MakeRoom(s, "list"))
PressObsidian == Phone(s) /\ Offered /\ s' = [s EXCEPT !.bar = "away", !.host = FALSE]
PressReaderBar == Here /\ s.bar = "away" /\ ~Has("no-way-to-the-bar") /\ s' = Leave(s)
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
TapControl == Here /\ IF Has("control-taps-paper") /\ s.bar = "thin" THEN TapPaper ELSE UNCHANGED s
TapMark == Here /\ s' = IF s.writing THEN Shut(s, "card") ELSE OpenCard(s)
TapChosenWords ==
  Here /\ s.sel /\ s' = IF Small(s) /\ Has("tap-keeps-the-words") THEN [Leave(s) EXCEPT !.sel = TRUE] ELSE s
ChooseWords ==
  /\ Here /\ s.tool = "off"
  /\ IF s.writing THEN Has("press-while-writing") /\ s' = [s EXCEPT !.sel = TRUE]
     ELSE LET y == IF ~Small(s) /\ Has("words-beside-the-list") THEN Drop(s, Open(s) \ {"list"}) ELSE MakeRoom(s, "strip")
          IN s' = Tapped([y EXCEPT !.surface = "strip", !.sel = TRUE])
FollowLink == Here /\ s.tool = "off" /\ ~s.writing /\ s' = [Jump(s) EXCEPT !.back = "near"]
TargetLeaves == s.front /\ s.back # "none" /\ \E at \in {"far", "host"} : s' = [s EXCEPT !.back = at]
TargetReturns == s.front /\ s.back \in {"far", "host"} /\ s' = [s EXCEPT !.back = "near"]
\* Reading on closes only what sits in the bar.
ReadDown ==
  /\ Here /\ Small(s)
  /\ \E touch \in BOOLEAN :
       s' = CASE s.surface = "said" \/ (s.surface = "card" /\ (~s.writing \/ Has("scroll-ends-the-writing"))) \/ s.bar = "away" -> Leave(s)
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

GoBack == \* a press on the Back of the reader
  /\ Here /\ BackPlaces(s) # {} /\ (Has("back-at-rest-only") => AtRest(s))
  /\ s' = [Elsewhere(s) EXCEPT !.back = IF Has("used-back-stays") THEN s.back ELSE @]
Escape == Here /\ s' = EscapeOf(s)

(***************************************************************************)
(* The room, the tab, what comes from outside, and the clock               *)
(***************************************************************************)
Resize == \E z \in Sizes \ {s.size} : s' = Sized(s, z)
FormFollows == ~Settled(s) /\ s' = Switch(s)
GoBehind == \* the writing ends as for each press on another part of the window, and the card stays
  /\ s.front
  /\ s' = LET y == [s EXCEPT !.front = FALSE, !.host = FALSE, !.writing = FALSE, !.unsaved = FALSE]
          IN IF Has("hidden-tab-is-narrow") THEN Sized(y, "narrow") ELSE y
ComeBack ==
  /\ ~s.front
  /\ s' = [IF Has("coming-back-closes") THEN Clear(s) ELSE s EXCEPT
           !.front = TRUE, !.host = Phone(s), !.bar = IF @ = "away" THEN "full" ELSE @]

\* Obsidian went back or forward in the history of the tab: its arrows, their keys, a swipe from the edge, Android Back.
\* The paper is there already, so this is never refused.
HostMoved ==
  /\ s.writing => ~Has("arrow-waits")
  /\ LET y == IF Has("arrow-hides-the-host-bars") /\ s.bar = "away" THEN Jump(s) ELSE Elsewhere(s)
     IN s' = [y EXCEPT !.back = IF Has("arrow-does-not-count") THEN s.back ELSE @,
                       !.passage = IF Has("arrow-pulls-back") THEN s.passage ELSE @]

\* Nobody pressed these now, so they wait: an answer until nothing is open, a passage that was found until
\* nobody types, a mark that was deleted in Zotero until the writing in its card ends.
LateAnswer ==
  /\ \/ Here /\ AtRest(s)
     \/ Here /\ s.bar # "away" /\ ~s.writing /\ Has("answer-takes-the-place")
     \/ s.bar = "away" /\ Has("answer-ends-away")
  /\ \E at \in Places(s) :
       s' = LET y == Say(s, at, FALSE) IN IF Has("answer-ends-away") THEN [y EXCEPT !.host = Phone(s)] ELSE y
PassageFound == \* told: the line tells what is not as the link says
  /\ Here /\ s.passage = "looking" /\ (~Typing(s) \/ Has("landing-does-not-wait"))
  /\ \E told \in BOOLEAN : s' = [Jump(s) EXCEPT !.passage = IF told THEN "told" ELSE "none",
                                                 !.back = IF Has("landing-shows-back") THEN "near" ELSE @]
PassageMissing == Here /\ s.passage = "looking" /\ s' = [s EXCEPT !.passage = "told"]
MarkGoes ==
  s.surface = "card" /\ (~s.writing \/ Has("sync-at-once")) /\ s' = Shut(s, "card")

\* The reader has nothing left to draw here, so these never wait. ToolGoes also comes when the owner puts the tool down.
OwnerWaits == Has("owner-waits") /\ (~Here \/ s.writing)
ToolGoes ==
  s.tool # "off" /\ ~OwnerWaits /\ s' = IF Has("tool-takes-the-rest") THEN Drop(s, Open(s)) ELSE Shut(s, "tool")
CardGoes == s.surface = "card" /\ ~OwnerWaits /\ s' = Shut(s, "card")
MessageGoes == s.surface \in {"said", "toast"} /\ ~OwnerWaits /\ s' = Shut(s, s.surface)
\* The chosen words went already: another file came in place of the PDF, a plugin took them for its mark, or the person began to choose others.
WordsGo == s.surface = "strip" /\ (Has("words-wait") => Here) /\ s' = Shut(s, "strip")

\* The person pressed the link, in a note or in another app. So it does not wait: it ends the writing and saves the words.
LinkArrives ==
  /\ ~s.writing \/ ~Has("link-waits")
  /\ s' = [Clear(s) EXCEPT !.passage = "looking", !.unsaved = s.unsaved /\ Has("link-drops-the-words")]
\* The same for a link to a page or to a mark: the paper is there at once, and no passage is looked for.
PageLinkArrives ==
  s' = IF Has("page-link-keeps-the-search") /\ s.panel = "search" THEN Moved(s) ELSE Jump(s)
MessageEnds == s.surface \in {"said", "toast"} /\ ~s.undo /\ s' = Shut(s, s.surface)
NeedComes == ~s.need /\ s' = [s EXCEPT !.need = TRUE]
NeedGoes == s.need /\ s' = [s EXCEPT !.need = FALSE] \* done, or put off with its Close

Person ==
  \/ PressSearch \/ OpenDisplay \/ OpenPages \/ PressTools \/ PressToolAgain \/ OpenList
  \/ PressObsidian \/ PressReaderBar \/ TouchThinLine
  \/ TapPaper \/ TapControl \/ TapMark \/ TapChosenWords \/ ChooseWords \/ FollowLink \/ ReadDown \/ ReadUp
  \/ PickColor \/ CommentOnWords \/ CopyWords \/ CloseStrip
  \/ StartWriting \/ TypeWords \/ EndWriting \/ CloseCard \/ DeleteMark \/ CloseMessage \/ PressUndo
  \/ CloseTool \/ DrawOnPaper \/ PlaceNote
  \/ ClosePanel \/ UseResult \/ TouchSearchField \/ GoFromList \/ ChooseRow \/ CardFromRow
  \/ CloseList \/ PinList \/ UnpinList \/ ClosePassage \/ GoBack \/ Escape
Outside ==
  \/ TargetLeaves \/ TargetReturns \/ Resize \/ FormFollows \/ GoBehind \/ ComeBack \/ HostMoved
  \/ LateAnswer \/ PassageFound \/ PassageMissing \/ MarkGoes \/ LinkArrives \/ PageLinkArrives \/ MessageEnds
  \/ ToolGoes \/ CardGoes \/ MessageGoes \/ WordsGo
  \/ NeedComes \/ NeedGoes
Next == Person \/ Outside

Spec == Init /\ [][Next]_s

(***************************************************************************)
(* The rules. Each one is a promise to the reader.                         *)
(***************************************************************************)
FormStep == s'.size # s.size \/ s'.form # s.form
\* The person took the paper to another place.
Went == UseResult \/ FollowLink \/ GoFromList \/ ChooseRow \/ GoBack \/ HostMoved \/ PageLinkArrives
\* The open thing that another form keeps before the others.
Order == <<"card", "search", "display", "pages", "list", "passage", "said", "toast">>
First(x) ==
  LET open == {i \in 1..8 : Order[i] \in Open(x)}
  IN IF Open(x) \cap {"strip", "tool"} # {} \/ open = {} THEN "none"
     ELSE Order[CHOOSE i \in open : \A j \in open : i <= j]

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
EscapeClosesOne == \* principle 14
  [][~Small(s) /\ Escape => Cardinality((Open(s) \ Open(s')) \ {"results"}) <= 1]_s
EscapeClosesThePanelFirst == [][s.tool = "panel" /\ Escape => s'.tool = "on"]_s \* principle 41

\* The person can always do something. NoDeadlock cannot tell, because NeedComes and NeedGoes are always possible.
NoDeadEnd == s.front /\ Settled(s) => ENABLED <<Person>>_s
\* With the bars of Obsidian out, a button brings the bar of the reader back. Principle 26.
ReaderBarComesBack == Here /\ s.bar = "away" => ENABLED PressReaderBar
ControlKeepsBar == ~ENABLED (TapControl /\ s'.bar # s.bar)
\* The bar of a small form has the list, the search, the tools, Display and, on a phone, Obsidian. Principle 40.
FiveThingsInTheBar ==
  Here /\ Small(s) /\ AtRest(s) /\ s.bar = "full" =>
    /\ ENABLED OpenList /\ ENABLED PressSearch /\ ENABLED PressTools /\ ENABLED OpenDisplay
    /\ Phone(s) => ENABLED PressObsidian
\* The chosen words, and a passage that is not there, are one press from the search.
SearchFromTheWords == Here /\ (s.surface = "strip" \/ s.passage = "told") => ENABLED PressSearch

\* Words that are chosen have their steps on the screen. Principles 1 and 14.
ChosenWordsHaveSteps == s.sel => s.surface = "strip"
\* Typed words are saved before their field goes. Principle 20.
TypedWordsAreSaved == s.unsaved => s.writing

OnePageNumber == Cardinality(PagePlaces(s)) <= 1 \* principle 15
\* The page number is on the screen. The bar of a small form shows it at rest and beside a tool. Principle 16.
PageNumberStays ==
  s.front /\ (Small(s) => s.bar # "away" /\ Open(s) \subseteq {"tool"}) => PagePlaces(s) # {}
OneBack == Cardinality(BackPlaces(s)) <= 1 \* principle 9
BackIsInSight == AtRest(s) /\ s.back \in {"near", "far"} => BackPlaces(s) # {}
BackCanBePressed == Here /\ BackPlaces(s) # {} => ENABLED GoBack
BackOnlyAfterALink == [][s.back = "none" /\ s'.back # "none" => FollowLink]_s \* principle 8
\* Back goes after it was used, and after the person chose another place. Principle 9.
\* A property with [_]_s cannot see a move that changes nothing. ENABLED can.
BackGoesWhenUsed ==
  s.back # "none" => ~ENABLED ((GoBack \/ HostMoved \/ PageLinkArrives \/ GoFromList \/ ChooseRow \/ UseResult) /\ s'.back # "none")
ArrowKeepsItsBar == [][s.bar = "away" /\ HostMoved => s'.bar = "away"]_s
HostBarsComeBack == s.host = (Phone(s) /\ s.front /\ s.bar # "away") \* principle 26
NeedLineIsQuiet == NeedShown(s) => Open(s) = {} \* principle 19
NeedIsTold == s.need /\ s.front /\ AtRest(s) => NeedShown(s) \* principle 19
UndoAfterDelete == \* principle 10
  [][ /\ DeleteMark => s'.undo
      /\ FormStep /\ s.undo /\ First(s) \in {"said", "toast"} => s'.undo ]_s

UnaskedStep == LateAnswer \/ PassageFound \/ PassageMissing \/ MarkGoes \/ NeedComes \/ NeedGoes

\* Nothing that the person did not ask for takes the field in which the person writes. A link that the person
\* pressed can, and so can the end of the extension that drew the field. TypedWordsAreSaved holds then. Principle 20.
NothingTakesTheField ==
  [][s.writing /\ (FormStep \/ UnaskedStep) => s'.writing /\ s'.surface = s.surface]_s
\* The same for the fields of the search and of the page number.
NothingTakesTheQuery ==
  [][Typing(s) /\ ~s.writing /\ UnaskedStep => Typing(s') /\ s'.panel = s.panel]_s
ScrollKeepsTheField == [][s.writing /\ (ReadDown \/ ReadUp) => s'.writing]_s \* principle 20
\* The person pressed the link, so it does not wait for the writing.
PressedLinkNeverWaits == ENABLED LinkArrives /\ ENABLED PageLinkArrives
HostMoveNeverWaits == ENABLED HostMoved
\* Who looks at a hit and goes back has the words and the results still there.
HistoryKeepsTheSearch ==
  [][(GoBack \/ HostMoved) /\ s.panel = "search" => s'.panel = "search" /\ s'.folded = s.folded]_s
\* Who opens a link, or a row of a list, goes to another task.
LinkClosesTheSearch ==
  [][(LinkArrives \/ PageLinkArrives \/ FollowLink \/ GoFromList \/ ChooseRow) => s'.panel # "search"]_s
NothingOutlivesItsOwner ==
  /\ s.tool # "off" => ENABLED ToolGoes
  /\ s.surface = "card" => ENABLED CardGoes
  /\ s.surface \in {"said", "toast"} => ENABLED MessageGoes
StepsGoWithTheWords == s.surface = "strip" => ENABLED WordsGo
ToolGoesAlone == [][ToolGoes => Things(s') = Things(s) \ {"tool"} /\ s'.surface = s.surface /\ s'.writing = s.writing]_s
\* Who goes to another place is not taken away from there by a passage that is found later.
GoingEndsTheLanding == s.passage = "looking" => ~ENABLED (Went /\ s'.passage = "looking")
\* An answer that comes late closes nothing, and leaves the bars of Obsidian where they are.
AnswerClosesNothing == [][LateAnswer => Open(s) = {} /\ s'.bar = s.bar]_s

\* Another form keeps the chosen words and the tool.
FormKeepsTheWork ==
  [][ FormStep => /\ s.surface = "strip" => s'.surface = "strip" /\ s'.sel
                  /\ s.tool # "off" => s'.tool # "off" ]_s

\* Another form keeps what is open. The bar has one place, so of several things it keeps the first.
FormKeepsWhatIsOpen ==
  [][ FormStep => \/ First(s) \in Things(s') \cup {"none"}
                  \/ First(s) = "toast" /\ s'.surface = "said" ]_s

\* Another form opens no list by itself, but the pinned one that waits for its room. A list waits when another form
\* or a jump closed it. A list that the person closed, or that made room for another thing, stays closed. Principle 17.
ClosedStaysClosed ==
  [][ LET was == "list" \in Things(s)
          is == "list" \in Things(s')
      IN /\ FormStep /\ ~was /\ is => s.kept /\ s'.sidebar = "docked"
         /\ ~FormStep /\ was /\ ~is /\ s'.kept =>
              /\ ~(CloseList \/ Escape \/ TapPaper \/ TapMark)
              /\ Went \/ LinkArrives \/ PassageFound
         /\ ~s.kept /\ s'.kept => is ]_s
\* Who opened the list wants it, on each form: a person who never chose a place gets it beside the paper when there is room. Principle 17.
ListIsWished == "list" \in Things(s) => s.kept = s.pin
\* Who jumps from the pinned list used it, and did not close it. Principle 17.
JumpKeepsTheList == [][s.kept /\ (GoFromList \/ ChooseRow) => s'.kept]_s
\* The pinned list comes back with the room, and stays when the paper goes to another place. Principle 17.
PinnedListReturns == [][FormStep /\ s.kept /\ s'.size = "roomy" /\ s'.form = "wide" => s'.sidebar = "docked"]_s
DockedListStays ==
  [][s.sidebar = "docked" /\ (GoFromList \/ ChooseRow \/ UseResult) => s'.sidebar = "docked"]_s
\* A list floats over the paper only when the person opened it there. Principle 17.
ListFloatsOnRequest ==
  [][ FormStep /\ s'.sidebar = "floating" => s.sidebar = "floating" \/ s.panel = "list" ]_s

\* Another tab in front changes nothing that is open.
TabKeepsWhatIsOpen == [][s'.front # s.front => Things(s) = Things(s')]_s
=============================================================================
