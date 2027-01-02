import type { Offer } from "#/core/extensions/contribution.ts";
import type { ReaderHost } from "#/core/host.ts";
import type { ShellEvent } from "#/core/shell/machine.ts";
import type { FollowedLink } from "#/core/shell/state.ts";
import type { ReaderPlace } from "#/core/types.ts";
import { expect, it, onTestFinished } from "vitest";

import { Shell } from "#/core/shell/shell.ts";
import { makeReaderAtoms, nothingContributed } from "#/core/state/atoms.ts";

const HIGHLIGHT = { extension: "marks", id: "highlight" };
const UNDERLINE = { extension: "marks", id: "underline" };

function shellWith(history?: ReaderHost["history"]) {
  const atoms = makeReaderAtoms((error) => {
    throw error;
  });
  const restored: ReaderPlace[] = [];
  const held: string[] = [];
  const back: (() => void)[] = [];
  let steps = 0;
  const shell = new Shell({
    atoms,
    list: undefined,
    size: null,
    host: {
      history,
      platform: { phone: false, touchScreen: false },
      holdBack: (press) => {
        back.push(press);
        return () => {
          back.splice(back.indexOf(press), 1);
        };
      },
    },
    dropSelection: () => {},
    restore: (source) => restored.push(source),
    stepped: () => {
      steps++;
    },
  });
  onTestFinished(() => {
    shell[Symbol.dispose]();
    atoms[Symbol.dispose]();
  });
  const offer = (...ids: string[]): Offer<"tools"> => ({
    extension: "marks",
    contributionId: 1,
    order: 0,
    value: ids.map((id) => ({
      id,
      icon: id,
      name: id,
      blocked: null,
      color: null,
      options: null,
      held: (on) => held.push(`${id} ${on}`),
    })),
  });
  const contribute = (...tools: readonly Offer<"tools">[]) =>
    atoms.write(atoms.contributedAtom, { ...nothingContributed, tools });
  contribute(offer("highlight", "underline"));
  return {
    shell,
    atoms,
    held,
    restored,
    back,
    offer,
    contribute,
    steps: () => steps,
    send: (...events: ShellEvent["type"][]) => {
      for (const type of events) shell.send({ type } as ShellEvent);
    },
  };
}

const linkFrom = (pageIndex: number): FollowedLink => ({
  source: { pageIndex, top: 360, left: 10, zoom: 1.5 },
  target: {
    kind: "target",
    pageIndex: pageIndex + 1,
    corners: [["edge", "edge"]],
  },
});

it("goes back to the source in the tab without recording the destination again", () => {
  const previous = [0, 1];
  let page = 2;
  const { shell, restored } = shellWith({
    capture: () => {
      const here = page;
      return () => previous.push(here);
    },
    back: () => {
      page = previous.pop()!;
    },
    arrowVisible: () => true,
  });
  shell.send({ type: "follow-link", link: linkFrom(1) });
  shell.send({ type: "go-back" });
  expect(page).toBe(1);
  expect(previous).toEqual([0]);
  expect(restored).toEqual([]);
});

it("returns once to the last link's line and zoom without tab history", () => {
  const { shell, back, restored } = shellWith();
  for (const pageIndex of [0, 1])
    shell.send({ type: "follow-link", link: linkFrom(pageIndex) });
  back[0]!();
  expect(restored).toEqual([{ pageIndex: 1, top: 360, left: 10, zoom: 1.5 }]);
  expect(back).toHaveLength(0);
});

it("tells a tool when it comes into the hand, and when another tool or an Escape takes it out", () => {
  const { shell, held, send } = shellWith();
  shell.takeIfOffered(HIGHLIGHT);
  shell.takeIfOffered(UNDERLINE);
  expect(shell.state.tool).toBe("on");
  send("escape");
  expect(held).toEqual([
    "highlight true",
    "highlight false",
    "underline true",
    "underline false",
  ]);
});

it("puts down only the tool that its owner names, and a tool that goes", () => {
  const { shell, held, contribute, offer } = shellWith();
  shell.takeIfOffered(HIGHLIGHT);
  shell.putDownAsked({ extension: "marks", toolIds: ["underline"] });
  shell.putDownAsked({ extension: "other", toolIds: ["highlight"] });
  expect(shell.state.tool).toBe("on");
  shell.putDownAsked({ extension: "marks", toolIds: ["highlight"] });
  expect(shell.state.tool).toBe("off");
  shell.takeIfOffered(UNDERLINE);
  contribute(offer("highlight"));
  expect(shell.state.tool).toBe("off");
  expect(held).toEqual(["highlight true", "highlight false", "underline true"]);
});

it("takes one step of Back while an Escape has something to close", () => {
  const { shell, back, send } = shellWith();
  expect(back).toHaveLength(0);
  send("press-search", "tap-mark");
  expect(back).toHaveLength(1);
  back[0]!();
  expect(shell.state).toMatchObject({ surface: "none", panel: "search" });
  expect(back).toHaveLength(1);
  back[0]!();
  expect(shell.state.panel).toBe("none");
  expect(back).toHaveLength(0);
});

it("changes the form in a later task than the end of the writing", async () => {
  const { shell, send } = shellWith();
  send("tap-mark", "start-writing");
  shell.send({ type: "resize", size: "narrow" });
  send("end-writing");
  expect(shell.state.form).toBe("wide");
  await expect.poll(() => shell.state.form).toBe("narrow");
});

it("says that an event changed nothing, so that the key goes on to Obsidian", () => {
  const { shell, steps } = shellWith();
  expect(shell.send({ type: "escape" })).toBe(false);
  expect(steps()).toBe(0);
});

it("answers the open search and the open list of the reader state", () => {
  const { atoms, shell, send } = shellWith();
  shell.send({ type: "resize", size: "roomy" });
  const open = () => {
    const { find, sidebar } = atoms.state.get();
    return { search: find.open, list: sidebar.open };
  };
  const { find } = atoms.state.get();
  send("open-list");
  expect(open()).toEqual({ search: false, list: true });
  expect(atoms.state.get().find).toBe(find);
  send("press-search", "close-list");
  expect(open()).toEqual({ search: true, list: false });
});
