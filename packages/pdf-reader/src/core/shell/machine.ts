import type {
  FollowedLink,
  ShellState,
  Size,
  Surface,
  Thing,
} from "#/core/shell/state.ts";
import { Equal } from "effect";

import {
  backPlace,
  formOf,
  hasList,
  isAtRest,
  hidesHostBars,
  isPhone,
  isSmall,
  isTyping,
  openThings,
  pagePlace,
} from "#/core/shell/state.ts";

/**
 * One event is all that a press, a tap, a key or the outside does before the
 * browser gets control back. An event that the screen does not offer changes nothing.
 */
export type ShellEvent = ReaderEvent | OutsideEvent;

type ReaderEvent =
  | {
      readonly type:
        | "press-search"
        | "open-display"
        | "open-pages"
        | "press-tools"
        | "press-tool-again"
        | "open-list"
        | "press-obsidian"
        | "press-reader-bar"
        | "touch-thin-line"
        | "tap-control"
        | "tap-mark"
        | "tap-chosen-words"
        | "choose-words"
        | "read-up"
        | "pick-color"
        | "comment-on-words"
        | "copy-words"
        | "close-strip"
        | "start-writing"
        | "type-words"
        | "end-writing"
        | "close-card"
        | "close-message"
        | "press-undo"
        | "close-tool"
        | "draw-on-paper"
        | "place-note"
        | "close-panel"
        | "use-result"
        | "touch-search-field"
        | "go-from-list"
        | "choose-row"
        | "card-from-row"
        | "close-list"
        | "pin-list"
        | "unpin-list"
        | "close-passage"
        | "go-back"
        | "escape";
    }
  | { readonly type: "follow-link"; readonly link: FollowedLink }
  | { readonly type: "tap-paper" | "read-down"; readonly touch: boolean }
  /** `inSight`: the words that the message is about are on the screen. */
  | { readonly type: "delete-mark"; readonly inSight: boolean };

type OutsideEvent =
  | {
      readonly type:
        | "target-returns"
        | "form-follows"
        | "go-behind"
        | "come-back"
        | "host-moved"
        | "passage-missing"
        | "mark-goes"
        | "link-arrives"
        | "page-link-arrives"
        | "message-ends"
        | "tool-goes"
        | "card-goes"
        | "message-goes"
        | "words-go"
        | "need-comes"
        | "need-goes";
    }
  | { readonly type: "target-leaves"; readonly line: boolean }
  | { readonly type: "late-answer"; readonly inSight: boolean }
  /** `told`: the line has to tell what is not as the link says. */
  | { readonly type: "passage-found"; readonly told: boolean }
  /** `null`: the pane has no width, as behind another tab. */
  | { readonly type: "resize"; readonly size: Size | null };

export type ShellEffect =
  | { readonly kind: "history-back"; readonly source: FollowedLink["source"] }
  | { readonly kind: "save-words" }
  | { readonly kind: "drop-selection" }
  | { readonly kind: "host-bars"; readonly hidden: boolean }
  /** Send `form-follows` in a later task, when the browser is done with the press. */
  | { readonly kind: "follow-form" }
  /** Send the event again after the next step, if it is still true. */
  | { readonly kind: "wait"; readonly event: ShellEvent };

export interface ShellStep {
  readonly state: ShellState;
  readonly effects: readonly ShellEffect[];
}

const LADDER: readonly Thing[] = [
  "strip",
  "card",
  "said",
  "toast",
  "tool",
  "display",
  "pages",
  "search",
  "passage",
  "list",
];

const TOGETHER: readonly (readonly [Thing, readonly Thing[]])[] = [
  ["search", ["results", "strip", "card", "said"]],
  ["toast", ["display", "pages", "search", "results", "tool", "list"]],
  ["passage", [...LADDER, "results"]],
];
const isTogether = (a: Thing, b: Thing) =>
  TOGETHER.some(
    ([one, others]) =>
      (one === a && others.includes(b)) || (one === b && others.includes(a)),
  );

const close = (state: ShellState): ShellState => ({
  ...state,
  surface: "none",
  undo: false,
  writing: false,
  unsaved: false,
  sel: false,
});

const hideList = (state: ShellState): ShellState => ({
  ...state,
  sidebar: "closed",
  kept: false,
});

function drop(state: ShellState, out: ReadonlySet<Thing | "none">): ShellState {
  const closed = out.has(state.surface) ? close(state) : state;
  const { panel, folded, tool, passage, ...rest } = out.has("list")
    ? hideList(closed)
    : closed;
  return {
    ...rest,
    panel: out.has(panel) ? "none" : panel,
    folded: !out.has("search") && (folded || out.has("results")),
    tool: out.has("tool") ? "off" : tool,
    passage: out.has("passage") ? "none" : passage,
  };
}

