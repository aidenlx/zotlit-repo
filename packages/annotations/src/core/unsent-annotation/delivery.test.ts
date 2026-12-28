import { describe, expect, it } from "vitest";

import type {
  AccessAnswer,
  LibraryAccess,
  OnlineAccess,
} from "@zotlit/plugin-services/core/library-source/access.ts";

import type { ReadAnswer, WriteAnswer } from "./answers.ts";
import { answeredBy, departed, isSendable } from "./answers.ts";
import type { AccessRefusal, SenderState, UnsentStatus } from "./delivery.ts";
import {
  checked,
  isTurnedDown,
  learned,
  newsOf,
  nextTodo,
  senderStart,
  statusOf,
  told,
  touched,
  woken,
  wordOf,
} from "./delivery.ts";
import { edited, erased, opened } from "./gestures.ts";
import type { ServerCopy, UnsentAnnotation } from "./model.ts";
import { nextStep, shownFields } from "./model.ts";

const ITEM: ServerCopy = {
  version: 1,
  fields: { comment: "old" },
  trashed: false,
};
const PDF = "RGRPDF24";
const GROUP_PDF = "RGRPDF24g7";
const markOf = (key: string, attachmentKey: string) =>
  opened({ key, target: 1, attachmentKey, type: "note" }, ITEM);
const typed = (key: string, attachmentKey = PDF): UnsentAnnotation =>
  edited(
    markOf(key, attachmentKey),
    { unit: "comment", from: "old", to: "mine" },
    { row: null, turnedDown: false },
  )!;
const sentDelete = (attachmentKey: string): UnsentAnnotation => {
  const record = erased(markOf("a", attachmentKey), null);
  if (!isSendable(record)) throw new Error("Nothing to send");
  return departed(record);
};

const rights = (group: LibraryAccess | null): OnlineAccess => ({
  userID: 1,
  library: { access: "edit", notes: true },
  groups: group ? { 7: group } : {},
});
const says = (
  group: LibraryAccess | null,
  { serial = 0, era = 0 } = {},
): AccessAnswer => ({
  access: { kind: "known", access: rights(group) },
  serial,
  era,
});
const START = senderStart(says("edit"));

type Answer = { readonly answer: WriteAnswer; readonly pauseMs?: number };
type FakeZotero = (record: UnsentAnnotation, isRead: boolean) => Answer;

const takesAll: FakeZotero = (_record, isRead) => ({
  answer: {
    kind: "item",
    item: isRead ? ITEM : { ...ITEM, version: 2, fields: { comment: "mine" } },
  },
});

const SECOND = 1000;
const MINUTE = 60 * SECOND;

/** The loop of `sender.ts`, where a request takes 200 ms. */
function deliver(
  marks: readonly UnsentAnnotation[],
  zotero: FakeZotero,
  { until, truth = "edit" }: { until: number; truth?: LibraryAccess | null },
) {
  let records = [...marks];
  let sender = records.reduce((state, of) => touched(state, of, 0), START);
  const requests = new Map<string, number>();
  const arrivedAt = new Map<string, number>();
  let checks = 0;
  for (let now = 0; now < until;) {
    const todo = nextTodo(records, sender, now);
    if (todo.kind === "wait") {
      now = todo.until ?? until;
      continue;
    }
    now += 200;
    const { record } = todo;
    if (todo.kind === "check-access") {
      checks += 1;
      const answer = says(truth, { serial: sender.answer.serial + 1 });
      sender = checked(sender, { record, answer }, { now, pauseMs: null });
      continue;
    }
    const { step } = todo;
    const { answer, pauseMs = null } = zotero(record, step === "read");
    const exchange =
      step === "read"
        ? { step, answer: answer as ReadAnswer }
        : { step, answer };
    const out =
      step === "read" || !isSendable(record) ? record : departed(record);
    const next = answeredBy(out, exchange);
    records = records.map((of) => (of === record ? next : of));
    const under = sender.answer.serial;
    const sent = { ...exchange, record, under, arrivesWithinMs: 0 };
    sender = learned(sender, sent, { now, pauseMs });
    requests.set(record.key, (requests.get(record.key) ?? 0) + 1);
    if (nextStep(next) === null) arrivedAt.set(record.key, now);
  }
  const statuses = records.flatMap(
    (of) => statusOf(of, wordOf(sender, of)) ?? [],
  );
  return { requests, arrivedAt, checks, statuses };
}

const others = Array.from({ length: 199 }, (_, index) => typed(`m${index}`));

