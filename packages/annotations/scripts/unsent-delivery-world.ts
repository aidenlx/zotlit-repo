import type { Zotero } from "#__fixtures__/unsent-annotation/zotero.ts";
import type { Exchange, WriteAnswer } from "#core/unsent-annotation/answers.ts";
import type {
  LibraryWord,
  SenderState,
} from "#core/unsent-annotation/delivery.ts";
import type {
  AnnotationIdentity,
  NextStep,
  ServerCopy,
  UnitChange,
  UnitValue,
  UnsentAnnotation,
} from "#core/unsent-annotation/model.ts";
import type { NewAnnotationKey } from "#core/unsent-annotation/new-key.ts";

import type {
  AccessAnswer,
  OnlineAccess,
} from "@zotlit/plugin-services/core/library-source/access.ts";

import {
  deleteItem,
  saveItem,
} from "#__fixtures__/unsent-annotation/zotero.ts";
import {
  answeredBy,
  departed,
  isSendable,
  saveRequest,
} from "#core/unsent-annotation/answers.ts";
import {
  checked,
  isTurnedDown,
  learned,
  nextTodo,
  senderStart,
  told,
  touched,
  turnedDownBeside,
  woken,
  wordOf,
} from "#core/unsent-annotation/delivery.ts";
import {
  answered,
  answeredForUnit,
  dropped,
  edited,
  erased,
  opened,
  retried,
  undeleted,
} from "#core/unsent-annotation/gestures.ts";
import {
  copyOf,
  created,
  hasQuestion,
  isCovered,
  shownFields,
} from "#core/unsent-annotation/model.ts";

const GROUP = 7;
const TRUTHS = [
  "edit",
  "no-permission",
  "group-read-only",
  "unreachable",
] as const;
type Truth = (typeof TRUTHS)[number];

/** The constants of a config. */
export interface Setting {
  readonly groupAt: readonly number[];
  readonly budget: number;
  readonly stuck: readonly number[];
}

interface Out {
  readonly i: number;
  readonly exchange: Exchange;
  readonly version: number;
  readonly under: number;
}

export interface World {
  readonly setting: Setting;
  readonly z: readonly Zotero[];
  readonly rec: readonly (UnsentAnnotation | null)[];
  readonly out: Out | null;
  readonly net: boolean;
  readonly truth: Truth;
  readonly news: boolean;
  readonly sender: SenderState;
  readonly undo: readonly UnitValue[];
  readonly typed: readonly number[];
  readonly left: number;
  readonly now: number;
}

const answerOf = (truth: Truth, serial: number, era: number): AccessAnswer => {
  const access: OnlineAccess = {
    userID: 1,
    library: { access: "edit", notes: true },
    groups: truth === "unreachable" ? {} : { [GROUP]: truth },
  };
  return { access: { kind: "known", access }, serial, era };
};

const beliefOf = ({ sender: { answer } }: World): Truth =>
  (answer.access.kind === "known" && answer.access.access.groups[GROUP]) ||
  "unreachable";

/** Longer than each wait, so each wait is over at the next step. */
const HOUR = 3_600_000;

export function starts(setting: Setting): World[] {
  const at = (text: string | null): Zotero => ({
    version: 1,
    item: text
      ? { version: 1, fields: { comment: text }, trashed: false }
      : null,
    writable: true,
    removedBy: null,
  });
  return ["base", null].flatMap((first) =>
    ["base", null].map((second) => ({
      setting,
      z: [at(first), at(second)],
      rec: [null, null],
      out: null,
      net: true,
      truth: "edit",
      news: false,
      sender: senderStart(answerOf("edit", 0, 0)),
      undo: [null, null],
      typed: [0, 0],
      left: setting.budget,
      now: 0,
    })),
  );
}

const isIn = (of: readonly number[], i: number) => of.includes(i + 1);

function identityOf({ setting }: World, i: number) {
  const key = i === 0 ? "AAAAAAAA" : "BBBBBBBB";
  const attachmentKey = isIn(setting.groupAt, i)
    ? `PDFPDFPDg${GROUP}`
    : "PDFPDFPD";
  return {
    key: key as NewAnnotationKey,
    target: 1,
    attachmentKey,
    type: "note",
  } satisfies AnnotationIdentity;
}

const wordAt = (world: World, record: UnsentAnnotation): LibraryWord =>
  wordOf(world.sender, record);

const setAt = <T>(of: readonly T[], i: number, value: T): T[] =>
  of.with(i, value);

const comment = (text: UnitValue) => ({ comment: text });

/** `unsent-annotations.ts`: a finished record goes, and the replica shows. */
const put = (
  world: World,
  i: number,
  next: UnsentAnnotation | null,
): World => ({
  ...world,
  rec: setAt(world.rec, i, next && isCovered(next, Infinity) ? null : next),
});