const leave = (state: ShellState): ShellState => ({
  ...close(state),
  panel: "none",
  folded: false,
  tool: "off",
  passage: "none",
  bar: state.bar === "away" ? "full" : state.bar,
  kept: state.kept && state.panel !== "list",
});

const shut = (state: ShellState, thing: Thing) =>
  isSmall(state) ? leave(state) : drop(state, new Set([thing]));

const makeRoom = (state: ShellState, thing: Thing) =>
  isSmall(state)
    ? leave(state)
    : drop(
        state,
        new Set(
          [...openThings(state)].filter((open) => !isTogether(thing, open)),
        ),
      );

function uncover(state: ShellState, more: readonly Thing[] = []): ShellState {
  const over: Thing[] = ["strip", "card", "said", "toast", "display", "pages"];
  if (state.sidebar === "floating") over.push("list");
  return { ...drop(state, new Set([...over, ...more])), chosen: false };
}

const clear = (state: ShellState): ShellState => ({
  ...(isSmall(state) ? leave(state) : uncover(state, ["search"])),
  kept: state.kept,
});

const moved = (state: ShellState): ShellState => ({
  ...state,
  back: null,
  bar: state.bar === "thin" ? "full" : state.bar,
  passage: state.passage === "looking" ? "none" : state.passage,
});

const jump = (state: ShellState) => moved(clear(state));

function elsewhere(state: ShellState): ShellState {
  if (state.bar === "away") return moved(state);
  if (state.panel !== "search") return jump(state);
  return moved(
    isSmall(state) ? state : { ...uncover(state), kept: state.kept },
  );
}

const tapped = (state: ShellState): ShellState => ({
  ...state,
  back: null,
});

const openCard = (state: ShellState): ShellState => ({
  ...makeRoom(state, "card"),
  surface: "card",
  chosen: false,
});

const say = (
  state: ShellState,
  at: Extract<Surface, "said" | "toast">,
  undo: boolean,
): ShellState => ({ ...makeRoom(state, at), surface: at, undo });

const placeOf = (state: ShellState, inSight: boolean) =>
  isSmall(state) || inSight ? "said" : "toast";

const showResults = (state: ShellState): ShellState => ({
  ...makeRoom(state, "results"),
  panel: "search",
  folded: false,
});

const isBeside = ({ pin, size }: ShellState) => pin && size === "roomy";

const showList = (state: ShellState): ShellState => ({
  ...state,
  sidebar: isBeside(state) ? "docked" : "floating",
  kept: state.pin,
});

function toSmall(state: ShellState): ShellState {
  const bare: ShellState = {
    ...close(state),
    form: formOf(state.size),
    panel: "none",
    folded: false,
    tool: "off",
    passage: "none",
    sidebar: "closed",
    chosen: false,
  };
  if (state.surface === "strip")
    return { ...bare, surface: "strip", sel: state.sel };
  if (state.surface === "card") return { ...bare, surface: "card" };
  if (state.tool !== "off") return { ...bare, tool: "on" };
  if (state.panel !== "none")
    return { ...bare, panel: state.panel, folded: state.folded };
  if (state.sidebar !== "closed") return { ...bare, panel: "list" };
  if (state.passage !== "none") return { ...bare, passage: state.passage };
  if (state.surface !== "none")
    return { ...bare, surface: "said", undo: state.undo };
  return state.chosen ? { ...bare, surface: "card" } : bare;
}

function toLarge(state: ShellState): ShellState {
  const wide: ShellState = {
    ...state,
    form: "wide",
    bar: "full",
    panel: state.panel === "list" ? "none" : state.panel,
  };
  return state.panel === "list" || (isBeside(state) && state.kept)
    ? showList(wide)
    : wide;
}

const switchForm = (state: ShellState) =>
  isSmall(state) ? toLarge(state) : toSmall(state);

const isSettled = ({ writing, size, form }: ShellState) =>
  writing || formOf(size) === form;

function dock(state: ShellState): ShellState {
  if (isSmall(state)) return state;
  if (state.sidebar === "docked") return { ...state, sidebar: "closed" };
  return isBeside(state) && state.kept ? showList(state) : state;
}

function resized(state: ShellState, size: Size): ShellState {
  if (size === state.size) return state;
  const sized: ShellState = {
    ...dock({ ...state, size }),
    bar: state.bar === "thin" ? "full" : state.bar,
  };
  const form = formOf(size);
  if (isSmall(state) && form !== "wide")
    return { ...sized, form, bar: form === "narrow" ? "full" : sized.bar };
  return isSettled(sized) ? sized : switchForm(sized);
}

