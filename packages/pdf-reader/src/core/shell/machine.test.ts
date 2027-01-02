import type { ShellEvent } from "#/core/shell/machine.ts";
import type { ShellState, Size } from "#/core/shell/state.ts";
import { describe, expect, it } from "vitest";

import { step } from "#/core/shell/machine.ts";
import {
  backPlace,
  hidesHostBars,
  isNeedShown,
  openThings,
  pagePlace,
  shellAt,
} from "#/core/shell/state.ts";

type Sent =
  | ShellEvent
  | Exclude<
      ShellEvent["type"],
      | "follow-link"
      | "target-leaves"
      | "tap-paper"
      | "read-down"
      | "delete-mark"
      | "late-answer"
      | "passage-found"
      | "resize"
    >;
const eventOf = (sent: Sent): ShellEvent =>
  typeof sent === "string" ? ({ type: sent } as ShellEvent) : sent;

const run = (state: ShellState, ...events: readonly Sent[]) =>
  events.reduce((now, event) => step(now, eventOf(event)).state, state);
const from = (size: Size, ...events: readonly Sent[]) =>
  run(shellAt(size), ...events);
const effectsOf = (state: ShellState, event: Sent) =>
  step(state, eventOf(event)).effects;

const things = (state: ShellState) => [...openThings(state)].toSorted();
const resize = (size: Size | null): ShellEvent => ({ type: "resize", size });
const answer: ShellEvent = { type: "late-answer", inSight: false };
const deleteMark: ShellEvent = { type: "delete-mark", inSight: true };
const deleteFar: ShellEvent = { type: "delete-mark", inSight: false };
const tap: ShellEvent = { type: "tap-paper", touch: true };
const follow = {
  type: "follow-link",
  link: {
    source: { pageIndex: 0, top: 300, left: 0, zoom: 1 },
    target: { kind: "target", pageIndex: 2, corners: [["edge", "edge"]] },
  },
} as const;
const away = { type: "target-leaves", line: true } as const;
const found: ShellEvent = { type: "passage-found", told: false };

const SMALL = ["phone", "side", "narrow"] as const;
const SIZES = [...SMALL, "tight", "roomy"] as const;

const OPENERS = {
  strip: ["choose-words"],
  card: ["tap-mark"],
  said: ["tap-mark", deleteMark],
  toast: ["tap-mark", deleteFar],
  tool: ["press-tools"],
  display: ["open-display"],
  pages: ["open-pages"],
  results: ["press-search"],
  passage: ["link-arrives"],
  list: ["open-list"],
} satisfies Record<string, readonly Sent[]>;
type Opened = keyof typeof OPENERS;
const OPENED = Object.keys(OPENERS) as Opened[];
const shown = (thing: Opened) =>
  thing === "results" ? ["results", "search"] : [thing];

describe("Escape", () => {
  it.each(SMALL)("closes what the bar of %s holds in one step", (size) => {
    for (const thing of OPENED) {
      const open = from(size, ...OPENERS[thing]);
      expect(openThings(open).size, thing).toBeGreaterThan(0);
      expect(run(open, "escape"), thing).toEqual(shellAt(size));
    }
  });

  it("closes one thing at a time on the wide form", () => {
    const steps: Record<string, readonly string[]> = {};
    let state = from(
      "tight",
      "press-search",
      "tap-mark",
      "link-arrives",
      "press-tools",
      "press-tool-again",
    );
    state = { ...state, surface: "toast", undo: true };
    for (let i = 1; things(state).length > 0; i++) {
      state = run(state, "escape");
      steps[i] = things(state);
    }
    expect(steps).toEqual({
      1: ["passage", "toast", "tool"],
      2: ["passage", "tool"],
      3: ["passage"],
      4: [],
    });
  });

  it("closes the card before the search, and the floating list", () => {
    const card = from("tight", "press-search", "use-result", "tap-mark");
    expect(things(card)).toEqual(["card", "search"]);
    expect(things(run(card, "escape"))).toEqual(["search"]);
    expect(things(run(card, "escape", "escape"))).toEqual([]);
    expect(from("tight", "open-list", "escape").sidebar).toBe("closed");
  });

  it("leaves a docked list, and lets the chosen mark go", () => {
    const row = from("roomy", "open-list", "choose-row");
    expect(row).toMatchObject({ sidebar: "docked", chosen: true });
    expect(run(row, "escape")).toEqual({ ...row, chosen: false });
  });

  it("brings the bar of the reader back", () => {
    const away = from("phone", "press-obsidian");
    expect(away.bar).toBe("away");
    expect(hidesHostBars(away)).toBe(false);
    expect(run(away, "press-reader-bar")).toEqual(shellAt("phone"));
    expect(run(away, "go-behind", "come-back")).toEqual(shellAt("phone"));
  });
});

