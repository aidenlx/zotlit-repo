import type { Contributed } from "#/core/extensions/contribution.ts";
import type { Size } from "#/core/shell/state.ts";
import type { SurfaceKind } from "#/core/types.ts";
import { expect, it } from "vitest";

import { buttonsAt, edgeAt } from "#/core/chrome/places.tsx";
import { shellAt } from "#/core/shell/state.ts";
import { makeReaderAtoms } from "#/core/state/atoms.ts";

const none = makeReaderAtoms((error) => {
  throw error;
}).contributed.get();
const withCommand: Contributed = {
  ...none,
  commands: [{ extension: null, contributionId: 1, order: 0, value: [] }],
};

const placeOf = (kind: SurfaceKind, size: Size, contributed: Contributed) => ({
  kind,
  state: shellAt(size),
  contributed,
  hasJustMade: false,
});

it.each([
  ["view", "rail", "bar"],
  ["embed", "rail", "bar"],
  ["canvas", "rail", "bar"],
  ["hover", "rail", "rail"],
  ["static", null, null],
] as const)(
  "keeps the edge of a reader of the kind %s with no command: %s on a wide pane, %s with the way to the list on a narrow one",
  (kind, wide, narrow) => {
    expect(edgeAt(placeOf(kind, "roomy", none))).toBe(wide);
    expect(edgeAt(placeOf(kind, "narrow", none))).toBe(narrow);
    const browses = (size: Size) =>
      buttonsAt(placeOf(kind, size, none)).some(({ id }) => id === "browse");
    expect(browses("roomy")).toBe(false);
    expect(browses("narrow")).toBe(narrow === "bar");
  },
);

it("gives a narrow hover preview a bar for a command, and a static page none", () => {
  const { length } = buttonsAt(placeOf("hover", "narrow", withCommand));
  expect(length).toBe(1);
  expect(edgeAt(placeOf("hover", "narrow", withCommand))).toBe("bar");
  expect(edgeAt(placeOf("static", "narrow", withCommand))).toBeNull();
});

it("gives the tools a button only while an extension has a tool", () => {
  type Tools = Contributed["tools"][number]["value"];
  const tool: Tools[number] = {
    id: "pen",
    icon: "pencil",
    name: "Draw",
    blocked: null,
    color: null,
    options: null,
    held: () => {},
  };
  const buttons = (value: Tools) => {
    const tools = [{ extension: null, contributionId: 1, order: 0, value }];
    const place = placeOf("view", "roomy", { ...none, tools });
    return buttonsAt(place).some(({ id }) => id === "tools");
  };
  expect(buttons([])).toBe(false);
  expect(buttons([tool])).toBe(true);
});
