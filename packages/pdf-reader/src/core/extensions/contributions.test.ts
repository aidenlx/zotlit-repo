import type {
  ContentNode,
  Drawn,
  MadeMark,
  ReaderContributions,
  ReadyMarks,
  SearchProvider,
  SearchRow,
  SelectionActions,
} from "#/core/extensions/contribution.ts";
import type { PutDownRequest, SurfaceKind } from "#/core/types.ts";
import type { ValueOf } from "#test/contributions.ts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { resolve } from "node:path";
import { describe, expect, it, onTestFailed, vi } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";

import type { ContributionsReport } from "./contributions.browser-test.ts";

import { Contributions } from "#/core/extensions/contributions.ts";
import { Fence } from "#/core/extensions/fence.ts";
import { makeReaderAtoms } from "#/core/state/atoms.ts";
import {
  CONTRIBUTION_KINDS,
  contributeEach,
  countsOf,
  oneOfEach,
  valuesBy,
} from "#test/contributions.ts";
import { binaryAssets, readerAlias } from "#test/vite.ts";

const NODE: ContentNode = {
  mount: () => ({ unmount: () => {}, save: null }),
};
const ALL = CONTRIBUTION_KINDS.map(() => 1);
const NONE = CONTRIBUTION_KINDS.map(() => 0);

function openReader(kind: SurfaceKind = "view") {
  const atoms = makeReaderAtoms(() => {});
  let document = Scope.makeUnsafe();
  const reports: { extension?: string; phase: string }[] = [];
  const putDowns: PutDownRequest[] = [];
  const contributions = new Contributions({
    kind,
    atoms,
    documentScope: () => document,
    onPutDownAsked: (request) => putDowns.push(request),
  });
  return {
    contributed: atoms.contributed,
    reports,
    putDowns,
    extension: (id: string) => {
      const fence = new Fence({
        extension: id,
        report: (_error, where) => reports.push(where),
        onFailure: () => {
          fence.end();
          contributions.release(fence);
        },
      });
      return { contribute: contributions.by(fence) };
    },
    changeDocument: async () => {
      const last = document;
      document = Scope.makeUnsafe();
      await Effect.runPromise(Scope.close(last, Exit.void));
    },
  };
}

const each = (
  called: (name: string) => void | Promise<void> = () => {},
): ReaderContributions => oneOfEach(called, NODE);

const SELECTED = { text: "river", pages: [] };
const YELLOW = { value: "#ffd400", name: "Yellow" };
const GREEN = { value: "#5fb236", name: "Green" };
const QUERY = {
  text: "river",
  caseSensitive: false,
  entireWord: false,
  matchDiacritics: false,
};
const FROM = {} satisfies Partial<HTMLElement> as HTMLElement;
function readyMarks(valueOf: ValueOf): Drawn<ReadyMarks> {
  const { marks } = valueOf("selection");
  if (marks.kind !== "ready") throw new Error("The marks are blocked");
  return marks;
}
const searchBy = (valueOf: ValueOf, signal = new AbortController().signal) =>
  valueOf("search").search(QUERY, signal);

type Made = Drawn<MadeMark>;
const CALLS: Record<string, (valueOf: ValueOf, made: Made) => unknown> = {
  highlight: (valueOf) => valueOf("tools")[0]!.held(true),
  open: (valueOf) => valueOf("commands")[0]!.run(FROM),
  undo: (valueOf) => valueOf("view-actions")[0]!.run(FROM),
  marks: (valueOf) => valueOf("display-settings")[0]!.set(false),
  mark: (valueOf) => readyMarks(valueOf).mark(SELECTED, YELLOW),
  comment: (valueOf) => readyMarks(valueOf).comment(SELECTED),
  recolor: (_valueOf, made) => made.recolor(GREEN),
  "comment on the mark": (_valueOf, made) => made.comment(),
  quote: (valueOf) => valueOf("selection").actions[0]!.run(SELECTED),
  "card closed": (valueOf) => valueOf("card").closed(),
  "undo deletion": (valueOf) => valueOf("message").action!.run(),
  "message closed": (valueOf) => valueOf("message").closed(),
  need: (valueOf) => valueOf("need").action.run(),
  search: (valueOf) => searchBy(valueOf),
};

