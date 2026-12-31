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
});

it.each([
  ["view", "rail", "bar"],
  ["embed", "rail", "bar"],
  ["canvas", "rail", "bar"],
  ["hover", null, null],
  ["static", null, null],
] as const)(
  "keeps the edge of a reader of the kind %s with no command: %s on a wide pane, %s on a narrow one",
  (kind, wide, narrow) => {
    expect(edgeAt(placeOf(kind, "roomy", none))).toBe(wide);
    expect(edgeAt(placeOf(kind, "narrow", none))).toBe(narrow);
    expect(buttonsAt(placeOf(kind, "roomy", none))).toEqual([]);
  },
);

it("gives a hover preview its edge for a command, and a static page none", () => {
  const { length } = buttonsAt(placeOf("hover", "narrow", withCommand));
  expect(length).toBe(1);
  expect(edgeAt(placeOf("hover", "narrow", withCommand))).toBe("bar");
  expect(edgeAt(placeOf("static", "narrow", withCommand))).toBeNull();
});
