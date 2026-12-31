/** The layout that is on. `side` is a phone on its side. */
export type Form = "phone" | "side" | "narrow" | "wide";

/** What there is room for. In a `roomy` pane the list fits beside the paper. */
export type Size = "phone" | "side" | "narrow" | "tight" | "roomy";

/** The steps of the chosen words, the card of a mark, a message at the words, a message at the edge. */
export type Surface = "strip" | "card" | "said" | "toast";

/** `list` is the sheet of the small forms. The wide form has the list in `sidebar`. */
export type Panel = "display" | "pages" | "search" | "list";

export type Thing = Surface | Panel | "results" | "tool" | "passage";

export interface ShellState {
  readonly form: Form;
  readonly size: Size;
  /** The row of the small forms. `away`: the bars of Obsidian are out. */
  readonly bar: "full" | "thin" | "away";
  readonly surface: Surface | "none";
  /** The message has Undo. */
  readonly undo: boolean;
  /** The cursor is in a field of the card. */
  readonly writing: boolean;
  readonly unsaved: boolean;
  readonly panel: Panel | "none";
  /** The results of the search are folded. */
  readonly folded: boolean;
  /** `panel`: with its colors and sizes. */
  readonly tool: "off" | "on" | "panel";
  /** The line of a link to a passage. `told`: it tells what is not as the link says. */
  readonly passage: "none" | "looking" | "told";
  readonly sidebar: "closed" | "docked" | "floating";
  /** The list stands beside the paper when there is room. */
  readonly pin: boolean;
  /** The pinned list is open, or went for want of room or for a jump and comes back with the room. */
  readonly kept: boolean;
  /** A mark is chosen in the list, with no card. */
  readonly chosen: boolean;
  /** Words are chosen. */
  readonly sel: boolean;
  /** A link was followed. `near`: Back stands beside its target. */
  readonly back: "none" | "near" | "far";
  /** Something needs the person, and was not put off. */
  readonly need: boolean;
  /** No other tab is over the reader. */
  readonly front: boolean;
}

export const formOf = (size: Size): Form =>
  size === "tight" || size === "roomy" ? "wide" : size;

/** What the person chose for the list earlier. */
export type ListWish = Pick<ShellState, "pin" | "kept">;

/** Give a wish to a size with no room for the list: the list opens when the first measure finds the room. */
export const shellAt = (
  size: Size,
  { pin, kept }: ListWish = { pin: true, kept: false },
): ShellState => ({
  form: formOf(size),
  size,
  bar: "full",
  surface: "none",
  undo: false,
  writing: false,
  unsaved: false,
  panel: "none",
  folded: false,
  tool: "off",
  passage: "none",
  sidebar: "closed",
  pin,
  kept: pin && kept,
  chosen: false,
  sel: false,
  back: "none",
  need: false,
  front: true,
});

export const isSmall = ({ form }: ShellState) => form !== "wide";
export const isPhone = ({ form }: ShellState) =>
  form === "phone" || form === "side";

export const hidesHostBars = (state: ShellState) =>
  isPhone(state) && state.front && state.bar !== "away";

export const hasList = ({ panel, sidebar }: ShellState) =>
  panel === "list" || sidebar !== "closed";

/** What is open over the paper. A docked list is a part of the room. */
export function openThings(state: ShellState): ReadonlySet<Thing> {
  const things = new Set<Thing>();
  if (state.surface !== "none") things.add(state.surface);
  if (state.panel !== "none") things.add(state.panel);
  if (state.panel === "search" && !state.folded) things.add("results");
  if (state.sidebar === "floating") things.add("list");
  if (state.tool !== "off") things.add("tool");
  if (state.passage !== "none") things.add("passage");
  return things;
}

export const isAtRest = (state: ShellState) =>
  openThings(state).size === 0 && state.bar !== "away";

export const isTyping = ({ writing, panel, folded }: ShellState) =>
  writing || panel === "pages" || (panel === "search" && !folded);

export const isNeedShown = (state: ShellState) =>
  state.need && state.front && isAtRest(state);

export function pagePlace(state: ShellState): "line" | "card" | "field" | null {
  if (state.panel === "pages") return "field";
  if (!isSmall(state)) return "card";
  return isAtRest(state) || state.tool !== "off" ? "line" : null;
}

/** With the arrows of Obsidian in sight the line has no Back. */
export function backPlace(state: ShellState): "chip" | "line" | null {
  if (state.back === "near") return "chip";
  return state.back === "far" && isPhone(state) && isAtRest(state)
    ? "line"
    : null;
}