describe("the registries of a reader", () => {
  it("hold what each extension gives until its dispose, and a replace keeps the place and the identity", () => {
    const reader = openReader();
    const a = contributeEach(reader.extension("a"), each());
    contributeEach(reader.extension("b"), each());
    const before = reader.contributed.get();
    a.replace(each());
    const after = reader.contributed.get();
    for (const kind of CONTRIBUTION_KINDS) {
      if (kind === "card") continue;
      const [first, second] = after[kind];
      expect([first!.extension, second!.extension], kind).toEqual(["a", "b"]);
      expect(first!.value, kind).not.toBe(before[kind][0]!.value);
      expect(first!.contributionId, kind).toBe(before[kind][0]!.contributionId);
      expect(second, kind).toBe(before[kind][1]);
    }
    a[Symbol.dispose]();
    a.replace(each());
    expect(countsOf(reader, "a")).toEqual(NONE);
    expect(countsOf(reader, "b")).toEqual(ALL);
  });

  it("show one card at a time, and tell the extension when the reader closes its card", () => {
    const reader = openReader();
    const closed: string[] = [];
    const cardOf = (name: string) => ({
      ...each().card,
      name,
      closed: () => void closed.push(name),
    });
    const shown = () =>
      reader.contributed.get().card.map(({ value }) => value.name);
    const first = reader.extension("a").contribute("card", cardOf("first"));
    const second = reader.extension("b").contribute("card", cardOf("second"));
    first.replace(cardOf("first again"));
    first[Symbol.dispose]();
    expect({ shown: shown(), closed }).toEqual({
      shown: ["second"],
      closed: ["first"],
    });

    second.replace(cardOf("third"));
    const { value } = reader.contributed.get().card[0]!;
    value.closed();
    value.closed();
    expect({ shown: shown(), closed }).toEqual({
      shown: [],
      closed: ["first", "third"],
    });

    const fourth = reader.extension("b").contribute("card", cardOf("fourth"));
    fourth[Symbol.dispose]();
    expect(closed).toEqual(["first", "third"]);
  });

  it("keep each message until the shell closes it, the first one first", () => {
    const reader = openReader();
    const closed: string[] = [];
    const say = (extension: string, text: string) =>
      reader.extension(extension).contribute("message", {
        ...each().message,
        text,
        closed: () => void closed.push(text),
      });
    say("b", "The quote is not in the note");
    say("a", "Deleted");
    const [first] = reader.contributed.get().message;
    first!.value.closed();
    expect(closed).toEqual(["The quote is not in the note"]);
    expect(
      reader.contributed.get().message.map(({ value }) => value.text),
    ).toEqual(["Deleted"]);
  });

  it("take a contribution in the kinds of view that it names, and in a tab when it names none", () => {
    const view = openReader("view");
    const embed = openReader("embed");
    for (const reader of [view, embed]) {
      contributeEach(reader.extension("plain"), each());
      contributeEach(reader.extension("embed-only"), each(), {
        kinds: ["embed"],
      });
    }
    expect(countsOf(view, "plain")).toEqual(ALL);
    expect(countsOf(view, "embed-only")).toEqual(NONE);
    expect(countsOf(embed, "plain")).toEqual(NONE);
    expect(countsOf(embed, "embed-only")).toEqual(ALL);
  });

  it("belong to one reader", () => {
    const [left, right] = [openReader(), openReader()];
    const own = contributeEach(left.extension("a"), each());
    contributeEach(right.extension("a"), each());
    own[Symbol.dispose]();
    expect(countsOf(left, "a")).toEqual(NONE);
    expect(countsOf(right, "a")).toEqual(ALL);
  });
});

describe("the order of contributions", () => {
  const tabOf = (id: string) => ({ ...each()["sidebar-tab"], id });
  const add = (
    reader: ReturnType<typeof openReader>,
    extension: string,
  ): Disposable => {
    const { contribute } = reader.extension(extension);
    const own = new DisposableStack();
    own.use(contribute("sidebar-tab", tabOf(`${extension}-second`)));
    own.use(contribute("sidebar-tab", tabOf(`${extension}-third`)));
    own.use(
      contribute("sidebar-tab", tabOf(`${extension}-last`), { order: 1 }),
    );
    own.use(
      contribute("sidebar-tab", tabOf(`${extension}-first`), { order: -1 }),
    );
    return own;
  };
  const shown = (reader: ReturnType<typeof openReader>) =>
    reader.contributed.get()["sidebar-tab"].map(({ value }) => value.id);

  it("is the same for each order in which two extensions connect, and after one connects again", () => {
    const sorted = [
      "a-first",
      "b-first",
      "a-second",
      "a-third",
      "b-second",
      "b-third",
      "a-last",
      "b-last",
    ];
    for (const [one, other] of [
      ["a", "b"],
      ["b", "a"],
    ] as const) {
      const reader = openReader();
      const first = add(reader, one);
      add(reader, other);
      expect(shown(reader), `${one} first`).toEqual(sorted);
      first[Symbol.dispose]();
      add(reader, one);
      expect(shown(reader), `${one} again`).toEqual(sorted);
    }
  });
});

