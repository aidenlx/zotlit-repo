import type { OutlineNode } from "#/core/chrome/model.ts";
import { expect, it } from "vitest";

import { makeReaderAtoms } from "#/core/state/atoms.ts";
import { offeredNodes, unreadOutline } from "#/core/state/outline.ts";

const offered = offeredNodes([
  { title: "Offered", pageIndex: 1, top: 700, items: [] },
]);
const file: readonly OutlineNode[] = offeredNodes([
  { title: "From the file", pageIndex: 0, top: null, items: [] },
]);

function watched() {
  const atoms = makeReaderAtoms((error) => {
    throw error;
  });
  const seen: string[] = [];
  const stop = atoms.registry.subscribe(
    atoms.outlineAtom,
    ({ kind }) => seen.push(kind),
    { immediate: true },
  );
  return {
    atoms,
    seen,
    shown: () => atoms.registry.get(atoms.outlineAtom),
    [Symbol.dispose]: () => {
      stop();
      atoms[Symbol.dispose]();
    },
  };
}

it("keeps the outline of the file when an offer comes before or after it", () => {
  using outline = watched();
  outline.atoms.setOutline({ offered });
  outline.atoms.setOutline({ file });
  expect(outline.shown()).toEqual({ kind: "file", items: file });
  outline.atoms.setOutline({ offered: null });
  outline.atoms.setOutline({ offered });
  expect(outline.shown()).toEqual({ kind: "file", items: file });
  expect(outline.seen).not.toContain("offered");
});

it.each([null, []])(
  "shows an offer once the file is known to have no outline (%j), until it is taken back",
  (none) => {
    using outline = watched();
    outline.atoms.setOutline({ offered });
    expect(outline.shown()).toEqual({ kind: "loading" });
    outline.atoms.setOutline({ file: none });
    expect(outline.shown()).toEqual({ kind: "offered", items: offered });
    outline.atoms.setOutline({ offered: null });
    expect(outline.shown()).toEqual({ kind: "none" });
  },
);

it("drops the offer when the document closes", () => {
  using outline = watched();
  outline.atoms.setOutline({ file: null, offered });
  outline.atoms.setOutline(unreadOutline);
  expect(outline.shown()).toEqual({ kind: "loading" });
  outline.atoms.setOutline({ file: null });
  expect(outline.shown()).toEqual({ kind: "none" });
});
