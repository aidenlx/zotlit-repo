import type { LibraryWord } from "#core/unsent-annotation/delivery.ts";
import type { Choice } from "#core/unsent-annotation/gestures.ts";
import type {
  ServerCopy,
  Unit,
  UnitFields,
  UnitValue,
  UnsentAnnotation,
} from "#core/unsent-annotation/model.ts";

import type { Answer, Zotero } from "./zotero.ts";
import { deleteItem, liveItem, saveItem } from "./zotero.ts";

import {
  answeredBy,
  questionUpdatedByRow,
  departed,
  isSendable,
  saveRequest,
} from "#core/unsent-annotation/answers.ts";
import { isTurnedDown, statusOf } from "#core/unsent-annotation/delivery.ts";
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
import { markUnit } from "#core/unsent-annotation/mark.ts";
import {
  created,
  hasQuestion,
  isCovered,
  newestCopy,
  nextStep,
  shownFields,
  unitsOf,
  valueOf,
} from "#core/unsent-annotation/model.ts";
import { newAnnotationKey } from "#core/unsent-annotation/new-key.ts";
import { textSessionEdit } from "#obsidian/annotation-repository/online/editors.ts";

const UNITS = ["mark", "color", "comment", "tag:t"] as const;
const FIRST_FIELDS: UnitFields = {
  mark: markUnit({ position: "", sortIndex: "", pageLabel: "1", text: "" }),
  color: "red",
  comment: "old",
  "tag:t": "t",
};
const FIRST_COMMENT = valueOf(FIRST_FIELDS, "comment");
const IDENTITY = {
  key: newAnnotationKey(() => 0, null),
  target: 1,
  attachmentKey: "ATTACHMT",
  type: "highlight",
} as const;

interface Replica {
  readonly version: number;
  readonly row: ServerCopy | null;
}

interface Want {
  readonly value: UnitValue;
  readonly isNewToZotero: boolean;
}

type Wants = Readonly<Partial<Record<Unit, Want>>>;

export interface World {
  readonly zotero: Zotero;
  readonly replica: Replica;
  readonly download: Replica | null;
  readonly record: UnsentAnnotation | null;
  readonly closedTo: "writes" | "all" | null;
  readonly answer: Answer | null;
  readonly editor: { readonly baseline: UnitValue; readonly stored: UnitValue };
  readonly deviceTexts: number;
  readonly computerTexts: number;
  readonly wants: Wants;
  readonly fieldsAtDelete: UnitFields | null;
  readonly unseenChanges: readonly (Unit | "trash")[];
  readonly wasTrashed: boolean;
}

export type WorldEvent = (world: World) => World | null;

const wantsOf = (fields: UnitFields, isNewToZotero: boolean): Wants =>
  Object.fromEntries(
    UNITS.map((unit) => [unit, { value: valueOf(fields, unit), isNewToZotero }]),
  );

const FIRST_ITEM = { version: 1, fields: FIRST_FIELDS, trashed: false };

export const SYNCED_MARK: World = {
  zotero: { version: 1, item: FIRST_ITEM, writable: true, removedBy: null },
  replica: { version: 1, row: FIRST_ITEM },
  download: null,
  record: null,
  closedTo: null,
  answer: null,
  editor: { baseline: FIRST_COMMENT, stored: FIRST_COMMENT },
  deviceTexts: 0,
  computerTexts: 0,
  wants: {},
  fieldsAtDelete: null,
  unseenChanges: [],
  wasTrashed: false,
};

export const NEW_MARK: World = {
  ...SYNCED_MARK,
  zotero: { ...SYNCED_MARK.zotero, item: null },
  replica: { version: 1, row: null },
  record: created(IDENTITY, FIRST_FIELDS),
  wants: wantsOf(FIRST_FIELDS, true),
};