describe("one annotation that Zotero never takes", () => {
  it.each([
    ["an error", { answer: { kind: "failed" } }, 41, 579],
    ["a busy answer", { answer: { kind: "busy" } }, 71, 579],
    [
      "a busy answer and a pause of 90 s",
      { answer: { kind: "busy" }, pauseMs: 90 * SECOND },
      131,
      577,
    ],
    ["another version", { answer: { kind: "other-version" } }, 41, 581],
  ] as const)(
    "%s: the 199 others arrive, and it costs a request each 5 minutes",
    (...[, bad, seconds, count]) => {
      const { requests, arrivedAt, statuses } = deliver(
        [typed("bad"), ...others],
        (record, isRead) =>
          record.key === "bad" && !isRead ? bad : takesAll(record, isRead),
        { until: 24 * 60 * MINUTE },
      );
      expect(arrivedAt.size).toBe(199);
      const last = Math.max(...arrivedAt.values());
      expect(Math.round(last / SECOND)).toBe(seconds);
      expect(requests.get("bad")).toBe(count);
      expect(statuses).toMatchObject([{ kind: "waiting" }]);
    },
  );
});

it("sends an annotation that is too large one time, until the user changes it", () => {
  const refusal = { kind: "too-large" } as const;
  const { requests, statuses } = deliver(
    [typed("large"), typed("other")],
    (record, isRead) =>
      record.key === "large" && !isRead
        ? { answer: { kind: "refused", refusal } }
        : takesAll(record, isRead),
    { until: 60 * MINUTE },
  );
  expect(Object.fromEntries(requests)).toEqual({ large: 1, other: 1 });
  expect(statuses).toMatchObject([{ kind: "refused", refusal }]);
});

describe("ten annotations of a group that Zotero closes to me", () => {
  it.each([
    ["the key does not reach the group", null, "group-lost"],
    ["the access allows it", "edit", "no-write-access"],
  ] as const)(
    "%s: one request, one check, and the others go",
    (_name, truth, refusal) => {
      const ten = Array.from({ length: 10 }, (_, index) =>
        typed(`g${index}`, GROUP_PDF),
      );
      const { requests, arrivedAt, checks, statuses } = deliver(
        [...ten, typed("own")],
        (record, isRead) =>
          record.key === "own"
            ? takesAll(record, isRead)
            : { answer: { kind: "forbidden" } },
        { until: 10 * MINUTE, truth },
      );
      expect([...requests.entries()]).toEqual([
        ["g0", 1],
        ["own", 1],
      ]);
      expect(checks).toBe(1);
      expect([...arrivedAt.keys()]).toEqual(["own"]);
      expect(statuses.map((of) => of.kind === "refused" && of.refusal)).toEqual(
        ten.map(() => ({ kind: refusal })),
      );
    },
  );
});

it("asks a network that is gone two times for each annotation in ten minutes", () => {
  const { requests } = deliver(
    [typed("a"), typed("b")],
    () => ({ answer: { kind: "offline" } }),
    { until: 10 * MINUTE },
  );
  expect(Object.fromEntries(requests)).toEqual({ a: 2, b: 2 });
});

const at = (now: number) => ({ now, pauseMs: null });
const forbidden = (record: UnsentAnnotation, under = 0) =>
  ({
    step: "save",
    answer: { kind: "forbidden" },
    record,
    under,
    arrivesWithinMs: 0,
  }) as const;
const todoAt = (
  records: UnsentAnnotation[],
  sender: SenderState,
  now: number,
) => {
  const todo = nextTodo(records, sender, now);
  return todo.kind === "wait"
    ? ["wait", todo.until]
    : [todo.kind, todo.record.key];
};
const a = typed("a");
const g = typed("g", GROUP_PDF);
const h = typed("h", GROUP_PDF);

it("sends one request for ten keys, one second after the last", () => {
  let sender = START;
  for (let key = 0; key < 10; key += 1) sender = touched(sender, a, key * 200);
  expect(todoAt([a], sender, 2000)).toEqual(["wait", 2800]);
});

it("waits as long as Zotero asks, also after a change that it took", () => {
  const taken = { kind: "item", item: ITEM } as const;
  const sent = {
    step: "save",
    answer: taken,
    record: a,
    under: 0,
    arrivesWithinMs: 0,
  } as const;
  const paused = learned(START, sent, { now: 0, pauseMs: 90 * SECOND });
  expect(todoAt([typed("b")], paused, SECOND)).toEqual(["wait", 90 * SECOND]);
});