function gesture(
  world: World,
  i: number,
  next: UnsentAnnotation | null,
): World {
  const now = world.now + HOUR;
  const sender = touched(world.sender, identityOf(world, i), now);
  return { ...put(world, i, next), now, sender };
}

/** A step, or `null` where it cannot happen. */
type Next = World | null;

const spent = (world: World, next: Next): Next =>
  next && world.left > 0 ? { ...next, left: world.left - 1 } : null;

function userSteps(world: World, i: number): Next[] {
  const { z, rec, undo, typed, out } = world;
  const record = rec[i] ?? null;
  const item = z[i]!.item;
  const identity = identityOf(world, i);
  const turnedDown =
    record !== null && isTurnedDown(record, wordAt(world, record));
  const isQuestion = record && hasQuestion(record);
  const beside = { row: null, turnedDown };
  const fields = record ? shownFields(record, beside) : item?.fields;
  const shown = fields?.comment ?? null;
  const hold = () => record ?? opened(identity, item!);
  const withUndo = (next: World, text: UnitValue): World => ({
    ...next,
    undo: setAt(undo, i, text),
  });

  const type = (): Next => {
    if (typed[i]! >= 2 || shown === null) return null;
    const to = typed[i] === 0 ? "d1" : "d2";
    const edit = { unit: "comment", from: shown, to } as const;
    const next = edited(hold(), edit, beside);
    if (!next) return null;
    const after = withUndo(gesture(world, i, next), null);
    return { ...after, typed: setAt(typed, i, typed[i]! + 1) };
  };
  const create = (): Next => {
    const isFree = !record && !item && undo[i] === null && out?.i !== i;
    if (typed[i] !== 0 || !isFree || z[i]!.removedBy === "computer")
      return null;
    const next = gesture(world, i, created(identity, comment("d1")));
    return { ...next, typed: setAt(typed, i, 1) };
  };
  const erase = (): Next => {
    const isDeletedThere = record?.wish.kind === "deleted-there";
    if (shown === null || (isQuestion && !isDeletedThere)) return null;
    const held = hold();
    const whole = shownFields(held, { row: null, turnedDown: true });
    return withUndo(
      gesture(world, i, erased(held, null)),
      whole?.comment ?? null,
    );
  };
  const takeBack = (): Next => {
    const isGone = record ? record.wish.kind === "delete" : !item;
    if (undo[i] === null || isQuestion || !isGone) return null;
    const next = undeleted(identity, record, comment(undo[i]!));
    return withUndo(gesture(world, i, next), null);
  };
  const decide = (choice: "mine" | "zotero"): Next => {
    if (!record || !isQuestion) return null;
    const next =
      record.wish.kind === "save"
        ? answeredForUnit(record, "comment", choice)
        : answered(record, choice);
    const after = gesture(world, i, next);
    return choice === "mine" ? after : withUndo(after, null);
  };
  const keep = (): Next =>
    turnedDown && copyOf(record)
      ? withUndo(gesture(world, i, dropped(record)), null)
      : null;
  const discard = (): Next =>
    turnedDown || isQuestion ? withUndo(gesture(world, i, null), null) : null;
  const tryAgain = (): Next => {
    if (!turnedDown) return null;
    const now = world.now + HOUR;
    const all = rec.filter((of) => of !== null);
    const refused = turnedDownBeside(record, all, world.sender);
    return {
      ...world,
      now,
      rec: rec.map((of) => (of && refused.includes(of) ? retried(of) : of)),
      sender: refused.reduce(
        (sender, of) => touched(sender, of, now),
        world.sender,
      ),
    };
  };

  return [
    ...[type(), create(), erase(), takeBack(), tryAgain()].map((next) =>
      spent(world, next),
    ),
    decide("mine"),
    decide("zotero"),
    keep(),
    discard(),
  ];
}

const changeOf = (record: UnsentAnnotation | null): UnitChange | undefined =>
  record && "changes" in record.wish ? record.wish.changes.comment : undefined;

const requestOf = (record: UnsentAnnotation | null) =>
  record?.delivery.kind === "unanswered" ? record.delivery.request : null;

