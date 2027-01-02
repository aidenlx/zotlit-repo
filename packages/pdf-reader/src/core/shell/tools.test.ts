import { expect, it, onTestFinished } from "vitest";

import { Shell } from "#/core/shell/shell.ts";
import { Tools } from "#/core/shell/tools.ts";
import { makeReaderAtoms, nothingContributed } from "#/core/state/atoms.ts";
import { testStorage } from "#test/storage.ts";

const NOTE = { extension: "marks", id: "note" };
const INK = { extension: "marks", id: "ink" };

const OPTIONS = { mount: () => ({ saveAndUnmount: () => Promise.resolve() }) };

function openReader(storage = testStorage()) {
  const atoms = makeReaderAtoms((error) => {
    throw error;
  });
  const shell = new Shell({
    atoms,
    list: undefined,
    size: null,
    host: {
      platform: { phone: false, touchScreen: false },
      holdBack: () => () => {},
    },
    dropSelection: () => {},
    restore: () => {},
    stepped: () => {},
  });
  const tools = new Tools({ host: { storage }, atoms, shell });
  onTestFinished(() => {
    shell[Symbol.dispose]();
    atoms[Symbol.dispose]();
  });
  const offer = (
    blocked: Readonly<Record<string, string | null>>,
    withOptions: readonly string[] = [],
  ) =>
    atoms.write(atoms.contributedAtom, {
      ...nothingContributed,
      tools: [
        {
          extension: "marks",
          contributionId: 1,
          order: 0,
          value: Object.entries(blocked).map(([id, reason]) => ({
            id,
            icon: `lucide-${id}`,
            name: id,
            blocked: reason,
            color: null,
            options: withOptions.includes(id) ? OPTIONS : null,
            held: () => {},
          })),
        },
      ],
    });
  offer({ highlight: null, note: null, ink: null });
  const read = atoms.registry;
  return {
    storage,
    shell,
    tools,
    offer,
    hand: () => read.get(atoms.handAtom)?.id ?? null,
    next: () => read.get(atoms.nextToolAtom)?.tool.id ?? null,
    words: () => read.get(atoms.toolWordsAtom),
    place: () => read.get(atoms.barPlaceAtom),
    pulled: () => read.get(atoms.barPullAtom),
  };
}

it("takes the tool that was used last, also in the next reader, and puts it down with the same button", () => {
  const first = openReader();
  first.tools.toggle();
  expect(first.hand()).toBe("highlight");
  first.tools.take(NOTE);
  first.tools.toggle();
  expect(first.hand()).toBeNull();

  const second = openReader(first.storage);
  second.tools.toggle();
  expect(second.hand()).toBe("note");
});

it("takes the first tool that is not blocked when the last one is blocked or gone", () => {
  const { tools, offer, next, hand } = openReader();
  tools.take(INK);
  tools.toggle();
  offer({ highlight: "Read-only library", note: null, ink: "Too old" });
  expect(next()).toBe("note");
  offer({ highlight: null });
  tools.toggle();
  expect(hand()).toBe("highlight");
});

it("opens the panel of the tool in the hand with a second press, and closes it with a third", () => {
  const { tools, offer, shell, hand, words } = openReader();
  offer({ ink: null, note: null }, ["ink"]);
  const press = (key: typeof INK) => {
    tools.take(key);
    return [hand(), shell.state.tool, words()?.kind ?? null];
  };
  expect(press(INK)).toEqual(["ink", "on", "name"]);
  expect(press(INK)).toEqual(["ink", "panel", null]);
  expect(press(INK)).toEqual(["ink", "on", null]);
  expect(press(NOTE)).toEqual(["note", "on", "name"]);
  expect(press(NOTE)).toEqual(["note", "on", "name"]);
});

it("keeps the panel open for another tool that has options, and closes it for one with none", () => {
  const { tools, offer, shell, words } = openReader();
  offer({ highlight: null, ink: null, note: null }, ["highlight", "ink"]);
  tools.takeAt(0);
  tools.takeAt(0);
  tools.take(INK);
  expect([shell.state.tool, words()]).toEqual(["panel", null]);
  tools.take(NOTE);
  expect([shell.state.tool, words()?.text]).toEqual(["on", "note"]);
});

it("says why a blocked tool cannot be taken, and leaves the one in the hand", () => {
  const { tools, offer, words, hand, shell } = openReader();
  offer({ highlight: null, note: "Read-only library" });
  expect(tools.takeAt(0)).toBe(true);
  expect(tools.takeAt(1)).toBe(true);
  expect(words()).toEqual({
    kind: "reason",
    tool: NOTE,
    text: "Read-only library",
  });
  expect(hand()).toBe("highlight");

  shell.send({ type: "close-tool" });
  offer({ highlight: "Read-only library", note: "Read-only library" });
  tools.toggle();
  expect(words()?.kind).toBe("reason");
  expect(shell.state.tool).toBe("off");
});

it("takes no tool by a number that has none, and none in a narrow pane while the user types a search", () => {
  const { tools, shell, hand } = openReader();
  expect(tools.takeAt(3)).toBe(false);
  shell.send({ type: "resize", size: "narrow" });
  shell.send({ type: "press-search" });
  expect(tools.takeAt(0)).toBe(false);
  expect(hand()).toBeNull();
});

it("keeps the bar where it was put, also in the next reader, and not where a cancelled pull went", () => {
  const { tools, storage, place, pulled } = openReader();
  const first = place();
  tools.setLanding({ edge: "left", fractionAlongEdge: 0.2 });
  expect(tools.cancelPull()).toBe(true);
  expect(tools.cancelPull()).toBe(false);
  expect(openReader(storage).place()).toEqual(first);

  tools.setLanding({ edge: "left", fractionAlongEdge: 0.2 });
  tools.place({ edge: "left", fractionAlongEdge: 0.2 });
  expect(pulled()).toBeNull();
  expect(openReader(storage).place()).toEqual({
    edge: "left",
    fractionAlongEdge: 0.2,
  });
});

it("starts at the first place when the stored one is damaged", () => {
  const { storage, place } = openReader();
  storage.set("tool-bar", { edge: "middle", fractionAlongEdge: 4 });
  storage.set("tool", 12);
  const next = openReader(storage);
  expect(next.place()).toEqual(place());
  expect(next.next()).toBe("highlight");
});
