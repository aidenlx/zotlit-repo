import type {
  ContentNode,
  Contributed,
  Drawn,
  ReaderContributions,
  ReadyMarks,
  SearchProvider,
  SearchRow,
} from "#/core/extensions/contribution.ts";
import type { SurfaceKind } from "#/core/types.ts";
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
} from "#test/contributions.ts";
import { binaryAssets, readerAlias } from "#test/vite.ts";

const NODE: ContentNode = { mount: () => () => {} };
const ALL = CONTRIBUTION_KINDS.map(() => 1);
const NONE = CONTRIBUTION_KINDS.map(() => 0);

function openReader(kind: SurfaceKind = "view") {
  const atoms = makeReaderAtoms(() => {});
  let document = Scope.makeUnsafe();
  const reports: { extension?: string; phase: string }[] = [];
  const contributions = new Contributions({
    kind,
    atoms,
    documentScope: () => document,
  });
  return {
    contributed: atoms.contributed,
    reports,
    /** As `ExtensionHost` does it: a failure takes back all that the extension contributed. */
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
const QUERY = {
  text: "river",
  caseSensitive: false,
  entireWord: false,
  matchDiacritics: false,
};
const searchIn = (
  { search }: Contributed,
  signal = new AbortController().signal,
) => search.at(-1)!.value.search(QUERY, signal);

/** What the reader calls of the extension that came last, by the name that `oneOfEach` gives it. */
const CALLS: Record<string, (from: Contributed) => unknown> = {
  highlight: ({ tools }) => tools.at(-1)!.value[0]!.press(true),
  open: ({ commands }) => commands.at(-1)!.value[0]!.run(FROM),
  undo: (from) => from["view-actions"].at(-1)!.value[0]!.run(FROM),
  marks: (from) => from["display-settings"].at(-1)!.value[0]!.set(false),
  mark: ({ selection }) => readyMarks(selection).mark(SELECTED, YELLOW),
  comment: ({ selection }) => readyMarks(selection).comment(SELECTED),
  recolor: ({ selection }) => readyMarks(selection).made!.recolor(YELLOW),
  quote: ({ selection }) => selection.at(-1)!.value.actions[0]!.run(SELECTED),
  closed: ({ card }) => card.at(-1)!.value.closed(),
  need: ({ need }) => need.at(-1)!.value.action.run(),
  search: (from) => searchIn(from),
};
const FROM = {} satisfies Partial<HTMLElement> as HTMLElement;
function readyMarks(selection: Contributed["selection"]): Drawn<ReadyMarks> {
  const { marks } = selection.at(-1)!.value;
  if (marks.kind !== "ready") throw new Error("The marks are blocked");
  return marks;
}

describe("the registries of a reader", () => {
  it("hold what each extension gives until its dispose, and a replace keeps the place", () => {
    const reader = openReader();
    const a = contributeEach(reader.extension("a"), each());
    contributeEach(reader.extension("b"), each());
    const before = reader.contributed.get();
    a.replace(each());
    const after = reader.contributed.get();
    for (const kind of CONTRIBUTION_KINDS) {
      if (kind === "card") continue;
      const owners = after[kind].map(({ extension }) => extension);
      expect(owners, kind).toEqual(["a", "b"]);
      expect(after[kind][0], kind).not.toBe(before[kind][0]);
      expect(after[kind][1], kind).toBe(before[kind][1]);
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

describe("a callback of an extension", () => {
  const values = (called: (name: string) => void | Promise<void>) => {
    const all = each(called);
    const { marks } = all.selection;
    const made = { color: YELLOW, recolor: () => called("recolor") };
    return {
      ...all,
      selection: {
        ...all.selection,
        marks: marks.kind === "ready" ? { ...marks, made } : marks,
      },
    };
  };

  it.each(Object.keys(CALLS))(
    "runs %s for the reader, and not after the dispose",
    (name) => {
      const reader = openReader();
      const called: string[] = [];
      const own = contributeEach(
        reader.extension("a"),
        values((it) => void called.push(it)),
      );
      const shown = reader.contributed.get();
      CALLS[name]!(shown);
      expect(called).toEqual([name]);
      own[Symbol.dispose]();
      CALLS[name]!(shown);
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
      contributeEach(
        failing,
        values(() => {
          if (how === "throws") throw new Error("fails");
          return Promise.reject(new Error("fails"));
        }),
      );
      const others = countsOf(reader, "other");
      expect(() => CALLS[name]!(reader.contributed.get())).not.toThrow();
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

it("runs the action of a message, on a card and in place of the colors", () => {
  const reader = openReader();
  const extension = reader.extension("a");
  const ran: string[] = [];
  const messageOf = (name: string) => ({
    text: "Deleted",
    action: { name, run: () => void ran.push(name) },
  });
  extension.contribute("card", { ...each().card, body: messageOf("Undo") });
  extension.contribute("selection", {
    marks: { kind: "blocked", reason: messageOf("Sign in") },
    actions: [],
  });
  const { card, selection } = reader.contributed.get();
  const { body } = card[0]!.value;
  const { marks } = selection[0]!.value;
  if ("text" in body) body.action?.run();
  if (marks.kind === "blocked") marks.reason.action?.run();
  expect(ran).toEqual(["Undo", "Sign in"]);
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
    const answer = searchIn(reader.contributed.get(), user.signal);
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
  "mounts a content node in the window of the reader, and removes all of an extension that fails",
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

    const nothing = { contributions: NONE, layers: 0, buttons: 0, nodes: 0 };
    const pages: unknown = expect.any(Number);
    for (const failure of Object.values(report.failures)) {
      expect(failure.reports).toEqual([
        { extension: "failing", phase: "tools:press" },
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