const wordFor = (
  { closedTo }: Pick<World, "closedTo">,
  record: UnsentAnnotation,
): LibraryWord =>
  closedTo === "all" || (closedTo === "writes" && nextStep(record) !== "read")
    ? "library-read-only"
    : "open";

const besideOf = (world: World, record: UnsentAnnotation) => ({
  row: rowOf(world),
  turnedDown: isTurnedDown(record, wordFor(world, record)),
});

const rowOf = ({ replica: { row } }: World) => (row?.trashed ? null : row);

function recordOf(world: World): UnsentAnnotation | null {
  const row = rowOf(world);
  return world.record ?? (row && opened(IDENTITY, row));
}

function shownIn(world: World): UnitFields | null {
  const { record } = world;
  return record
    ? shownFields(record, besideOf(world, record))
    : (rowOf(world)?.fields ?? null);
}

const isDownloaded = ({ replica }: World) => replica.version > 0;

const isComputers = (value: UnitValue) =>
  value?.startsWith("computer") === true;

const theirsOf = (record: UnsentAnnotation | null, unit: Unit) =>
  record?.wish.kind === "save" ? record.wish.changes[unit]?.theirs : undefined;

const put = (world: World, record: UnsentAnnotation): World => ({
  ...world,
  record: isCovered(record, world.replica.version) ? null : record,
});

const requestOf = ({ delivery }: UnsentAnnotation): UnitFields | null =>
  delivery.kind === "unanswered" && delivery.request !== "delete"
    ? delivery.request
    : null;

function write(
  world: World,
  edit: { unit: Unit; from: UnitValue; to: UnitValue },
): World | null {
  const record = recordOf(world);
  if (!record || edit.from === edit.to || !isDownloaded(world)) return null;
  const row = rowOf(world);
  const next = edited(record, edit, besideOf(world, record));
  if (!next) return null;
  const isNewToZotero = [newestCopy(record, row)?.fields, requestOf(record)].every(
    (fields) => valueOf(fields ?? {}, edit.unit) !== edit.to,
  );
  return {
    ...put(world, next),
    fieldsAtDelete: null,
    wants: { ...world.wants, [edit.unit]: { value: edit.to, isNewToZotero } },
  };
}

function writeComment(
  world: World,
  { from, to, baseline }: { from: UnitValue; to: UnitValue; baseline: UnitValue },
): World | null {
  const next = write(world, { unit: "comment", from, to });
  return next && { ...next, editor: { baseline, stored: to } };
}

function type(
  world: World,
  { from, baseline }: { from: UnitValue; baseline: UnitValue },
): World | null {
  const deviceTexts = world.deviceTexts + 1;
  const to = `device ${deviceTexts}`;
  const next = writeComment(world, { from, to, baseline });
  return next && { ...next, deviceTexts };
}

function withUnseenComment(world: World): World {
  const isBehind =
    valueOf(shownIn(world) ?? {}, "comment") !== world.editor.stored;
  return isBehind
    ? { ...world, unseenChanges: [...world.unseenChanges, "comment"] }
    : world;
}

function filterWants(
  wants: Wants,
  keep: (want: Want, unit: Unit) => boolean,
): Wants {
  return Object.fromEntries(
    unitsOf(wants).flatMap((unit) => {
      const want = wants[unit]!;
      return keep(want, unit) ? [[unit, want]] : [];
    }),
  );
}

const wantsShown = (shown: UnitFields): Wants =>
  filterWants(wantsOf(shown, false), ({ value }) => !isComputers(value));