describe("what closes what", () => {
  it.each(SMALL)("the bar of %s holds one thing", (size) => {
    for (const first of OPENED)
      for (const second of OPENED) {
        if (second === first) continue;
        const both = from(size, ...OPENERS[first], ...OPENERS[second]);
        expect(
          things(both).filter((thing) => thing !== "results"),
          `${first}, ${second}`,
        ).toHaveLength(1);
      }
  });

  const AT_WORDS: readonly Opened[] = ["strip", "card", "said"];
  const staysBeside = (first: Opened, second: Opened) => {
    if (first === "passage") return ["passage"];
    if (first === "toast") return AT_WORDS.includes(second) ? [] : ["toast"];
    return first === "results" && AT_WORDS.includes(second) ? ["search"] : [];
  };

  it.each(OPENED)("%s, then each other thing, on the wide form", (first) => {
    const open = from("tight", ...OPENERS[first]);
    expect(things(open)).toEqual(shown(first));
    for (const second of OPENED) {
      // The toast comes in the place of a card, and a link is no opener.
      if ([first, "toast", "passage"].includes(second)) continue;
      if (first === "tool" && second === "strip") continue;
      expect(things(run(open, ...OPENERS[second])), second).toEqual(
        [...staysBeside(first, second), ...shown(second)].toSorted(),
      );
    }
  });

  it.each(OPENED)(
    "a link leaves of %s only the tool on the wide form",
    (thing) => {
      const state = from("tight", ...OPENERS[thing], "link-arrives");
      const tool = thing === "tool" ? ["tool"] : [];
      expect(things(state)).toEqual(["passage", ...tool]);
    },
  );

  it.each(SIZES)("with a tool on, a press chooses no words on %s", (size) => {
    const tool = from(size, "press-tools");
    expect(run(tool, "choose-words")).toBe(tool);
  });

  it.each(SIZES)(
    "the search opens from the words and the line on %s",
    (size) => {
      for (const events of [
        ["choose-words"],
        ["link-arrives", "passage-missing"],
      ] as const) {
        const search = from(size, ...events, "press-search");
        expect(search).toMatchObject({ panel: "search", folded: false });
        expect(search.sel).toBe(false);
      }
    },
  );

  it("the field of the search stays over a card, and the results fold", () => {
    const search = from("tight", "press-search");
    const card = run(search, "tap-mark");
    expect(card).toMatchObject({ panel: "search", folded: true });
    const again = run(card, "touch-search-field");
    expect(things(again)).toEqual(["results", "search"]);
  });

  it.each(SIZES)("a card ends the tool on %s", (size) => {
    const tool = from(size, "press-tools", "press-tool-again");
    expect(run(tool, "tap-mark")).toMatchObject({
      tool: "off",
      surface: "card",
    });
    expect(run(tool, "draw-on-paper").tool).toBe("on");
  });

  const ON_A_PHONE: readonly Opened[] = [
    "card",
    "said",
    "toast",
    "results",
    "passage",
  ];
  const except = (...stay: readonly Opened[]) =>
    OPENED.filter((thing) => thing !== "strip" && !stay.includes(thing));
  it.each([
    ["phone", ON_A_PHONE],
    ["side", ON_A_PHONE],
    ["narrow", except("pages")],
    ["tight", except()],
    ["roomy", except("list")],
  ] as const)("what lets the chosen words go on %s", (size, openers) => {
    const words = from(size, "choose-words");
    expect(run(words, "tap-chosen-words")).toBe(words);
    for (const thing of except()) {
      const goes = openers.includes(thing);
      const { state, effects } = step(words, eventOf(OPENERS[thing][0]!));
      expect(state.sel, thing).toBe(!goes);
      expect(state.surface === "strip", thing).toBe(!goes);
      expect(effects, thing).toEqual(goes ? [{ kind: "drop-selection" }] : []);
    }
  });

  it("a docked list closes nothing, and floats alone when it is let loose", () => {
    const beside = from("roomy", "press-tools", "open-list");
    expect(beside).toMatchObject({ sidebar: "docked", tool: "on" });
    expect(run(beside, "unpin-list")).toMatchObject({
      sidebar: "floating",
      tool: "off",
    });
  });

  it.each(SIZES)("a message with Undo waits for its Close on %s", (size) => {
    const message = from(size, "tap-mark", deleteFar);
    expect(run(message, "message-ends")).toBe(message);
    expect(run(message, "close-message")).toEqual(shellAt(size));
    expect(run(message, "press-undo")).toEqual(shellAt(size));
  });
});

