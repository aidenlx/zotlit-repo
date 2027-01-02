import type { OutlineNode } from "#/core/chrome/model.ts";
import { expect, it } from "vitest";

import { makeReaderAtoms } from "#/core/state/atoms.ts";
import { offeredNodes } from "#/core/state/outline.ts";

const outlineOf = (count: number): readonly OutlineNode[] =>
  offeredNodes(
    Array.from({ length: count }, (_, pageIndex) => ({
      title: `Section ${pageIndex + 1}`,
      pageIndex,
      top: null,
      items: [],
    })),
  );
const LAST_OF_FIVE = 4;

function readToTheLastOfFive() {
  const atoms = makeReaderAtoms((error) => {
    throw error;
  });
  const { registry, contents } = atoms;
  atoms.setOutline({ file: null, offered: outlineOf(5) });
  atoms.write(contents.query, "sec");
  atoms.write(contents.shown, {
    ...registry.get(contents.shown),
    places: Array.from({ length: 5 }, (_, pageIndex) => ({
      pageIndex,
      top: null,
    })),
    folded: new Set([LAST_OF_FIVE]),
    wentTo: LAST_OF_FIVE,
  });
  atoms.write(contents.seen, {
    pageIndex: LAST_OF_FIVE,
    top: 700,
    height: 700,
    nextPageHeight: null,
  });
  return {
    atoms,
    current: () => registry.get(contents.current),
    shown: () => registry.get(contents.shown),
    [Symbol.dispose]: () => atoms[Symbol.dispose](),
  };
}

it.each([
  ["taken back", null, 0],
  ["replaced by a shorter one", outlineOf(2), 2],
])(
  "keeps no place, fold or target of an outline that is %s",
  (_, offered, sections) => {
    using read = readToTheLastOfFive();
    expect(read.current()).toBe(LAST_OF_FIVE);
    read.atoms.setOutline({ offered });
    expect(read.current()).toBeNull();
    expect(read.shown().sections).toHaveLength(sections);
    expect(read.shown()).toMatchObject({
      places: null,
      folded: null,
      wentTo: null,
    });
    expect(read.atoms.registry.get(read.atoms.contents.query)).toBe("sec");
  },
);

it("drops what was asked of an outline that another one has replaced", () => {
  using read = readToTheLastOfFive();
  const before = read.shown();
  read.atoms.setOutline({ offered: outlineOf(2) });
  read.atoms.write(read.atoms.contents.shown, before);
  expect(read.shown().sections).toHaveLength(2);
  expect(read.current()).toBeNull();
});
