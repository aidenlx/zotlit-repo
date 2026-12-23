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
  departed,
  found,
  isSendable,
  missing,
  refusedBy,
  saved,
  saveRequest,
} from "#core/unsent-annotation/answers.ts";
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
  created,
  hasQuestion,
  isCovered,
  nextStep,
  shownFields,
  unitsOf,
  valueOf,
} from "#core/unsent-annotation/model.ts";
import { newAnnotationKey } from "#core/unsent-annotation/new-key.ts";

const UNITS = ["mark", "color", "comment", "tag:t"] as const;
const FIRST_FIELDS: UnitFields = {
  mark: "page 1",
  color: "red",
  comment: "old",
  "tag:t": "t",
};
const IDENTITY = {
  key: newAnnotationKey(() => 0, null),
  userID: 1,
  attachmentKey: "ATTACHMT",
  type: "highlight",
} as const;

interface Replica {
  /** 0: the first download is not complete. */
  readonly version: number;
  readonly row: ServerCopy | null;
}

interface Want {
  readonly value: UnitValue;
  /** `false`: Zotero had the value before, so a value of the computer can replace it. */
  readonly isNew: boolean;
}

type Wants = Readonly<Partial<Record<Unit, Want>>>;

/** One annotation in Zotero and on one device, and what the user of the device expects. */
export interface World {
  readonly zotero: Zotero;
  readonly replica: Replica;
  readonly download: Replica | null;
  readonly record: UnsentAnnotation | null;
  readonly answer: Answer | null;
  /** The text of an editor that stays open while Zotero changes. */
  readonly editor: UnitValue;
  readonly deviceTexts: number;
  readonly computerTexts: number;
  readonly wants: Wants;
  /** What the mark showed at the delete. `null`: the user wants the mark. */
  readonly deleted: UnitFields | null;
  /** What the computer changed since the user saw it. */
  readonly unseen: readonly (Unit | "trash")[];
  readonly wasTrashed: boolean;
}

export type WorldEvent = (world: World) => World | null;

const wantsOf = (fields: UnitFields, isNew: boolean): Wants =>
  Object.fromEntries(
    UNITS.map((unit) => [unit, { value: valueOf(fields, unit), isNew }]),
  );

const FIRST_ITEM = { version: 1, fields: FIRST_FIELDS, trashed: false };

export const SYNCED_MARK: World = {
  zotero: { version: 1, item: FIRST_ITEM, writable: true, removedBy: null },
  replica: { version: 1, row: FIRST_ITEM },
  download: null,
  record: null,
  answer: null,
  editor: valueOf(FIRST_FIELDS, "comment"),
  deviceTexts: 0,
  computerTexts: 0,
  wants: {},
  deleted: null,
  unseen: [],
  wasTrashed: false,
};

export const NEW_MARK: World = {
  ...SYNCED_MARK,
  zotero: { ...SYNCED_MARK.zotero, item: null },
  replica: { version: 1, row: null },
  record: created(IDENTITY, FIRST_FIELDS),
  wants: wantsOf(FIRST_FIELDS, true),
};

const rowOf = ({ replica: { row } }: World) => (row?.trashed ? null : row);

function recordOf(world: World): UnsentAnnotation | null {
  const row = rowOf(world);
  return world.record ?? (row && opened(IDENTITY, row));
}

function shownIn(world: World): UnitFields | null {
  const row = rowOf(world);
  return world.record ? shownFields(world.record, row) : (row?.fields ?? null);
}

const isDownloaded = ({ replica }: World) => replica.version > 0;

const isComputers = (value: UnitValue) => value?.startsWith("computer") === true;

const theirsOf = (record: UnsentAnnotation | null, unit: Unit) =>
  record?.wish.kind === "save" ? record.wish.changes[unit]?.theirs : undefined;

const put = (world: World, record: UnsentAnnotation): World => ({
  ...world,
  record: isCovered(record, world.replica.version) ? null : record,
});