const decide =
  (choice: Choice): WorldEvent =>
  (world) => {
    const { record, wants, unseenChanges } = world;
    if (!record || !hasQuestion(record)) return null;
    const { wish } = record;
    if (wish.kind === "save") {
      const unit = unitsOf(wish.changes).find((of) => theirsOf(record, of))!;
      const { [unit]: _answered, ...others } = wants;
      const mine = { value: wish.changes[unit]!.to, isNewToZotero: true };
      return {
        ...put(world, answeredForUnit(record, unit, choice)),
        wants: choice === "mine" ? { ...others, [unit]: mine } : others,
        unseenChanges: unseenChanges.filter((of) => of !== unit),
      };
    }
    const next = put(world, answered(record, choice));
    if (choice === "zotero")
      return {
        ...next,
        fieldsAtDelete: null,
        wants: wish.kind === "delete" ? wants : {},
      };
    return wish.kind === "deleted-there"
      ? { ...next, wants: { ...wantsShown(shownIn(world)!), ...wants } }
      : next;
  };

function withWrite(
  world: World,
  record: UnsentAnnotation,
  [zotero, answer]: readonly [Zotero, Answer],
): World {
  const next = { ...world, zotero, record, answer };
  const [before, after] = [world.zotero.item, zotero.item];
  if (after && valueOf(after.fields, "mark") === null)
    throw new Error("Zotero gets a mark with no position");
  if (!before || before === after || (before.trashed && !after)) return next;
  const goes = world.unseenChanges.some((of) =>
    of === "trash"
      ? !after?.trashed
      : !after || valueOf(after.fields, of) !== valueOf(before.fields, of),
  );
  if (goes) throw new Error("a change on the computer goes with no question");
  return next;
}

const send =
  (arrives: boolean): WorldEvent =>
  (world) => {
    const { record, zotero, answer } = world;
    if (answer || !record || !isSendable(record)) return null;
    const { wish, server } = record;
    const step = nextStep(record);
    if (step === null || (step === "read" && !arrives)) return null;
    if (wordFor(world, record) !== "open") return null;
    if (step === "read") {
      const { item, version: libraryVersion } = zotero;
      const answer = item
        ? ({ kind: "item", item } as const)
        : ({ kind: "no-item", libraryVersion } as const);
      return put(world, answeredBy(record, { step, answer }));
    }
    const out = departed(record);
    if (!arrives) return { ...world, record: out };
    if (wish.kind === "save") {
      const request = saveRequest({ ...record, wish });
      return withWrite(world, out, saveItem(zotero, request));
    }
    if (typeof server === "string")
      throw new Error("a delete goes out with no version");
    return withWrite(world, out, deleteItem(zotero, server.version));
  };

const writeOnComputer =
  (unit: Unit): WorldEvent =>
  (world) => {
    const before = liveItem(world.zotero);
    if (!before) return null;
    const { [unit]: want, ...others } = world.wants;
    const computerTexts = world.computerTexts + 1;
    const version = world.zotero.version + 1;
    const item = {
      ...before,
      version,
      fields: { ...before.fields, [unit]: `computer ${computerTexts}` },
    };
    const hadIt = want?.value === valueOf(before.fields, unit);
    return {
      ...world,
      zotero: { ...world.zotero, version, item },
      computerTexts,
      wants: hadIt ? others : world.wants,
      unseenChanges: [...world.unseenChanges.filter((of) => of !== unit), unit],
    };
  };

function removeOnComputer(world: World, toTrash: boolean): World | null {
  const { item } = world.zotero;
  if (!item) return null;
  const before = liveItem(world.zotero);
  const version = world.zotero.version + 1;
  return {
    ...world,
    zotero: {
      ...world.zotero,
      version,
      item: toTrash ? { ...item, version, trashed: true } : null,
      removedBy: "computer",
    },
    wants: filterWants(
      world.wants,
      ({ value }, unit) => !before || value !== valueOf(before.fields, unit),
    ),
    unseenChanges: toTrash ? [...world.unseenChanges, "trash"] : [],
    wasTrashed: world.wasTrashed || toTrash,
  };
}