describe("an id that its extension has already for the same kind", () => {
  const kinds = [
    "tools",
    "commands",
    "view-actions",
    "display-settings",
    "selection",
    "sidebar-tab",
    "search",
  ] as const;

  it.each(kinds)("is refused in %s, and what is there stays", (kind) => {
    const reader = openReader();
    const extension = reader.extension("a");
    extension.contribute(kind, each()[kind]);
    const before = reader.contributed.get();
    expect(() => extension.contribute(kind, each()[kind])).toThrow(
      `a has a contribution "${kind}" with the id`,
    );
    expect(reader.contributed.get()).toBe(before);
    expect(() =>
      reader.extension("b").contribute(kind, each()[kind]),
    ).not.toThrow();
  });

  it("is refused in one list and in a replace, and a replace may keep its own ids", () => {
    const reader = openReader();
    const { contribute } = reader.extension("a");
    const [open] = each().commands;
    const close = { ...open!, id: "close" };
    expect(() => contribute("commands", [open!, open!])).toThrow(`"open"`);
    contribute("commands", [open!]);
    const other = contribute("commands", [close]);
    expect(() => other.replace([close, open!])).toThrow(`"open"`);
    other.replace([close, { ...open!, id: "print" }]);
    expect(
      reader.contributed
        .get()
        .commands.flatMap(({ value }) => value.map(({ id }) => id)),
    ).toEqual(["open", "close", "print"]);
  });
});

describe("a callback of an extension", () => {
  const madeBy = async (valueOf: ValueOf) =>
    (await readyMarks(valueOf).mark(SELECTED, YELLOW))!;

  it.each(Object.keys(CALLS))(
    "runs %s for the reader, and not after the dispose",
    async (name) => {
      const reader = openReader();
      const called: string[] = [];
      const own = contributeEach(
        reader.extension("a"),
        each((it) => void called.push(it)),
      );
      const shown = valuesBy(reader.contributed.get(), "a");
      const made = await madeBy(shown);
      called.splice(0);
      CALLS[name]!(shown, made);
      expect(called).toEqual([name]);
      own[Symbol.dispose]();
      CALLS[name]!(shown, made);
      expect(called).toEqual([name]);
    },
  );

  it.each(
    Object.keys(CALLS).flatMap((name) => [
      { name, how: "throws" },
      { name, how: "rejects" },
    ]),
  )(
    "takes back all that its extension contributed when $name $how",
    async ({ name, how }) => {
      const reader = openReader();
      contributeEach(reader.extension("other"), each());
      const failing = reader.extension("failing");
      let fails = false;
      contributeEach(
        failing,
        each(() => {
          if (!fails) return;
          if (how === "throws") throw new Error("fails");
          return Promise.reject(new Error("fails"));
        }),
      );
      const others = countsOf(reader, "other");
      const shown = valuesBy(reader.contributed.get(), "failing");
      const made = await madeBy(shown);
      fails = true;
      expect(() => CALLS[name]!(shown, made)).not.toThrow();
      await vi.waitFor(() => expect(countsOf(reader, "failing")).toEqual(NONE));
      expect(countsOf(reader, "other")).toEqual(others);
      expect(reader.reports.map(({ extension }) => extension)).toEqual([
        "failing",
      ]);
      contributeEach(failing, each());
      expect(countsOf(reader, "failing")).toEqual(NONE);
    },
  );
});

describe("an action that rejects", () => {
  function running() {
    const reader = openReader();
    const { contribute } = reader.extension("a");
    contribute("sidebar-tab", each()["sidebar-tab"]);
    const { promise, reject } = Promise.withResolvers<void>();
    const commands = each(() => promise).commands;
    const own = contribute("commands", commands);
    valuesBy(reader.contributed.get(), "a")("commands")[0]!.run(FROM);
    return {
      reader,
      commands,
      own,
      fail: async () => {
        reject(new Error("fails"));
        await expect(promise).rejects.toThrow("fails");
        return {
          reports: reader.reports.length,
          tabs: reader.contributed.get()["sidebar-tab"].length,
        };
      },
    };
  }

  it("removes its extension while the call is current", async () => {
    expect(await running().fail()).toEqual({ reports: 1, tabs: 0 });
  });

  type Running = ReturnType<typeof running>;
  const changes: Record<string, (action: Running) => void | Promise<void>> = {
    "a replace": ({ own, commands }) => own.replace(commands),
    "a dispose": ({ own }) => own[Symbol.dispose](),
    "a change of the document": ({ reader }) => reader.changeDocument(),
  };

  it.each(Object.entries(changes))(
    "is dropped after %s",
    async (_what, change) => {
      const action = running();
      await change(action);
      expect(await action.fail()).toEqual({ reports: 0, tabs: 1 });
    },
  );
});

