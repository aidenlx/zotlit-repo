import { expect, it } from "vitest";

import type { SelectedText } from "@zotlit/pdf-structure";

import type {
  HighlightDraft,
  ReaderSurfaceState,
} from "./reader-surface-state.ts";
import {
  adjustSelection,
  arm,
  cancelDraft,
  captureSelection,
  clearFloating,
  colorTool,
  draftRefused,
  draftSaved,
  ingestCapability,
  initialReaderSurfaceState,
  leaveAll,
  pressTool,
  selectCreateRowInput,
  selectMark,
  setCommenting,
  takeSaves,
  typeComment,
} from "./reader-surface-state.ts";
import type { MarkTool, SelectionTool } from "./tools.ts";
import {
  isSelectionTool,
  resolveToolColors,
  selectionToolOf,
} from "./tools.ts";

const NOW = Temporal.Instant.from("2026-12-24T10:00:00Z");
const TEXTS = 3;
const GREEN = "#5fb236";

/** What the user did last to the draft of one text. */
interface Wish {
  readonly text: string;
  readonly words: string;
  readonly tool: SelectionTool;
  readonly color: string;
  readonly pressed: boolean;
  readonly toldOfLoss: boolean;
}

interface World {
  readonly state: ReaderSurfaceState;
  readonly wishes: Readonly<Record<string, Wish>>;
  readonly out: readonly HighlightDraft[];
  readonly highlights: readonly HighlightDraft[];
  readonly texts: number;
  readonly fingerOnHandle: boolean;
  readonly closed: boolean;
}

type WorldEvent = (world: World) => World | null;

const START: World = {
  state: initialReaderSurfaceState({
    colors: resolveToolColors(),
    capability: { kind: "writable" },
    now: NOW,
  }),
  wishes: {},
  out: [],
  highlights: [],
  texts: 0,
  fingerOnHandle: false,
  closed: false,
};

const textOf = (text: string): SelectedText => ({
  pageIndex: 0,
  rects: [[0, 0, 1, 1]],
  text,
});
const idOf = ({ captured }: HighlightDraft) => captured.text[0]!;
const visible = (comment: string) => comment.replaceAll(/<[^>]*>/gu, "");

const shownIn = ({ state: { floating } }: World) =>
  floating.kind === "create" ? floating : null;

function changeable(world: World): HighlightDraft | null {
  const shown = shownIn(world);
  return shown && shown.step !== "saving" ? shown : null;
}

const isLive = ({ state }: World) => state.capability.kind === "writable";

const on = (
  world: World,
  step: (state: ReaderSurfaceState) => ReaderSurfaceState,
): World => ({ ...world, state: step(world.state) });

function wishing(world: World, change: Partial<Wish>): World {
  const draft = changeable(world);
  if (!draft) return world;
  const id = idOf(draft);
  const wish = { ...world.wishes[id]!, ...change };
  return { ...world, wishes: { ...world.wishes, [id]: wish } };
}

function choose(world: World): World | null {
  if (world.texts === TEXTS) return null;
  const { armed, colors } = world.state;
  const next = { ...world, texts: world.texts + 1, fingerOnHandle: false };
  if (isSelectionTool(armed)) return on(next, clearFloating);
  const text = String(next.texts);
  const captured = textOf(text);
  const tool = selectionToolOf(armed);
  const wish: Wish = {
    text,
    words: "",
    tool,
    color: colors[tool],
    pressed: false,
    toldOfLoss: false,
  };
  const placed = on(
    next,
    captureSelection({ captured, anchorAt: { pageIndex: 0, fx: 0, fy: 0 } }),
  );
  return shownIn(placed)?.captured === captured
    ? { ...placed, wishes: { ...world.wishes, [text]: wish } }
    : placed;
}

const type =
  (comment: string): WorldEvent =>
  (world) => {
    const shown = shownIn(world);
    return shown?.commenting && shown.step !== "adjusting"
      ? on(wishing(world, { words: visible(comment) }), typeComment(comment))
      : null;
  };

const take =
  (tool: MarkTool | null): WorldEvent =>
  (world) => {
    const { armed, colors } = world.state;
    if (armed === tool) return null;
    const draftTool = selectionToolOf(tool);
    const follows = tool === "underline" || armed === "underline";
    return on(
      follows && tool !== "ink"
        ? wishing(world, { tool: draftTool, color: colors[draftTool] })
        : world,
      arm(tool),
    );
  };