export const EVENTS = {
  type: (world) => {
    const shown = shownIn(world);
    if (!shown) return null;
    const from = valueOf(shown, "comment");
    return type(world, { from, baseline: from });
  },
  typeInOpenEditor: (world) => {
    const { baseline, stored } = world.editor;
    return type(withUnseenComment(world), { from: stored, baseline });
  },
  typeOldText: (world) => {
    const shown = shownIn(world);
    if (!shown) return null;
    const from = valueOf(shown, "comment");
    return writeComment(world, { from, to: FIRST_COMMENT, baseline: from });
  },
  undoText: (world) => {
    const { baseline, stored } = world.editor;
    const shown = shownIn(world);
    if (!shown || stored === baseline) return null;
    const comment = valueOf(shown, "comment");
    const { before, after: left } = textSessionEdit(
      "comment",
      { baseline: baseline ?? "", stored: stored ?? "" },
      { comment, text: null },
    );
    if (left.comment !== comment) return null;
    return writeComment(withUnseenComment(world), {
      from: comment,
      to: before.comment,
      baseline,
    });
  },
  changeTag: (world) => {
    const shown = shownIn(world);
    const from = valueOf(shown ?? {}, "tag:t");
    const to = from === null ? "t" : null;
    return shown && write(world, { unit: "tag:t", from, to });
  },
  erase: (world) => {
    const record = recordOf(world);
    const shown = shownIn(world);
    if (!record || !shown || !isDownloaded(world)) return null;
    return {
      ...put(world, erased(record, rowOf(world))),
      fieldsAtDelete: shown,
      wants: { ...wantsShown(shown), ...world.wants },
    };
  },
  undoErase: (world) => {
    const { fieldsAtDelete, record } = world;
    if (!fieldsAtDelete || !isDownloaded(world) || (!record && rowOf(world)))
      return null;
    return {
      ...put(world, undeleted(IDENTITY, record, fieldsAtDelete)),
      fieldsAtDelete: null,
    };
  },
  keepMine: decide("mine"),
  keepZoteros: decide("zotero"),
  send: send(true),
  loseRequest: send(false),
  /** Zotero also refuses the read of a left group that is not public. */
  askLeftGroup: (world) => {
    const { zotero, answer, record } = world;
    if (zotero.writable || answer || !record || !isSendable(record))
      return null;
    const step = nextStep(record);
    if (!step || wordFor(world, record) !== "open") return null;
    const out = step === "read" ? record : departed(record);
    const next = answeredBy(out, { step, answer: { kind: "forbidden" } });
    return put({ ...world, closedTo: "all" }, next);
  },
  refuseThis: (world) => {
    const { answer, record } = world;
    if (answer || !record || !isSendable(record)) return null;
    const step = nextStep(record);
    if (!step || step === "read" || wordFor(world, record) !== "open")
      return null;
    const refusal = { kind: "too-large" } as const;
    const refused = { kind: "refused", refusal } as const;
    return put(world, answeredBy(departed(record), { step, answer: refused }));
  },
  tryAgain: (world) =>
    world.record?.delivery.kind === "refused"
      ? put(world, retried(world.record))
      : null,
  receive: (world) => {
    const { answer, record } = world;
    if (!answer) return null;
    const next = { ...world, answer: null };
    // The user discarded the annotation while the request was out.
    if (!record) return next;
    const step = requestOf(record) ? "save" : "delete";
    switch (answer.kind) {
      case "saved": {
        const { item } = answer;
        return put(
          next,
          answeredBy(record, { step, answer: { kind: "item", item } }),
        );
      }
      case "deleted": {
        const libraryVersion = answer.version;
        const gone = { kind: "no-item", libraryVersion } as const;
        return put(next, answeredBy(record, { step, answer: gone }));
      }
      case "refused":
        return put(
          { ...next, closedTo: "writes" },
          answeredBy(record, { step, answer: { kind: "forbidden" } }),
        );
      case "stale":
        return put(
          next,
          answeredBy(record, { step, answer: { kind: "other-version" } }),
        );
    }
  },
  loseAnswer: (world) => world.answer && { ...world, answer: null },
  startDownload: (world) => {
    const { version, item } = world.zotero;
    return world.download
      ? null
      : { ...world, download: { version, row: item } };
  },
  completeDownload: (world) => {
    if (!world.download) return null;
    const next = { ...world, replica: world.download, download: null };
    return next.record
      ? put(next, questionUpdatedByRow(next.record, rowOf(next)))
      : next;
  },
  rebuildReplica: (world) => ({
    ...world,
    replica: { version: 0, row: null },
    download: null,
  }),
  changeAccess: (world) => {
    const writable = !world.zotero.writable;
    return { ...world, closedTo: null, zotero: { ...world.zotero, writable } };
  },
  giveUp: (world) => {
    const { record } = world;
    if (!record || !isTurnedDown(record, wordFor(world, record))) return null;
    const next = put(world, dropped(record));
    return record.wish.kind === "delete"
      ? { ...next, fieldsAtDelete: null }
      : { ...next, wants: {} };
  },
  /** The PDF is gone, so the user can only discard what does not go. */
  discard: (world) => {
    const { record } = world;
    const status = record && statusOf(record, wordFor(world, record));
    if (!status || status.kind === "waiting") return null;
    const absent = { ...record, wish: { kind: "absent" } } as const;
    return { ...put(world, absent), fieldsAtDelete: null, wants: {} };
  },
  commentOnComputer: writeOnComputer("comment"),
  colorOnComputer: writeOnComputer("color"),
  deleteOnComputer: (world) => removeOnComputer(world, false),
  /** Once: a second time can meet a save that answers the first time. */
  trashOnComputer: (world) =>
    world.wasTrashed ? null : removeOnComputer(world, true),
  restoreOnComputer: (world) => {
    const { item } = world.zotero;
    if (!item?.trashed) return null;
    const version = world.zotero.version + 1;
    return {
      ...world,
      zotero: {
        ...world.zotero,
        version,
        item: { ...item, version, trashed: false },
      },
      ...(world.fieldsAtDelete && { fieldsAtDelete: null, wants: {} }),
      unseenChanges: world.unseenChanges.filter((of) => of !== "trash"),
    };
  },
} satisfies Readonly<Record<string, WorldEvent>>;