it("runs the action that stands in place of the colors", () => {
  const reader = openReader();
  const ran: string[] = [];
  reader.extension("a").contribute("selection", {
    marks: {
      kind: "blocked",
      reason: "Sign in to mark",
      action: { name: "Sign in", run: () => void ran.push("sign in") },
    },
    actions: [],
  });
  const { marks } = reader.contributed.get().selection[0]!.value;
  if (marks.kind === "blocked") marks.action!.run();
  expect(ran).toEqual(["sign in"]);
});

it("tells a tool when it is taken and put down, and passes on the wish of its owner to put it down", () => {
  const reader = openReader();
  const held: string[] = [];
  const toolOf = (id: string) => ({
    ...each().tools[0]!,
    id,
    held: (on: boolean) => void held.push(`${id} ${on}`),
  });
  const tools = reader
    .extension("a")
    .contribute("tools", [toolOf("highlight"), toolOf("ink")]);
  const [highlight, ink] = reader.contributed.get().tools[0]!.value;
  highlight!.held(true);
  highlight!.held(false);
  ink!.held(true);
  expect(held).toEqual(["highlight true", "highlight false", "ink true"]);

  tools.putDown();
  expect(reader.putDowns).toEqual([
    { extension: "a", toolIds: ["highlight", "ink"] },
  ]);
  tools[Symbol.dispose]();
  tools.putDown();
  expect(reader.putDowns).toHaveLength(1);
});

describe("a mark on the selected words", () => {
  function marking() {
    const reader = openReader();
    const changed: string[] = [];
    const answers: ((made: MadeMark | null) => void)[] = [];
    const madeOf = (name: string): MadeMark => ({
      recolor: (color) => void changed.push(`${name} ${color.name}`),
      comment: () => {},
    });
    const value: SelectionActions = {
      actions: [],
      marks: {
        kind: "ready",
        colors: [YELLOW, GREEN],
        recent: [],
        color: YELLOW,
        mark: () => {
          const { promise, resolve } = Promise.withResolvers<MadeMark | null>();
          answers.push(resolve);
          return promise;
        },
        comment: () => {},
      },
    };
    const own = reader.extension("a").contribute("selection", value);
    return {
      reader,
      own,
      value,
      changed,
      answers,
      madeOf,
      mark: () =>
        readyMarks(valuesBy(reader.contributed.get(), "a")).mark(
          SELECTED,
          YELLOW,
        ),
    };
  }

  it("answers with that mark, so a color after the second mark changes the second, also when the extension replaced its value", async () => {
    const { own, value, changed, answers, madeOf, mark } = marking();
    const [first, second] = [mark(), mark()];
    own.replace(value);
    answers[1]!(madeOf("second"));
    answers[0]!(madeOf("first"));
    (await second)!.recolor(GREEN);
    expect(changed).toEqual(["second Green"]);
    (await first)!.recolor(YELLOW);
    expect(changed).toEqual(["second Green", "first Yellow"]);
  });

  it("answers null when none was made, after a dispose and after a change of the document", async () => {
    const none = marking();
    const unmade = none.mark();
    none.answers[0]!(null);
    await expect(unmade).resolves.toBeNull();
    for (const change of ["dispose", "document"] as const) {
      const { reader, own, answers, madeOf, mark } = marking();
      const answer = mark();
      if (change === "dispose") own[Symbol.dispose]();
      else await reader.changeDocument();
      answers[0]!(madeOf("late"));
      await expect(answer, change).resolves.toBeNull();
    }
  });
});