describe("a tap on empty paper", () => {
  it("folds the bar for a finger, and never for a mouse", () => {
    expect(from("phone", tap).bar).toBe("thin");
    expect(from("phone", tap, tap).bar).toBe("full");
    const pane = shellAt("narrow");
    expect(run(pane, { type: "tap-paper", touch: false })).toBe(pane);
    expect(run(pane, { type: "read-down", touch: false })).toBe(pane);
    expect(run(pane, { type: "read-down", touch: true }).bar).toBe("thin");
  });

  it("closes the search only where the bar covers the paper", () => {
    expect(things(from("phone", "press-search", tap))).toEqual([]);
    expect(things(from("tight", "press-search", tap))).toEqual([
      "results",
      "search",
    ]);
  });
});

describe("words in the card", () => {
  const writing = (size: Size) =>
    from(size, "choose-words", "comment-on-words", "type-words");

  it.each(SIZES)(
    "a long press does nothing during the writing on %s",
    (size) => {
      const state = writing(size);
      expect(run(state, "choose-words")).toBe(state);
    },
  );

  it.each(SIZES)("a link that the person pressed saves them on %s", (size) => {
    const { state, effects } = step(writing(size), { type: "link-arrives" });
    expect(state).toMatchObject({ surface: "none", passage: "looking" });
    expect(effects).toContainEqual({ kind: "save-words" });
  });

  it.each(["host-moved", "page-link-arrives"] as const)(
    "%s saves them and closes the card",
    (type) => {
      const { state, effects } = step(writing("tight"), { type });
      expect(state).toEqual(shellAt("tight"));
      expect(effects).toContainEqual({ kind: "save-words" });
    },
  );

  it.each(["end-writing", "go-behind"] as const)(
    "%s saves them, and the card stays",
    (event) => {
      const { state, effects } = step(writing("tight"), { type: event });
      expect(state).toMatchObject({ surface: "card", unsaved: false });
      expect(effects).toEqual([{ kind: "save-words" }]);
    },
  );

  it.each(["close-card", "escape", "tap-mark", tap] as const)(
    "%o closes the card with a save",
    (event) => {
      const { state, effects } = step(writing("phone"), eventOf(event));
      expect(state.surface).toBe("none");
      expect(effects).toEqual([{ kind: "save-words" }]);
    },
  );
});

