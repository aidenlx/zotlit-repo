import type { Offer } from "#/core/extensions/contribution.ts";
import type { ShellState } from "#/core/shell/state.ts";
import { expect, it } from "vitest";

import { step } from "#/core/shell/machine.ts";
import { eventsOfRemoval } from "#/core/shell/removal.ts";
import { openThings, shellAt } from "#/core/shell/state.ts";
import { nothingContributed } from "#/core/state/atoms.ts";

const EMPTY = nothingContributed;
const toolsOf = (
  extension: string,
  pressed: string | null,
): Offer<"tools"> => ({
  extension,
  value: ["highlight", "underline"].map((id) => ({
    id,
    icon: id,
    name: id,
    blocked: null,
    color: null,
    pressed: id === pressed,
    options: null,
    press: () => {},
  })),
});
const cardOf = (
  body: Offer<"card">["value"]["body"],
): readonly Offer<"card">[] => [
  {
    extension: "a",
    value: { name: "Card", target: [], body, closed: () => {} },
  },
];
const node = { mount: () => () => {} };

const send = (
  state: ShellState,
  events: ReturnType<typeof eventsOfRemoval>,
): ShellState => events.reduce((now, event) => step(now, event).state, state);
const open = (over: Partial<ShellState>): ShellState => ({
  ...shellAt("tight"),
  ...over,
});

it("closes the tools when the pressed one goes, and keeps them when another extension goes", () => {
  const mine = toolsOf("a", "highlight");
  const before = { ...EMPTY, tools: [mine, toolsOf("b", null)] };
  const shell = open({ tool: "panel" });
  expect(
    send(shell, eventsOfRemoval(before, { ...before, tools: [mine] })),
  ).toBe(shell);
  const gone = eventsOfRemoval(before, {
    ...before,
    tools: [toolsOf("b", null)],
  });
  expect(send(shell, gone).tool).toBe("off");
});

it("closes the card of an extension that goes, also while the user writes in it", () => {
  const events = eventsOfRemoval({ ...EMPTY, card: cardOf(node) }, EMPTY);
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
});

it("closes a message, also with Undo, and keeps the card that came in place of another", () => {
  const card = cardOf({ text: "Deleted", action: null });
  const events = eventsOfRemoval({ ...EMPTY, card }, EMPTY);
  for (const undo of [true, false])
    expect(send(open({ surface: "said", undo }), events).surface).toBe("none");
  expect(
    eventsOfRemoval({ ...EMPTY, card }, { ...EMPTY, card: cardOf(node) }),
  ).toEqual([]);
});

it("takes the line of a need away with its extension", () => {
  const need: readonly Offer<"need">[] = [
    {
      extension: "a",
      value: { needs: ["key"], text: "", action: { name: "", run: () => {} } },
    },
  ];
  const events = eventsOfRemoval({ ...EMPTY, need }, EMPTY);
  expect(send(open({ need: true }), events).need).toBe(false);
});