describe("a search", () => {
  function pending() {
    const reader = openReader();
    const { promise, resolve, reject } =
      Promise.withResolvers<readonly SearchRow[]>();
    let stopped: AbortSignal | null = null;
    const provider: SearchProvider = {
      id: "marks",
      name: "Marks",
      search: (_query, signal) => {
        stopped = signal;
        return promise;
      },
    };
    const own = reader.extension("a").contribute("search", provider);
    const user = new AbortController();
    const answer = searchBy(
      valuesBy(reader.contributed.get(), "a"),
      user.signal,
    );
    return {
      reader,
      provider,
      own,
      user,
      answer,
      resolve,
      reject,
      stopped: () => stopped?.aborted,
    };
  }

  it("gives the rows of the provider", async () => {
    const { answer, resolve } = pending();
    resolve([]);
    await expect(answer).resolves.toEqual([]);
  });

  type Pending = ReturnType<typeof pending>;
  const changes: Record<string, (search: Pending) => void | Promise<void>> = {
    "a replace": ({ own, provider }) => own.replace({ ...provider }),
    "a dispose": ({ own }) => own[Symbol.dispose](),
    "a change of the document": ({ reader }) => reader.changeDocument(),
    "a change of the query": ({ user }) => user.abort(),
  };

  it.each(Object.entries(changes))(
    "stops at %s, and drops the answer and the error that come later",
    async (_what, change) => {
      for (const end of ["resolve", "reject"] as const) {
        const search = pending();
        await change(search);
        expect(search.stopped()).toBe(true);
        if (end === "resolve") search.resolve([]);
        else search.reject(new Error("late"));
        await expect(search.answer).resolves.toBeNull();
        expect(search.reader.reports).toEqual([]);
      }
    },
  );
});

it.skipIf(!testElectron)(
  "mounts a content node in the window of the reader, saves what was typed in it before it goes, and removes all of an extension that fails",
  async () => {
    const report = (await runInElectron({
      entry: resolve(import.meta.dirname, "contributions.browser-test.ts"),
      name: "pdfReaderContributionsTrial",
      marker: "PDF_READER_CONTRIBUTIONS_RESULT",
      plugins: [binaryAssets],
      alias: readerAlias,
      timeoutMs: 60_000,
    })) as ContributionsReport;
    onTestFailed(() => {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    });

    expect(report.content).toEqual({
      keptByReplace: true,
      replaced: ["mount first", "unmount first in the page", "mount second"],
      leftByReplace: 0,
      moved: ["unmount second in the page", "mount second"],
      inNewWindow: [true],
      disposed: ["unmount second in the page"],
      leftByDispose: 0,
    });
    expect(report.disposedByItsBlur).toEqual({
      log: ["mount field", "unmount field in the page"],
      left: 0,
    });
    const once = ["save 1", "unmount 1"];
    expect(report.endedInItsMount).toEqual({
      dispose: [...once, "0 left"],
      replace: [...once, "0 left"],
      disconnect: [...once, "0 left"],
      failure: [...once, "0 left"],
      "window move": [...once, "save 2", "unmount 2", "0 left"],
    });
    expect(report.failedInItsAttach).toEqual(["card:closed", "dispose"]);
    expect(report.frame).toEqual({
      log: ["wide true", "narrow true", "narrow false"],
      listeners: 0,
    });

    const waits = ["save river", "river, Mark", "unmount"];
    expect(report.saves).toEqual({
      message: ["river, Mark"],
      closed: [...waits, "closed", "no field, no card"],
      takenAway: [...waits, "no field, Mark"],
      moved: [...waits, ", Mark", ", Mark"],
      laterCard: [...waits, "closed", "no field, Later"],
      ended: ["save river", "unmount", "ended", "no field, no card"],
      failed: ["save river", "unmount", "failed", "no field, no card"],
      ownDispose: ["save river", "unmount", "no field, no card"],
      ownReplace: ["save river", "unmount", "no field, Mark"],
      rejects: [
        "save river",
        "unmount",
        "card:save, 0 tab",
        "no field, no card",
      ],
      rejectsLate: [
        "save river",
        "unmount",
        "no field, no card",
        "card:save",
        "no field, no card",
      ],
      neverSettles: [...waits, "closed", "no field, no card"],
    });

    const nothing = { contributions: NONE, layers: 0, buttons: 0, nodes: 0 };
    const pages: unknown = expect.any(Number);
    for (const failure of Object.values(report.failures)) {
      expect(failure.reports).toEqual([
        { extension: "failing", phase: "tools:held" },
      ]);
      expect(failure.before).toEqual({
        contributions: ALL,
        layers: pages,
        buttons: 1,
        nodes: 3,
      });
      expect(failure.before.layers).toBeGreaterThan(0);
      expect(failure.after).toEqual(nothing);
      expect(failure.afterMore).toEqual(nothing);
      expect(failure.other[1]).toEqual(failure.other[0]);
      expect(failure.other[1]).toMatchObject({
        layers: failure.before.layers,
        buttons: 1,
        nodes: 2,
      });
      expect(failure.unmounted).toBe(3);
      expect(failure.disposed).toBe(1);
    }
  },
  90_000,
);