const press =
  (tool?: SelectionTool, color?: string): WorldEvent =>
  (world) => {
    const shown = shownIn(world);
    if (!shown || !isLive(world)) return null;
    const wish = world.wishes[idOf(shown)]!;
    const pressed = tool ?? wish.tool;
    const kept =
      pressed === wish.tool ? wish.color : world.state.colors[pressed];
    return on(
      wishing(world, { tool: pressed, color: color ?? kept, pressed: true }),
      pressTool(tool, color),
    );
  };

const answer =
  (saved: boolean, at: 0 | -1): WorldEvent =>
  (world) => {
    const draft = world.out.at(at);
    if (!draft || (at === -1 && world.out.length < 2)) return null;
    const next = { ...world, out: world.out.filter((one) => one !== draft) };
    if (saved)
      return {
        ...on(next, (state) => draftSaved(draft)(state)[1]),
        highlights: [...world.highlights, draft],
      };
    return world.closed
      ? tellOfLoss(next, [draft])
      : on(next, draftRefused(draft));
  };

function tellOfLoss(world: World, lost: readonly HighlightDraft[]): World {
  const told = lost.map((draft) => {
    const id = idOf(draft);
    return [id, { ...world.wishes[id]!, toldOfLoss: true }] as const;
  });
  return { ...world, wishes: { ...world.wishes, ...Object.fromEntries(told) } };
}

const EVENTS = {
  chooseText: (world) => (world.fingerOnHandle ? null : choose(world)),
  takeHandle: (world) =>
    shownIn(world) && !world.fingerOnHandle
      ? { ...on(world, adjustSelection), fingerOnHandle: true }
      : null,
  releaseHandle: (world) => {
    if (!world.fingerOnHandle) return null;
    const draft = shownIn(world);
    if (draft?.step !== "adjusting") return choose(world);
    const text = `${draft.captured.text}+`;
    return on(
      { ...wishing(world, { text }), fingerOnHandle: false },
      captureSelection({ captured: textOf(text), anchorAt: draft.anchorAt }),
    );
  },
  pressFieldIcon: (world) => {
    const shown = shownIn(world);
    return shown && on(world, setCommenting(!shown.commenting));
  },
  typeWords: type("words"),
  typeMore: type("<i>more</i> words"),
  makeBoldWithNoWords: type("<b></b>"),
  pressUnderline: press("underline"),
  pressSave: press(),
  pressColor: press(undefined, GREEN),
  armUnderline: take("underline"),
  armInk: take("ink"),
  disarm: take(null),
  colorHighlight: (world) => {
    const { colors } = world.state;
    if (colors.highlight === GREEN) return null;
    const next = { ...colors, highlight: GREEN };
    const follows = changeable(world)?.tool === "highlight";
    return on(
      follows ? wishing(world, { color: GREEN }) : world,
      colorTool("highlight", next),
    );
  },
  cancel: (world) =>
    shownIn(world) && on(wishing(world, { words: "" }), cancelDraft),
  tapElsewhere: (world) => shownIn(world) && on(world, clearFloating),
  selectMark: (world) => on(world, selectMark("MARK2222")),
  save: answer(true, 0),
  saveLast: answer(true, -1),
  refuse: answer(false, 0),
  refuseLast: answer(false, -1),
  switchEditing: (world) =>
    on(
      world,
      ingestCapability(
        isLive(world)
          ? { kind: "read-only", reason: "zotero-unavailable" }
          : { kind: "writable" },
        NOW,
      ),
    ),
  closeTab: (world) => {
    const next = { ...on(world, leaveAll), closed: true };
    if (isLive(world)) return next;
    const { floating, unsaved } = next.state;
    const kept = floating.kind === "create" ? [floating] : [];
    return tellOfLoss(next, [
      ...kept,
      ...unsaved.filter(({ step }) => step === "refused"),
    ]);
  },
} satisfies Record<string, WorldEvent>;

const AFTER_CLOSE: Record<string, WorldEvent> = {
  save: EVENTS.save,
  refuse: EVENTS.refuse,
};