function write(
  world: World,
  edit: { unit: Unit; from: UnitValue; to: UnitValue },
): World | null {
  const record = recordOf(world);
  if (!record || edit.from === edit.to || !isDownloaded(world)) return null;
  const next = edited(record, edit, rowOf(world));
  if (!next) return null;
  const takesZoteros =
    record.wish.kind === "delete" && record.wish.theirs !== null;
  const isNew = edit.to !== valueOf(FIRST_FIELDS, edit.unit);
  return {
    ...put(world, next),
    deleted: null,
    wants: {
      ...(!takesZoteros && world.wants),
      [edit.unit]: { value: edit.to, isNew },
    },
  };
}

function type(world: World, from: UnitValue): World | null {
  const editor = `device ${world.deviceTexts + 1}`;
  const next = write(world, { unit: "comment", from, to: editor });
  return next && { ...next, editor, deviceTexts: world.deviceTexts + 1 };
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

/** A value of the computer is not a wish of this user. */
const wantsShown = (shown: UnitFields): Wants =>
  filterWants(wantsOf(shown, false), ({ value }) => !isComputers(value));

const decide =
  (choice: Choice): WorldEvent =>
  (world) => {
    const { record, wants, unseen } = world;
    if (!record || !hasQuestion(record)) return null;
    const { wish } = record;
    if (wish.kind === "save") {
      const unit = unitsOf(wish.changes).find((of) => theirsOf(record, of))!;
      const { [unit]: _answered, ...others } = wants;
      const mine = { value: wish.changes[unit]!.to, isNew: true };
      return {
        ...put(world, answeredForUnit(record, unit, choice)),
        wants: choice === "mine" ? { ...others, [unit]: mine } : others,
        unseen: unseen.filter((of) => of !== unit),
      };
    }
    const next = put(world, answered(record, choice));
    if (choice === "zotero") return { ...next, deleted: null, wants: {} };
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
  const goes = world.unseen.some((of) =>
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
    if (step === "read")
      return put(
        world,
        zotero.item
          ? found(record, zotero.item)
          : missing(record, zotero.version),
      );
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
      unseen: [...world.unseen.filter((of) => of !== unit), unit],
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
    unseen: toTrash ? [...world.unseen, "trash"] : [],
    wasTrashed: world.wasTrashed || toTrash,
  };
}

/** Each one gives `null` when it cannot happen. */
export const EVENTS = {
  type: (world) => {
    const shown = shownIn(world);
    return shown && type(world, valueOf(shown, "comment"));
  },
  typeInOpenEditor: (world) => {
    const { editor, unseen } = world;
    const isBehind = valueOf(shownIn(world) ?? {}, "comment") !== editor;
    return type(
      isBehind ? { ...world, unseen: [...unseen, "comment"] } : world,
      editor,
    );
  },
  typeOldText: (world) => {
    const shown = shownIn(world);
    const editor = valueOf(FIRST_FIELDS, "comment");
    const from = valueOf(shown ?? {}, "comment");
    const next = shown && write(world, { unit: "comment", from, to: editor });
    return next && { ...next, editor };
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
      deleted: shown,
      wants: { ...wantsShown(shown), ...world.wants },
    };
  },
  undoErase: (world) => {
    const { deleted, record } = world;
    if (!deleted || !isDownloaded(world) || (!record && rowOf(world)))
      return null;
    return {
      ...put(world, undeleted(IDENTITY, record, deleted)),
      deleted: null,
    };
  },
  keepMine: decide("mine"),
  keepZoteros: decide("zotero"),
  send: send(true),
  loseRequest: send(false),
  receive: (world) => {
    const { answer, record } = world;
    if (!answer) return null;
    if (!record || !isSendable(record))
      throw new Error("an answer has no record");
    const next = { ...world, answer: null };
    switch (answer.kind) {
      case "saved":
        return put(next, saved(record, answer.item));
      case "deleted":
        return put(next, missing(record, answer.version));
      case "refused":
        return put(next, refusedBy(record, { kind: "no-write-access" }));
      case "stale":
        return next;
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
    return next.record ? put(next, next.record) : next;
  },
  rebuildReplica: (world) => ({
    ...world,
    replica: { version: 0, row: null },
    download: null,
  }),
  changeAccess: (world) => {
    const writable = !world.zotero.writable;
    const next = { ...world, zotero: { ...world.zotero, writable } };
    return writable && next.record ? put(next, retried(next.record)) : next;
  },
  giveUp: (world) => {
    const { record } = world;
    if (!record || !isSendable(record)) return null;
    if (record.wish.delivery.kind !== "refused") return null;
    const next = put(world, dropped(record));
    return record.wish.kind === "delete"
      ? { ...next, deleted: null }
      : { ...next, wants: {} };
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
      ...(world.deleted && { deleted: null, wants: {} }),
      unseen: world.unseen.filter((of) => of !== "trash"),
    };
  },
} satisfies Readonly<Record<string, WorldEvent>>;