const hasWants = (
  { record, wants }: World,
  fields: UnitFields | null,
): boolean =>
  unitsOf(wants).every((unit) => {
    const { value, isNewToZotero } = wants[unit]!;
    return [
      valueOf(fields ?? {}, unit),
      theirsOf(record, unit)?.value ?? null,
    ].some((now) => now === value || (!isNewToZotero && isComputers(now)));
  });

function withSeen(world: World): World {
  const { record, zotero, wants } = world;
  const shown = shownIn(world);
  const isSeen = (of: Unit | "trash") =>
    of === "trash"
      ? record?.wish.kind === "deleted-there"
      : shown !== null &&
        valueOf(shown, of) === valueOf(zotero.item?.fields ?? {}, of);
  const hasNew = unitsOf(wants).some(
    (unit) => wants[unit]!.isNewToZotero && wants[unit]!.value !== null,
  );
  return {
    ...world,
    unseenChanges: world.unseenChanges.filter((of) => !isSeen(of)),
    wants: zotero.removedBy === "computer" && !hasNew ? {} : wants,
  };
}

function checkThatEditsStartFromTheScreen(world: World): void {
  const record = recordOf(world);
  const shown = shownIn(world);
  if (!record || !shown) return;
  const beside = besideOf(world, record);
  for (const unit of UNITS) {
    const edit = { unit, from: valueOf(shown, unit), to: "probe" };
    const next = edited(record, edit, beside);
    const nextShown = next && shownFields(next, beside);
    if (!nextShown) continue;
    const isKept = UNITS.every(
      (of) =>
        valueOf(nextShown, of) === (of === unit ? "probe" : valueOf(shown, of)),
    );
    if (!isKept)
      throw new Error("an edit starts from values that the screen does not show");
  }
}