function computerSteps(world: World, i: number): Next[] {
  const { out, undo } = world;
  const before = world.z[i]!;
  const record = world.rec[i] ?? null;
  if (!before.item) return [];
  const version = before.version + 1;
  const at = (zotero: Zotero) =>
    spent(world, { ...world, z: setAt(world.z, i, zotero) });
  const request = requestOf(record);
  const sent = request === "delete" ? null : request?.comment;
  const change = changeOf(record);
  const answer = out?.i === i ? out.exchange.answer : null;
  // A former text again looks like a save that did not arrive: the model leaves it out.
  const former = [
    before.item.fields.comment,
    answer?.kind === "item" ? answer.item.fields.comment : null,
    record && copyOf(record)?.fields.comment,
    change?.seen,
    record?.wish.kind === "delete" ? record.wish.saw.comment : null,
    undo[i],
  ];
  // By chance, the computer can write what the user typed here too.
  const texts = ["c", "d1", "d2"].filter(
    (text) => ["c", change?.to, sent].includes(text) && !former.includes(text),
  );
  return [
    ...texts.map((text) => {
      const item = { version, fields: comment(text), trashed: false };
      return at({ ...before, version, item });
    }),
    at({ ...before, version, item: null, removedBy: "computer" }),
  ];
}

const timing = (now: number) => ({ now, pauseMs: null });

const learnedFrom = (world: World, out: Out, now: number): SenderState =>
  learned(
    world.sender,
    { ...out.exchange, record: identityOf(world, out.i), under: out.under },
    timing(now),
  );

function unheard(world: World, out: Out): World {
  const now = world.now + HOUR;
  const answer = { kind: "offline" } as const;
  const lost = { ...out, exchange: { ...out.exchange, answer } };
  return { ...world, now, out: null, sender: learnedFrom(world, lost, now) };
}

function accessSteps(world: World): Next[] {
  const { rec, net, out, sender, truth, news, setting } = world;
  const known = (given: Truth): World => {
    const { serial, era } = sender.answer;
    const answer = answerOf(given, serial + 1, era + 1);
    return { ...world, truth: given, sender: told(sender, answer) };
  };
  const isByKey = (of: Truth) => of === "edit" || of === "no-permission";
  const changes = TRUTHS.filter(
    (next) => next !== truth && setting.groupAt.length > 0,
  ).map((next) => {
    const isListed =
      next !== "unreachable" && !(isByKey(next) && isByKey(truth));
    return {
      ...world,
      truth: next,
      news: truth === "unreachable" || news || isListed,
    };
  });
  const isBlocked = rec.some((of) => of && isTurnedDown(of, wordAt(world, of)));
  const given = truth === "no-permission" ? "edit" : truth;
  const start = {
    ...world,
    out: null,
    undo: [null, null],
    sender: senderStart(sender.answer),
    news: true,
  };
  return [
    ...changes.map((next) => spent(world, next)),
    spent(world, start),
    net
      ? spent(world, { ...(out ? unheard(world, out) : world), net: false })
      : { ...world, net: true },
    sender.doubts.size > 0
      ? spent(world, { ...world, sender: woken(sender) })
      : null,
    net && news && truth !== "unreachable"
      ? { ...known(truth), news: false }
      : null,
    net && isBlocked ? spent(world, known(given)) : null,
  ];
}

function senderSteps(before: World): Next[] {
  if (!before.net || before.out) return [];
  const world = { ...before, now: before.now + HOUR };
  const { rec, sender, truth, now, setting } = world;
  const records = rec.filter((of) => of !== null);
  const todo = nextTodo(records, sender, now);
  if (todo.kind === "wait") return [];
  const { record } = todo;
  const i = rec.indexOf(record);
  if (todo.kind === "check-access") {
    const { serial, era } = sender.answer;
    const answers = [answerOf(truth, serial + 1, era), null];
    const [answer, lost] = answers.map((answer) => ({
      ...world,
      sender: checked(sender, { record, answer }, timing(now)),
    }));
    return [answer!, spent(world, lost!)];
  }
  const { step } = todo;
  const arrived = requested(world, i, step);
  const isStuckRead = isIn(setting.stuck, i) && step === "read";
  const failed = { step, answer: { kind: "failed" } } as const;
  return [
    arrived,
    spent(world, unheard({ ...world, rec: arrived.rec }, arrived.out!)),
    spent(world, unheard(arrived, arrived.out!)),
    isStuckRead
      ? { ...arrived, out: { ...arrived.out!, exchange: failed } }
      : null,
  ];
}