const hasWants = (
  { record, wants }: World,
  fields: UnitFields | null,
): boolean =>
  unitsOf(wants).every((unit) => {
    const { value, isNew } = wants[unit]!;
    return [
      valueOf(fields ?? {}, unit),
      theirsOf(record, unit)?.value ?? null,
    ].some((now) => now === value || (!isNew && isComputers(now)));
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
    (unit) => wants[unit]!.isNew && wants[unit]!.value !== null,
  );
  return {
    ...world,
    unseen: world.unseen.filter((of) => !isSeen(of)),
    wants: zotero.removedBy === "computer" && !hasNew ? {} : wants,
  };
}

function after(world: World, event: WorldEvent): World | null {
  const reached = event(world);
  if (!reached) return null;
  const next = withSeen(reached);
  if (!isDownloaded(next)) return next;
  const { record, deleted } = next;
  const shown = shownIn(next);
  const asks = record !== null && hasQuestion(record);
  const isRefused =
    record?.wish.kind === "delete" && record.wish.delivery.kind === "refused";
  if (asks && !shown) throw new Error("a question is on a hidden mark");
  if (!deleted && !hasWants(next, shown))
    throw new Error("a change of the user goes from the screen");
  if (deleted && shown && !asks && !isRefused)
    throw new Error("a deleted mark comes back");
  return next;
}

/** The network works, the key can write, and the user keeps each own change. */
function checkFinish(start: World): void {
  let world = after(start, EVENTS.receive) ?? start;
  if (!world.zotero.writable) world = after(world, EVENTS.changeAccess)!;
  if (world.record) world = put(world, retried(world.record));
  for (let round = 0; round < 8; round += 1)
    for (const event of [
      EVENTS.receive,
      EVENTS.keepMine,
      EVENTS.send,
      EVENTS.startDownload,
      EVENTS.completeDownload,
    ])
      world = after(world, event) ?? world;
  if (world.record) throw new Error("a record stays");
  const fields = liveItem(world.zotero)?.fields ?? null;
  const isDone = world.deleted ? fields === null : hasWants(world, fields);
  if (!isDone)
    throw new Error("Zotero does not get what the user wants");
}

/**
 * Runs the events in every order of up to `length`, and after each one lets the
 * work finish. The first loss has a shortest order.
 */
export function shortestLoss(
  start: World,
  events: Readonly<Record<string, WorldEvent>>,
  length: number,
): { readonly order: string; readonly loss: unknown } | null {
  const reached = new Set<string>();
  let ends: { world: World; order: string }[] = [{ world: start, order: "" }];
  for (let step = 0; step < length; step += 1) {
    const nextEnds: typeof ends = [];
    for (const { world, order: before } of ends)
      for (const [name, event] of Object.entries(events)) {
        const order = before === "" ? name : `${before} > ${name}`;
        try {
          const next = after(world, event);
          const id = JSON.stringify(next);
          if (!next || reached.has(id)) continue;
          reached.add(id);
          checkFinish(next);
          nextEnds.push({ world: next, order });
        } catch (loss) {
          return { order, loss };
        }
      }
    ends = nextEnds;
  }
  return null;
}