describe("an event that nobody pressed", () => {
  const waits = (state: ShellState, event: ShellEvent) => {
    expect(step(state, event)).toEqual({
      state,
      effects: [{ kind: "wait", event }],
    });
  };

  it.each(SIZES)("an answer waits until nothing is open on %s", (size) => {
    for (const thing of OPENED) {
      const open = from(size, ...OPENERS[thing]);
      if (open.sidebar !== "docked") waits(open, answer);
    }
    expect(from(size, answer)).toMatchObject({
      surface: size === "tight" || size === "roomy" ? "toast" : "said",
      undo: false,
    });
  });

  it("an answer waits for the tab and for the bar of the reader", () => {
    waits(from("roomy", "go-behind"), answer);
    waits(from("phone", "press-obsidian"), answer);
  });

  it("a passage that is found waits for the field", () => {
    const looking = from("tight", "link-arrives");
    waits(run(looking, "open-pages"), found);
    waits(run(looking, "tap-mark", "start-writing"), found);
    expect(run(looking, found)).toEqual(shellAt("tight"));
    expect(run(looking, "passage-missing").passage).toBe("told");
    waits(run(looking, "go-behind"), { type: "passage-missing" });
  });

  it.each(["open-pages", "press-search"] as const)(
    "a passage that waited for %s is given up when the person goes there",
    (field) => {
      const there = from("tight", "link-arrives", field, "use-result");
      expect(there.passage).toBe("none");
      expect(step(there, found)).toEqual({ state: there, effects: [] });
    },
  );

  it("a passage is given up when the person follows another link", () => {
    const link = from("tight", "link-arrives", follow);
    expect(link).toMatchObject({ passage: "none", back: { at: "near" } });
    expect(run(link, found)).toBe(link);
  });

  it("a passage is given up after an arrow of Obsidian", () => {
    const waited = ["press-search", "host-moved", "escape"] as const;
    for (const events of [["host-moved"], waited] as const) {
      const there = from("tight", "link-arrives", ...events);
      expect(there.passage).toBe("none");
      expect(step(there, found)).toEqual({ state: there, effects: [] });
    }
  });

  it("a mark that is deleted in Zotero waits for the writing", () => {
    const card = from("phone", "tap-mark");
    waits(run(card, "start-writing"), { type: "mark-goes" });
    expect(run(card, "mark-goes")).toEqual(shellAt("phone"));
  });

  it.each(SIZES)("what lost its owner or its words goes on %s", (size) => {
    const gone = [
      ["strip", "words-go"],
      ["tool", "tool-goes"],
      ["card", "card-goes"],
      ["said", "message-goes"],
      ["toast", "message-goes"],
    ] as const;
    for (const [thing, event] of gone) {
      const behind = from(size, ...OPENERS[thing], "go-behind");
      expect(things(run(behind, event)), thing).toEqual([]);
      const other = from(size, "press-search");
      expect(run(other, event), thing).toBe(other);
    }
  });

  it.each(SIZES)("a tool that is put down leaves the rest on %s", (size) => {
    const writing = from(size, "tap-mark", "start-writing", "type-words");
    expect(step(writing, { type: "tool-goes" })).toEqual({
      state: writing,
      effects: [],
    });
    const line = from(size, "press-tools", "press-tool-again", "link-arrives");
    expect(things(run(line, "tool-goes"))).toEqual(["passage"]);
  });

  it("the card of an extension that goes saves the words", () => {
    const writing = from("tight", "tap-mark", "start-writing", "type-words");
    const { state, effects } = step(writing, { type: "card-goes" });
    expect(state).toEqual(shellAt("tight"));
    expect(effects).toEqual([{ kind: "save-words" }]);
  });
});