function requested(world: World, i: number, step: NextStep): World {
  const { setting, truth, sender, z, rec } = world;
  const record = rec[i]!;
  const zotero = z[i]!;
  const gives = isIn(setting.groupAt, i) ? truth : "edit";
  const sent = (next: Zotero, exchange: Exchange): World => ({
    ...world,
    z: setAt(z, i, next),
    rec:
      step === "read" || !isSendable(record)
        ? rec
        : setAt(rec, i, departed(record)),
    out: {
      i,
      exchange,
      version: next.version,
      under: sender.answer.serial,
    },
  });
  if (step === "read") {
    const { item, version } = zotero;
    if (gives === "unreachable")
      return sent(zotero, { step, answer: { kind: "forbidden" } });
    return sent(zotero, {
      step,
      answer: item
        ? { kind: "item", item }
        : { kind: "no-item", libraryVersion: version },
    });
  }
  if (isIn(setting.stuck, i))
    return sent(zotero, { step, answer: { kind: "failed" } });
  const { wish } = record;
  const there = { ...zotero, writable: gives === "edit" };
  const [next, reply] =
    wish.kind === "save"
      ? saveItem(there, saveRequest({ ...record, wish }))
      : deleteItem(there, copyOf(record)!.version);
  const answers: Record<typeof reply.kind, () => WriteAnswer> = {
    saved: () => ({ kind: "item", item: next.item! }),
    deleted: () => ({ kind: "no-item", libraryVersion: next.version }),
    stale: () => ({ kind: "other-version" }),
    refused: () => ({ kind: "forbidden" }),
  };
  return sent(next, { step, answer: answers[reply.kind]() });
}

function received(world: World): Next {
  const { out, rec } = world;
  if (!out) return null;
  const now = world.now + HOUR;
  const base = {
    ...world,
    out: null,
    now,
    sender: learnedFrom(world, out, now),
  };
  const record = rec[out.i];
  return record ? put(base, out.i, answeredBy(record, out.exchange)) : base;
}

export const nexts = (world: World): World[] =>
  [
    ...[0, 1].flatMap((i) => [
      ...userSteps(world, i),
      ...computerSteps(world, i),
    ]),
    ...accessSteps(world),
    ...senderSteps(world),
    received(world),
  ].filter((next) => next !== null);

function lateOf({ rec: [first, second], sender: { pace } }: World) {
  if (!first || !second) return 0;
  const dueAt = ({ key }: UnsentAnnotation) => pace.get(key)?.dueAt ?? 0;
  return dueAt(first) > dueAt(second) ? 1 : 2;
}

const textOf = (value: UnitValue | undefined) => value ?? "-";

function recordInModel(world: World, i: number) {
  const record = world.rec[i] ?? null;
  const change = changeOf(record);
  const request = requestOf(record);
  const copy: ServerCopy | null = record && copyOf(record);
  const deletion = record?.wish.kind === "delete" ? record.wish : null;
  const noCopy = record?.server === "never-sent" ? "never" : "unknown";
  const kinds = {
    "deleted-there": "gone",
    save: "save",
    delete: "delete",
    absent: "absent",
  };
  const deliveries = {
    unanswered: "open",
    rejected: "rejected",
    ready: "ready",
    refused: "refused",
  };
  return {
    w: record ? kinds[record.wish.kind] : "none",
    copy: copy ? textOf(copy.fields.comment) : record ? noCopy : "-",
    stale: copy !== null && world.z[i]!.item?.version !== copy.version,
    seen: textOf(change?.seen),
    to: textOf(change?.to),
    th: textOf(change?.theirs?.value),
    before: deletion ? kinds[deletion.before] : "-",
    saw: textOf(deletion?.saw.comment),
    dth: textOf(deletion?.theirs?.comment),
    dl: record ? deliveries[record.delivery.kind] : "ready",
    req: request === "delete" ? "delete" : textOf(request?.comment),
  };
}

/** The variables of the model that are not ghosts. */
export function inModel(world: World): Record<string, unknown> {
  const { z, rec, out, sender, setting } = world;
  const { serial } = sender.answer;
  const doubt = sender.doubts.get(GROUP);
  const answer = out?.exchange.answer;
  return {
    z: z.map(
      ({ item, removedBy }) =>
        item?.fields.comment ?? (removedBy === "computer" ? "removed" : "none"),
    ),
    rec: rec.map((_record, i) => recordInModel(world, i)),
    out: {
      i: out ? out.i + 1 : 0,
      rq: out?.exchange.step ?? "-",
      ans: answer?.kind ?? "-",
      item: answer?.kind === "item" ? textOf(answer.item.fields.comment) : "-",
      stale: out !== null && z[out.i]!.version !== out.version,
      old: out !== null && out.under !== serial,
    },
    net: world.net,
    truth: world.truth,
    news: world.news,
    bel: beliefOf(world),
    doubt: doubt === undefined ? "no" : doubt === serial ? "ask" : "refusing",
    touched: rec.map(
      (record, i) =>
        record !== null &&
        isIn(setting.groupAt, i) &&
        sender.pace.get(record.key)?.changedUnder === serial,
    ),
    late: lateOf(world),
    undo: world.undo.map(textOf),
    typed: world.typed,
    left: world.left,
  };
}