it.each([
  { step: "save", answer: { kind: "other-version" } },
  { step: "save", answer: { kind: "forbidden" } },
  { step: "save", answer: { kind: "item", item: ITEM } },
] as const)(
  "waits for the next words also when an answer to the last ones is $answer.kind",
  (exchange) => {
    const typing = touched(START, a, 500);
    const sent = { ...exchange, record: a, under: 0, arrivesWithinMs: 0 };
    const { pace } = learned(typing, sent, at(600));
    expect(pace.get("a")!.dueAt).toBe(1500);
  },
);

describe("after Zotero refused a request that the access allows", () => {
  const refused = learned(START, forbidden(g), at(0));
  const again = says("edit", { serial: 1 });
  const confirmed = checked(refused, { record: g, answer: again }, at(0));

  it("asks for the access before it says so", () => {
    expect(wordOf(refused, g)).toBe("unknown");
    expect(todoAt([g], refused, 0)).toEqual(["check-access", "g"]);
    expect(wordOf(confirmed, g)).toBe("no-write-access");
  });

  it("sends again after a new key with the same rights", () => {
    const renewed = says("edit", { serial: 2, era: 1 });
    expect(wordOf(told(confirmed, renewed), g)).toBe("open");
  });

  it("sends again when the user returns", () => {
    expect(wordOf(woken(confirmed), g)).toBe("open");
  });

  it("does not believe a refusal that is older than the access", () => {
    const newer = told(START, again);
    expect(wordOf(learned(newer, forbidden(g, 0), at(0)), g)).toBe("open");
  });

  it("sends only the one that the user edits, and all when Zotero takes it", () => {
    const editedOne = touched(confirmed, h, 0);
    expect(todoAt([g, h], editedOne, 1000)).toEqual(["request", "h"]);
    expect(todoAt([g], editedOne, 1000)).toEqual(["wait", null]);
    const item = { kind: "item", item: ITEM } as const;
    const taken = learned(
      editedOne,
      { step: "save", answer: item, record: h, under: 1, arrivesWithinMs: 0 },
      at(2000),
    );
    expect(todoAt([g], taken, 2000)).toEqual(["request", "g"]);
  });

  it("lets the others go when the check of the access fails", () => {
    const failed = checked(refused, { record: g, answer: null }, at(5000));
    expect(todoAt([g, a], failed, 5000)).toEqual(["wait", 35_000]);
    expect(todoAt([g, a], failed, 35_000)).toEqual(["request", "a"]);
  });
});

it.each([
  ["sends at once after the network was gone", "offline", ["request", "b"]],
  ["keeps the pause that Zotero asked for", "busy", ["wait", 30_000]],
] as const)("the user returns: %s", (_name, kind, todo) => {
  const sent = {
    step: "save",
    answer: { kind },
    record: a,
    under: 0,
    arrivesWithinMs: 0,
  } as const;
  const returned = woken(learned(START, sent, at(0)));
  expect(todoAt([typed("b")], returned, 0)).toEqual(todo);
});

it("calls an edit in a read-only group refused after Zotero confirmed it", () => {
  const sender = senderStart(says("group-read-only"));
  const kindOf = (state: SenderState) => statusOf(g, wordOf(state, g))?.kind;
  expect(kindOf(sender)).toBe("refused");
  expect(kindOf(touched(sender, g, 0))).toBe("waiting");
});

it("waits for the network when the user tries again in a read-only group", () => {
  const tried = touched(senderStart(says("group-read-only")), g, 0);
  const offline = checked(tried, { record: g, answer: null }, at(SECOND));
  expect(statusOf(g, wordOf(offline, g))?.kind).toBe("waiting");
  expect(todoAt([g], woken(offline), SECOND)).toEqual(["check-access", "g"]);
});

it("tells a lost My Library from one that ZotLit may only read", () => {
  const { access } = says("edit");
  if (access.kind !== "known") throw new Error("The access is known");
  const reasonOf = (library: typeof access.access.library) => {
    const own = { ...access, access: { ...access.access, library } };
    const sender = senderStart({ ...says("edit"), access: own });
    return wordOf(sender, a);
  };
  expect(reasonOf(null)).toBe("my-library-lost");
  expect(reasonOf({ access: "no-permission", notes: false })).toBe(
    "no-write-access",
  );
});