describe("another form", () => {
  it.each(OPENED)("keeps %s from wide to narrow and back", (thing) => {
    const small = from("tight", ...OPENERS[thing], resize("narrow"));
    const kept = thing === "toast" ? "said" : thing;
    expect(small.form).toBe("narrow");
    expect(things(small)).toEqual(shown(kept));
    const wide = run(small, resize("tight"));
    expect(wide.form).toBe("wide");
    expect(things(wide)).toEqual(shown(kept));
  });

  it.each(OPENED)("keeps %s from a phone to a tablet", (thing) => {
    const phone = from("phone", ...OPENERS[thing]);
    const wide = run(phone, resize("tight"));
    expect(things(wide)).toEqual(things(phone));
    expect(hidesHostBars(wide)).toBe(false);
  });

  it("keeps the chosen words and the tool before the other things", () => {
    expect(
      from("tight", "link-arrives", "choose-words", resize("narrow")),
    ).toMatchObject({ surface: "strip", sel: true, passage: "none" });
    expect(
      from("roomy", "open-list", "choose-row", "press-tools", resize("narrow")),
    ).toMatchObject({ tool: "on", surface: "none", panel: "none" });
  });

  it("waits for the writing", () => {
    const writing = from("tight", "tap-mark", "start-writing");
    const { state, effects } = step(writing, resize("narrow"));
    expect(state).toMatchObject({ form: "wide", writing: true });
    expect(effects).toEqual([]);
    const ended = step(state, { type: "end-writing" });
    expect(ended.effects).toEqual([{ kind: "follow-form" }]);
    expect(run(ended.state, "press-search")).toBe(ended.state);
    expect(run(ended.state, "form-follows")).toMatchObject({
      form: "narrow",
      surface: "card",
    });
  });

  it("changes nothing for a pane with no width", () => {
    const state = from("roomy", "press-search");
    expect(run(state, resize(null))).toBe(state);
  });

  it("hides a pinned list until its room is back", () => {
    const docked = from("roomy", "open-list");
    const tight = run(docked, resize("tight"));
    expect(tight.sidebar).toBe("closed");
    expect(run(tight, resize("roomy"))).toEqual(docked);
    const floating = run(tight, "open-list");
    expect(floating.sidebar).toBe("floating");
    expect(run(floating, resize("roomy"))).toEqual(docked);
  });

  it.each(["close-list", "escape", "press-tools", tap] as const)(
    "opens no list with the room after %o",
    (event) => {
      const floating = from("tight", "open-list", event, resize("roomy"));
      expect(floating).toMatchObject({ sidebar: "closed", pin: true });
      const docked = from("roomy", "open-list", resize("narrow"));
      const sheet = run(docked, "open-list", event, resize("roomy"));
      expect(sheet).toMatchObject({ sidebar: "closed", pin: true });
    },
  );

  it("starts in a state that the person can reach", () => {
    expect(shellAt("tight", { pin: true, kept: true })).toEqual(
      from("roomy", "open-list", resize("tight")),
    );
    const loose = from("roomy", "open-list", "unpin-list", "close-list");
    expect(shellAt("tight", { pin: false, kept: true })).toEqual(
      run(loose, resize("tight")),
    );
  });

  it.each(["go-from-list", "choose-row"] as const)(
    "a pinned list comes back with the room after %s",
    (jump) => {
      for (const size of ["narrow", "tight"] as const) {
        const first = from(size, "open-list", jump, resize("roomy"));
        expect(first.sidebar, size).toBe("docked");
      }
      const docked = from("roomy", "open-list");
      for (const size of ["narrow", "tight"] as const) {
        const there = run(docked, resize(size), "open-list", jump);
        expect(openThings(there).has("list"), size).toBe(false);
        expect(run(there, resize("roomy")).sidebar, size).toBe("docked");
      }
    },
  );

  it("a turn docks only a bar that is there", () => {
    expect(from("phone", tap, resize("side"))).toEqual(shellAt("side"));
    const away = from("phone", "press-obsidian", resize("side"));
    expect(away.bar).toBe("away");
    expect(hidesHostBars(away)).toBe(false);
  });
});