const makesWhatTheUserSaw = (draft: HighlightDraft, wish: Wish) =>
  draft.captured.text === wish.text &&
  visible(draft.comment) === wish.words &&
  draft.tool === wish.tool &&
  draft.color === wish.color;

function check(world: World): void {
  const { state, wishes, out, highlights, closed } = world;
  const shown = shownIn(world);
  const waiting = state.unsaved;
  for (const [id, wish] of Object.entries(wishes)) {
    const mine = (draft: HighlightDraft) => idOf(draft) === id;
    const made = [...highlights, ...out].filter(mine);
    if (made.length > 1) throw new Error("one draft makes two highlights");
    if (made.some((draft) => !makesWhatTheUserSaw(draft, wish)))
      throw new Error("the highlight is not what the user saw last");
    if (made.length > 0 && wish.words === "" && !wish.pressed)
      throw new Error("a highlight that nobody asked for");
    const offered = [...(shown ? [shown] : []), ...waiting].filter(mine);
    if (highlights.some(mine) && offered.length > 0)
      throw new Error("a saved draft is offered again");
    if (offered.some((draft) => !makesWhatTheUserSaw(draft, wish)))
      throw new Error("the draft is not what the user made");
    if (wish.words === "" || made.length > 0 || wish.toldOfLoss) continue;
    if (closed || offered.length === 0) throw new Error("the words are lost");
    if (!shown) throw new Error("the words wait with a free screen");
  }
  const row = selectCreateRowInput(state);
  if (!shown || !row) return;
  const { tool, color } = wishes[idOf(shown)]!;
  if (selectionToolOf(row.armed) !== tool || row.colors[tool] !== color)
    throw new Error("the popup shows another tool or color");
}

function after(world: World, event: WorldEvent): World | null {
  const next = event(world);
  if (!next) return null;
  const [saves, state] = takeSaves(next.state);
  if (saves.length > 0 && !isLive(next))
    throw new Error("a save starts while editing is off");
  const reached = { ...next, state, out: [...next.out, ...saves] };
  check(reached);
  return reached;
}

function checkThatWordsArrive(start: World): void {
  let world = start;
  if (!isLive(world)) world = after(world, EVENTS.switchEditing)!;
  if (!world.closed) world = after(world, EVENTS.closeTab)!;
  while (world.out.length > 0) world = after(world, EVENTS.save)!;
  for (const [id, { words, toldOfLoss }] of Object.entries(world.wishes))
    if (
      words !== "" &&
      !toldOfLoss &&
      !world.highlights.some((one) => idOf(one) === id)
    )
      throw new Error("the words do not arrive");
}

const identityOf = ({ state, ...world }: World) => {
  const { floating, unsaved, armed, colors, capability } = state;
  return JSON.stringify([floating, unsaved, armed, colors, capability, world]);
};

/** The save of the first text is out, and the second text has words too. */
const twoDrafts = () =>
  [
    EVENTS.chooseText,
    EVENTS.pressFieldIcon,
    EVENTS.typeWords,
    EVENTS.chooseText,
    EVENTS.pressFieldIcon,
    EVENTS.typeMore,
  ].reduce((world, event) => after(world, event)!, START);

function shortestFault(start: World, length: number) {
  const reached = new Set<string>();
  let ends = [{ world: start, order: [] as string[] }];
  for (let step = 0; step < length; step += 1) {
    const nextEnds: typeof ends = [];
    for (const { world, order: before } of ends)
      for (const [name, event] of Object.entries(
        world.closed ? AFTER_CLOSE : EVENTS,
      )) {
        const order = [...before, name];
        try {
          const next = after(world, event);
          const identity = next && identityOf(next);
          if (!next || !identity || reached.has(identity)) continue;
          reached.add(identity);
          checkThatWordsArrive(next);
          nextEnds.push({ world: next, order });
        } catch (fault) {
          return { order: order.join(" > "), fault: String(fault) };
        }
      }
    ends = nextEnds;
  }
  return null;
}

it("keeps the words of a new highlight, and makes it one time, in any order of seven events", () => {
  expect(shortestFault(START, 7)).toBeNull();
});

it("keeps the words of two highlights at once in any order of five events", () => {
  expect(shortestFault(twoDrafts(), 5)).toBeNull();
});