function escapeOf(state: ShellState): ShellState {
  if (state.tool === "panel") return { ...state, tool: "on" };
  const open = openThings(state);
  const first = LADDER.find((thing) => open.has(thing));
  return first ? shut(state, first) : { ...state, chosen: false };
}

const isHere = (state: ShellState) => state.front && isSettled(state);

export const isOffered = (state: ShellState) =>
  !isSmall(state) ||
  (isAtRest(state) && state.bar === "full") ||
  (!isPhone(state) && !isTyping(state));

const closesOnScroll = ({ surface, writing }: ShellState) =>
  surface === "said" || (surface === "card" && !writing);

function tapPaper(state: ShellState, touch: boolean): ShellState {
  if (state.writing) return shut(state, "card");
  if (!isSmall(state)) return uncover(state);
  if (!isAtRest(state)) return leave(state);
  if (!touch || state.form === "side") return state;
  return { ...state, bar: state.bar === "thin" ? "full" : "thin" };
}

function readDown(state: ShellState, touch: boolean): ShellState {
  if (!isSmall(state)) return state;
  if (closesOnScroll(state) || state.bar === "away") return leave(state);
  return isAtRest(state) && touch && state.form !== "side"
    ? { ...state, bar: "thin" }
    : state;
}

function mustWait(state: ShellState, { type }: ShellEvent): boolean {
  switch (type) {
    case "late-answer":
      return !isHere(state) || !isAtRest(state);
    case "passage-found":
      return state.passage === "looking" && (!isHere(state) || isTyping(state));
    case "passage-missing":
      return state.passage === "looking" && !isHere(state);
    case "mark-goes":
      return state.writing;
    default:
      return false;
  }
}

function pressed(state: ShellState, event: ReaderEvent): ShellState {
  const { surface, panel, tool } = state;
  const hasTool = tool !== "off";
  switch (event.type) {
    case "press-search":
      return isOffered(state) || surface === "strip" || state.passage === "told"
        ? showResults(state)
        : state;
    case "open-display":
      if (!isOffered(state)) return state;
      return panel === "display"
        ? shut(state, "display")
        : { ...makeRoom(state, "display"), panel: "display" };
    case "open-pages": {
      const place = pagePlace(state);
      return place === "line" || place === "card"
        ? { ...makeRoom(state, "pages"), panel: "pages" }
        : state;
    }
    case "press-tools":
      return isOffered(state) && !hasTool
        ? { ...makeRoom(state, "tool"), tool: "on" }
        : state;
    case "press-tool-again":
      return hasTool
        ? { ...state, tool: tool === "on" ? "panel" : "on" }
        : state;
    case "open-list":
      if (!isOffered(state) || hasList(state)) return state;
      if (isSmall(state))
        return { ...makeRoom(state, "list"), panel: "list", kept: state.pin };
      return showList(isBeside(state) ? state : makeRoom(state, "list"));
    case "press-obsidian":
      return isPhone(state) && isOffered(state)
        ? { ...state, bar: "away" }
        : state;
    case "press-reader-bar":
      return state.bar === "away" ? leave(state) : state;
    case "touch-thin-line":
      return isAtRest(state) ? { ...state, bar: "full" } : state;

    case "tap-paper":
      return hasTool ? state : tapped(tapPaper(state, event.touch));
    case "tap-mark":
      return state.writing ? shut(state, "card") : openCard(state);
    case "tap-control":
    case "tap-chosen-words":
      return state;
    case "choose-words":
      return hasTool || state.writing
        ? state
        : tapped({ ...makeRoom(state, "strip"), surface: "strip", sel: true });
    case "follow-link":
      return hasTool || state.writing
        ? state
        : { ...jump(state), back: { link: event.link, at: "near" } };
    case "read-down":
      return readDown(state, event.touch);
    case "read-up":
      if (!isSmall(state)) return state;
      if (closesOnScroll(state)) return leave(state);
      return isAtRest(state) ? { ...state, bar: "full" } : state;

    case "pick-color":
      if (surface !== "strip") return state;
      return isSmall(state) ? openCard(state) : close(state);
    case "comment-on-words":
      return surface === "strip"
        ? { ...openCard(state), writing: true }
        : state;
    case "copy-words":
      return surface === "strip" ? say(state, "said", false) : state;
    case "close-strip":
      return surface === "strip" ? shut(state, "strip") : state;

    case "start-writing":
      return surface === "card" ? { ...state, writing: true } : state;
    case "type-words":
      return state.writing ? { ...state, unsaved: true } : state;
    case "end-writing":
      return { ...state, writing: false, unsaved: false };
    case "close-card":
      return surface === "card" ? shut(state, "card") : state;
    case "delete-mark":
      return surface === "card" && !state.writing
        ? say(state, placeOf(state, event.inSight), true)
        : state;

    case "close-message":
      return surface === "said" || surface === "toast"
        ? shut(state, surface)
        : state;
    case "press-undo":
      return state.undo && surface !== "none" ? shut(state, surface) : state;

    case "close-tool":
      return hasTool ? shut(state, "tool") : state;
    case "draw-on-paper":
      return tool === "panel" ? { ...state, tool: "on" } : state;
    case "place-note":
      return hasTool ? { ...openCard(state), writing: true } : state;

    case "close-panel":
      return panel === "none" || panel === "list" ? state : shut(state, panel);
    case "use-result":
      if (panel === "search") return moved({ ...state, folded: true });
      return panel === "pages" ? moved(shut(state, "pages")) : state;
    case "touch-search-field":
      return state.folded ? showResults(state) : state;
    case "go-from-list":
      return hasList(state) && !state.writing ? jump(state) : state;
    case "choose-row":
      if (!hasList(state) || state.writing) return state;
      return isSmall(state)
        ? openCard(jump(state))
        : { ...jump(state), chosen: true };
    case "card-from-row":
      return state.sidebar !== "closed" && !state.writing
        ? openCard(state)
        : state;
    case "close-list":
      return hasList(state) ? shut(state, "list") : state;
    case "pin-list":
      return state.sidebar === "floating" && state.size === "roomy"
        ? showList({ ...state, pin: true })
        : state;
    case "unpin-list":
      return state.sidebar === "docked"
        ? showList({ ...makeRoom(state, "list"), pin: false })
        : state;
    case "close-passage":
      return state.passage === "none" ? state : shut(state, "passage");

    case "go-back":
      return backPlace(state) ? elsewhere(state) : state;
    case "escape":
      return escapeOf(state);
  }
}