describe("the edges", () => {
  it("shows what needs the person only when nothing is open", () => {
    for (const size of SIZES) {
      const need = from(size, "need-comes");
      expect(isNeedShown(need)).toBe(true);
      for (const thing of OPENED) {
        const open = run(need, ...OPENERS[thing]);
        expect(isNeedShown(open), thing).toBe(open.sidebar === "docked");
      }
    }
  });

  it("shows the page number in one place", () => {
    expect(pagePlace(shellAt("tight"))).toBe("card");
    expect(pagePlace(from("tight", "open-pages"))).toBe("field");
    expect(pagePlace(shellAt("phone"))).toBe("line");
    expect(pagePlace(from("phone", "press-tools"))).toBe("line");
    expect(pagePlace(from("phone", "press-search"))).toBeNull();
    expect(pagePlace(from("phone", "open-pages"))).toBe("field");
  });

  it("shows Back in one place", () => {
    const near = from("phone", follow);
    expect(backPlace(near)).toBe("chip");
    expect(backPlace(run(near, away))).toBe("line");
    expect(backPlace(from("tight", follow, away))).toBe("line");
    expect(backPlace(run(near, { ...away, line: false }))).toBeNull();
    expect(step(near, { type: "go-back" })).toEqual({
      state: shellAt("phone"),
      effects: [{ kind: "history-back", source: follow.link.source }],
    });
  });

  it("a tap or a selection dismisses Back even after the target comes into view again", () => {
    const far = from("phone", follow, away);
    expect(run(far, tap, "target-returns").back).toBeNull();
    expect(
      run(far, "choose-words", "close-strip", "target-returns").back,
    ).toBeNull();
  });

  it("Back goes after the arrow of Obsidian, whose bar stays", () => {
    const near = from("phone", follow, "press-obsidian");
    const far = from("phone", follow, away, "press-obsidian");
    for (const state of [near, far]) {
      const { state: used, effects } = step(state, { type: "host-moved" });
      expect(used).toMatchObject({ bar: "away", back: null });
      expect(effects).toEqual([]);
      expect(backPlace(run(used, "press-reader-bar"))).toBeNull();
    }
  });

  it("Back goes after an arrow of Obsidian, also where the reader shows none", () => {
    const far = from("phone", follow, away, "press-search");
    expect(backPlace(far)).toBeNull();
    expect(run(far, "host-moved", "escape")).toEqual(shellAt("phone"));
  });

  it("Back beside its target works while a field is open", () => {
    const search = from("tight", follow, "press-search");
    const card = from("tight", follow, "tap-mark", "target-returns");
    for (const [state, left] of [
      [search, from("tight", "press-search")],
      [run(card, "start-writing"), shellAt("tight")],
    ] as const) {
      expect(backPlace(state)).toBe("chip");
      expect(run(state, "go-back")).toEqual(left);
    }
  });

  it("hides the bars of Obsidian on a phone in front only", () => {
    const phone = shellAt("phone");
    expect(effectsOf(phone, "go-behind")).toEqual([
      { kind: "host-bars", hidden: false },
    ]);
    const behind = run(phone, "go-behind");
    expect(effectsOf(behind, "come-back")).toEqual([
      { kind: "host-bars", hidden: true },
    ]);
    expect(run(behind, "come-back")).toEqual(phone);
    expect(effectsOf(phone, "press-obsidian")).toEqual([
      { kind: "host-bars", hidden: false },
    ]);
    expect(effectsOf(run(phone, "press-obsidian"), "press-reader-bar")).toEqual(
      [{ kind: "host-bars", hidden: true }],
    );
    expect(effectsOf(phone, resize("narrow"))).toEqual([
      { kind: "host-bars", hidden: false },
    ]);
  });
});

it("gives the same state back for an event that the screen does not offer", () => {
  const state = from("phone", "tap-mark");
  expect(step(state, { type: "press-search" })).toEqual({ state, effects: [] });
  expect(run(state, "press-search")).toBe(state);
});