it("waits for the connection while the key has a problem, and does not call an annotation refused", () => {
  const access = { kind: "blocked", problem: "" } as const;
  const sender = senderStart({ ...says("edit"), access });
  const waiting = {
    kind: "waiting",
    onlyCopy: false,
    mayHaveArrived: false,
    since: null,
  };
  expect(statusOf(g, wordOf(sender, g))).toEqual({
    ...waiting,
    cause: "connection",
  });
  expect(statusOf(g, wordOf(START, g))).toEqual(waiting);
  expect(nextTodo([g], sender, 0)).toEqual({ kind: "wait", until: null });
});

describe("a delete with a lost answer", () => {
  it.each([
    ["the group is read-only", "group-read-only", "request", "hidden"],
    ["the group gives no permission", "no-permission", "request", "hidden"],
    ["the group is out of reach", null, "wait", "shown"],
  ] as const)("%s", (...[, group, kind, mark]) => {
    const lost = sentDelete(GROUP_PDF);
    const sender = senderStart(says(group));
    const word = wordOf(sender, lost);
    const turnedDown = isTurnedDown(lost, word);
    expect(nextTodo([lost], sender, 0).kind).toBe(kind);
    expect(
      shownFields(lost, { row: null, turnedDown }) ? "shown" : "hidden",
    ).toBe(mark);
    expect(statusOf(lost, word)?.mayHaveArrived).toBe(true);
  });
});

it("tells that Zotero can have a change when it refuses the read that the access allows", () => {
  if (!isSendable(g)) throw new Error("Nothing to send");
  const lost = departed(g);
  const answer = { kind: "forbidden" } as const;
  const read = {
    step: "read",
    answer,
    record: lost,
    under: 0,
    arrivesWithinMs: 0,
  } as const;
  const confirmed = checked(
    learned(START, read, at(0)),
    { record: lost, answer: says("edit", { serial: 1 }) },
    at(0),
  );
  expect(statusOf(answeredBy(lost, read), wordOf(confirmed, lost))).toEqual({
    kind: "refused",
    refusal: { kind: "no-write-access" },
    wish: "save",
    onlyCopy: false,
    mayHaveArrived: true,
  });
});

describe("a notice", () => {
  const about = { onlyCopy: false, mayHaveArrived: false };
  const waiting: UnsentStatus = { ...about, kind: "waiting", since: null };
  const asks: UnsentStatus = {
    ...about,
    kind: "question",
    question: { kind: "change-vs-change", fields: ["comment"] },
  };
  const refusedAs = (
    kind: AccessRefusal["kind"] | "too-large",
  ): UnsentStatus => ({
    ...about,
    kind: "refused",
    refusal: { kind },
    wish: "save",
  });
  const noRight = refusedAs("no-write-access");
  const readOnly = refusedAs("library-read-only");
  const tooLarge = refusedAs("too-large");

  it.each<[string, Record<string, UnsentStatus>[], string[][]]>([
    ["the group closes", [{ a: waiting }, { a: readOnly }], [[], ["a"]]],
    ["nothing changes", [{ a: readOnly }, { a: readOnly }], [["a"], []]],
    ["one prompt for the permission", [{ a: noRight, b: noRight }], [["a"]]],
    [
      "no second prompt for a later annotation",
      [{ a: noRight }, { a: noRight, b: noRight }],
      [["a"], []],
    ],
    [
      "no second prompt for an edit that Zotero checks again",
      [{ a: noRight }, { a: waiting }, { a: noRight }],
      [["a"], [], []],
    ],
    [
      "no second notice for a refusal that Zotero gives again",
      [{ a: tooLarge }, { a: waiting }, { a: tooLarge }],
      [["a"], [], []],
    ],
    [
      "no second prompt when the key also loses My Library",
      [{ a: noRight }, { a: refusedAs("my-library-lost") }],
      [["a"], []],
    ],
    [
      "a new prompt after the annotation went",
      [{ a: noRight }, {}, { a: noRight }],
      [["a"], [], ["a"]],
    ],
    [
      "a second question after the answer to the first",
      [{ a: asks }, { a: waiting }, { a: asks }],
      [["a"], [], ["a"]],
    ],
    [
      "another refusal of the same annotation",
      [{ a: readOnly }, { a: tooLarge }],
      [["a"], ["a"]],
    ],
  ])("%s", (_name, states, tells) => {
    let announced: ReturnType<typeof newsOf>["announced"] = new Map();
    const heard = states.map((state) => {
      const news = newsOf(announced, new Map(Object.entries(state)));
      announced = news.announced;
      return news.tell;
    });
    expect(heard).toEqual(tells);
  });
});