function after(state: ShellState, event: ShellEvent): ShellState {
  switch (event.type) {
    case "resize":
      return event.size ? resized(state, event.size) : state;
    case "form-follows":
      return isSettled(state) ? state : switchForm(state);
    case "go-behind":
      return { ...state, front: false, writing: false, unsaved: false };
    case "come-back":
      return state.front
        ? state
        : {
            ...state,
            front: true,
            bar: state.bar === "away" ? "full" : state.bar,
          };
    case "host-moved":
      return elsewhere(state);
    case "target-leaves":
    case "target-returns": {
      if (!state.front || !state.back) return state;
      const at =
        event.type === "target-leaves" ? (event.line ? "far" : "host") : "near";
      return { ...state, back: { link: state.back.link, at } };
    }
    case "late-answer":
      return say(state, placeOf(state, event.inSight), false);
    case "passage-found":
      return state.passage === "looking"
        ? { ...jump(state), passage: event.told ? "told" : "none" }
        : state;
    case "passage-missing":
      return state.passage === "looking"
        ? { ...state, passage: "told" }
        : state;
    case "link-arrives":
      return { ...clear(state), passage: "looking" };
    case "page-link-arrives":
      return jump(state);
    case "message-ends":
      return !state.undo &&
        (state.surface === "said" || state.surface === "toast")
        ? shut(state, state.surface)
        : state;
    case "tool-goes":
      return state.tool === "off" ? state : shut(state, "tool");
    case "card-goes":
    case "mark-goes":
      return state.surface === "card" ? shut(state, "card") : state;
    case "message-goes":
      return state.surface === "said" || state.surface === "toast"
        ? shut(state, state.surface)
        : state;
    case "words-go":
      return state.surface === "strip" ? shut(state, "strip") : state;
    case "need-comes":
      return { ...state, need: true };
    case "need-goes":
      return { ...state, need: false };
    default:
      return isHere(state) ? pressed(state, event) : state;
  }
}

/** The same `state` comes back when nothing changed. */
export function step(state: ShellState, event: ShellEvent): ShellStep {
  if (mustWait(state, event))
    return { state, effects: [{ kind: "wait", event }] };
  const next = after(state, event);
  if (Equal.equals(state, next)) return { state, effects: [] };
  const effects: ShellEffect[] = [];
  if (event.type === "go-back" && state.back)
    effects.push({ kind: "history-back", source: state.back.link.source });
  if (state.unsaved && !next.unsaved) effects.push({ kind: "save-words" });
  if (state.sel && !next.sel) effects.push({ kind: "drop-selection" });
  if (hidesHostBars(state) !== hidesHostBars(next))
    effects.push({ kind: "host-bars", hidden: hidesHostBars(next) });
  if (isSettled(state) && !isSettled(next))
    effects.push({ kind: "follow-form" });
  return { state: next, effects };
}
