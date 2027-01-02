import type { Contributed, Offer } from "#/core/extensions/contribution.ts";
import type { ShellState } from "#/core/shell/state.ts";
import { expect, it } from "vitest";

import { step } from "#/core/shell/machine.ts";
import { eventsOfRemoval } from "#/core/shell/removal.ts";
import { openThings, shellAt } from "#/core/shell/state.ts";
import { nothingContributed } from "#/core/state/atoms.ts";

const EMPTY = nothingContributed;
const NOTHING = { hand: null, hasJustMade: false };
const by = (extension: string, contributionId: number) => ({
  extension,
  contributionId,
  order: 0,
});
const toolsOf = (
  extension: string,
  contributionId: number,
): Offer<"tools"> => ({
  ...by(extension, contributionId),
  value: ["highlight", "underline"].map((id) => ({
    id,
    icon: id,
    name: id,
    blocked: null,
    color: null,
    options: null,
    held: () => {},
  })),
});
const cardOf = (contributionId: number): Offer<"card"> => ({
  ...by("a", contributionId),
  value: {
    name: "Card",
    target: [],
    body: { mount: () => ({ saveAndUnmount: () => Promise.resolve() }) },
    closed: () => {},
  },
});
const messageOf = (contributionId: number): Offer<"message"> => ({
  ...by("a", contributionId),
  value: { text: "Deleted", action: null, target: [], closed: () => {} },
});

const send = (
  state: ShellState,
  events: ReturnType<typeof eventsOfRemoval>,
): ShellState => events.reduce((now, event) => step(now, event).state, state);
const open = (over: Partial<ShellState>): ShellState => ({
  ...shellAt("tight"),
  ...over,
});

it("closes the tools when the one in the hand goes, and keeps them when another goes", () => {
  const mine = toolsOf("a", 1);
  const other = toolsOf("b", 2);
  const before = { ...EMPTY, tools: [mine, other] };
  const hand = { extension: "a", id: "highlight" };
  const shell = open({ tool: "panel" });
  const without = (tools: Contributed["tools"]) =>
    send(
      shell,
      eventsOfRemoval(
        before,
        { ...before, tools },
        { hand, hasJustMade: false },
      ),
    ).tool;
  expect(without([mine])).toBe("panel");
  expect(without([other])).toBe("off");
  const ink = { ...mine, value: [{ ...mine.value[0]!, id: "ink" }] };
  expect(without([ink, other])).toBe("off");
  expect(eventsOfRemoval(before, EMPTY, NOTHING)).toEqual([]);
});

it("closes the card of an extension that goes, also while the user writes in it, and keeps the one that came in place of another", () => {
  const before = { ...EMPTY, card: [cardOf(1)] };
  const events = eventsOfRemoval(before, EMPTY, NOTHING);
  for (const writing of [false, true])
    for (const front of [true, false])
      expect(
        openThings(
          send(
            open({ surface: "card", front, writing: writing && front }),
            events,
          ),
        ).size,
      ).toBe(0);
  expect(
    eventsOfRemoval(before, { ...EMPTY, card: [cardOf(2)] }, NOTHING),
  ).toEqual([]);
});

it("closes a message that goes, also with Undo, and keeps it when one goes that waits behind it", () => {
  const [shown, waits] = [messageOf(1), messageOf(2)];
  const before = { ...EMPTY, message: [shown, waits] };
  const events = eventsOfRemoval(
    before,
    { ...EMPTY, message: [waits] },
    NOTHING,
  );
  for (const undo of [true, false])
    expect(send(open({ surface: "said", undo }), events).surface).toBe("none");
  expect(
    eventsOfRemoval(before, { ...EMPTY, message: [shown] }, NOTHING),
  ).toEqual([]);
});

it("takes the line of a need away with its extension", () => {
  const need: readonly Offer<"need">[] = [
    {
      ...by("a", 1),
      value: { needs: ["key"], text: "", action: { name: "", run: () => {} } },
    },
  ];
  const events = eventsOfRemoval({ ...EMPTY, need }, EMPTY, NOTHING);
  expect(send(open({ need: true }), events).need).toBe(false);
});

it("closes the colors of a mark just made when the extension that made it goes, and keeps them when another goes", () => {
  const marks = (contributionId: number): Offer<"selection"> => ({
    ...by("a", contributionId),
    value: {
      marks: { kind: "blocked", reason: "", action: null },
      actions: [],
    },
  });
  const [first, other] = [marks(1), marks(2)];
  const before = { ...EMPTY, selection: [first, other] };
  const surface = (selection: Contributed["selection"]) =>
    send(
      open({ surface: "card" }),
      eventsOfRemoval(
        before,
        { ...EMPTY, selection },
        { hand: null, hasJustMade: true },
      ),
    ).surface;
  expect(surface([first])).toBe("card");
  expect(surface([other])).toBe("none");
});