function checkThatTheStatusIsTrue(world: World): void {
  const { record, closedTo, zotero, fieldsAtDelete } = world;
  if (!record) return;
  const status = statusOf(record, wordFor(world, record));
  const isLost = record.delivery.kind === "unanswered";
  if (status?.kind === "refused" && isLost && closedTo !== "all")
    throw new Error("the screen says no, and Zotero can have the change");
  if (status) return;
  const item = liveItem(zotero);
  const isTrue = fieldsAtDelete
    ? item === null
    : hasWants(world, item?.fields ?? null);
  if (!isTrue) throw new Error("the screen says that Zotero has it");
}

function stepped(world: World, event: WorldEvent): World | null {
  const reached = event(world);
  return reached && withSeen(reached);
}

function after(world: World, event: WorldEvent): World | null {
  const next = stepped(world, event);
  return next && checked(next);
}

function checked(next: World): World {
  if (!isDownloaded(next)) return next;
  const { record, fieldsAtDelete } = next;
  const shown = shownIn(next);
  const asks = record !== null && hasQuestion(record);
  const isRefused =
    record?.wish.kind === "delete" && besideOf(next, record).turnedDown;
  checkThatEditsStartFromTheScreen(next);
  checkThatTheStatusIsTrue(next);
  if (asks && !shown) throw new Error("a question is on a hidden mark");
  if (!fieldsAtDelete && !hasWants(next, shown))
    throw new Error("a change of the user goes from the screen");
  if (fieldsAtDelete && shown && !asks && !isRefused)
    throw new Error("a deleted mark comes back");
  return next;
}

export const OPEN_EDITOR: World = [
  EVENTS.type,
  EVENTS.send,
  EVENTS.receive,
].reduce((world, event) => after(world, event)!, SYNCED_MARK);

function checkThatWorkArrives(start: World, provenRounds: Set<string>): void {
  let world = after(start, EVENTS.receive) ?? start;
  if (!world.zotero.writable) world = after(world, EVENTS.changeAccess)!;
  world = { ...world, closedTo: null };
  let previousRoundStart: string | null = null;
  for (let round = 0; round < 8; round += 1) {
    const roundStart = JSON.stringify(world);
    if (roundStart === previousRoundStart) break;
    previousRoundStart = roundStart;
    const provenRound = `${round} ${roundStart}`;
    if (provenRounds.has(provenRound)) return;
    provenRounds.add(provenRound);
    for (const event of [
      EVENTS.receive,
      EVENTS.keepMine,
      EVENTS.tryAgain,
      EVENTS.send,
      EVENTS.startDownload,
      EVENTS.completeDownload,
    ])
      world = after(world, event) ?? world;
  }
  if (world.record) throw new Error("a record stays");
  const fields = liveItem(world.zotero)?.fields ?? null;
  const isDone = world.fieldsAtDelete
    ? fields === null
    : hasWants(world, fields);
  if (!isDone) throw new Error("Zotero does not get what the user wants");
}

export function shortestLoss(
  start: World,
  events: Readonly<Record<string, WorldEvent>>,
  length: number,
): { readonly order: string; readonly loss: unknown } | null {
  const reached = new Set<string>();
  const provenRounds = new Set<string>();
  let ends: { world: World; order: string }[] = [{ world: start, order: "" }];
  for (let step = 0; step < length; step += 1) {
    const nextEnds: typeof ends = [];
    for (const { world, order: before } of ends)
      for (const [name, event] of Object.entries(events)) {
        const order = before === "" ? name : `${before} > ${name}`;
        try {
          const next = stepped(world, event);
          const id = JSON.stringify(next);
          if (!next || reached.has(id)) continue;
          reached.add(id);
          checked(next);
          checkThatWorkArrives(next, provenRounds);
          nextEnds.push({ world: next, order });
        } catch (loss) {
          return { order, loss };
        }
      }
    ends = nextEnds;
  }
  return null;
}
