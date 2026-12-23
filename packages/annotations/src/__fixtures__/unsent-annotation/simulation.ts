import type {
  ServerCopy,
  Unit,
  UnitFields,
  UnitValue,
  UnsentAnnotation,
} from "#core/unsent-annotation/model.ts";

import { UNITS, ZoteroModel } from "./zotero.ts";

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
  created,
  dropped,
  edited,
  erased,
  opened,
  retried,
  undeleted,
} from "#core/unsent-annotation/gestures.ts";
import {
  hasQuestion,
  isCovered,
  nextStep,
  shownFields,
  unitsOf,
  valueOf,
} from "#core/unsent-annotation/model.ts";
import { newAnnotationKey } from "#core/unsent-annotation/new-key.ts";

export type Fault = "forgets-sent" | "removes-at-answer" | "sync-proves-save";

export interface SimulationOptions {
  seed: number;
  steps: number;
  alone?: boolean;
  fault?: Fault;
}

interface Wanted {
  key: string;
  unit: Unit;
  value: UnitValue;
  at: number;
  undone: boolean;
}

function randomOf(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

export function simulate({
  seed,
  steps,
  alone = false,
  fault,
}: SimulationOptions): string[] {
  const random = randomOf(seed);
  const pick = <T>(values: readonly T[]): T =>
    values[Math.floor(random() * values.length)]!;
  const zotero = new ZoteroModel();
  const losses = new Set<string>();

  let serial = 0;
  const newValue = (owner: "computer" | "device", unit: Unit): UnitValue =>
    unit === "tag:t"
      ? random() < 0.5
        ? null
        : "t"
      : `${owner} ${(serial += 1)}`;
  const newFields = (owner: "computer" | "device"): UnitFields =>
    Object.fromEntries(UNITS.map((unit) => [unit, newValue(owner, unit)]));
  const newKey = () =>
    newAnnotationKey((count) => Math.floor(random() * count), null);
  const identityOf = <K extends string>(key: K) =>
    ({ key, userID: 1, attachmentKey: "ATTACHMT", type: "highlight" }) as const;

  let replica = { version: 0, rows: new Map<string, ServerCopy>() };
  let records = new Map<string, UnsentAnnotation>();
  let request: { key: string; answer: ReturnType<ZoteroModel["save"]> } | null =
    null;
  let download: { version: number; rows: Map<string, ServerCopy> } | null =
    null;
  let editor: { key: string; unit: Unit; seen: UnitValue } | null = null;
  let online = true;
  let downloading = true;

  const rowOf = (key: string) => {
    const row = replica.rows.get(key);
    return row && !row.trashed ? row : null;
  };
  const put = (record: UnsentAnnotation) => {
    const covered = isCovered(
      record,
      fault === "removes-at-answer" ? Infinity : replica.version,
    );
    if (covered) records.delete(record.key);
    else records.set(record.key, record);
  };
  const recordOf = (key: string) =>
    records.get(key) ?? opened(identityOf(key), rowOf(key)!);
  const screen = () => {
    const shown = new Map<string, UnitFields>();
    for (const key of replica.rows.keys()) {
      const row = rowOf(key);
      if (row && !records.has(key)) shown.set(key, row.fields);
    }
    for (const [key, record] of records) {
      const fields = shownFields(record, rowOf(key));
      if (fields) shown.set(key, fields);
    }
    return shown;
  };

  const wishes = new Map<string, Wanted>();
  const deletes = new Map<string, { at: number; fields: UnitFields }>();
  const seen = new Set<string>();
  const computerWrites = new Map<string, number>();
  const id = (key: string, unit: Unit) => `${key} ${unit}`;
  const forget = (key: string) => {
    for (const unit of UNITS) wishes.delete(id(key, unit));
  };
  const wish = (wanted: Pick<Wanted, "key" | "unit" | "value">, undone = false) =>
    wishes.set(id(wanted.key, wanted.unit), {
      ...wanted,
      at: zotero.now,
      undone,
    });

  const mustBeSeen = (key: string, before: ServerCopy, fields?: UnitFields) => {
    if (before.trashed && !fields) return;
    for (const unit of fields ? unitsOf(fields) : UNITS) {
      const value = valueOf(before.fields, unit);
      if (
        value?.startsWith("computer") &&
        valueOf(fields ?? {}, unit) !== value &&
        !seen.has(`${id(key, unit)} ${value}`)
      )
        losses.add("a change on the computer is overwritten with no question");
    }
  };

  const send = () => {
    if (request || !online) return;
    const ready = [...records.values()].filter((record) => nextStep(record));
    if (ready.length === 0) return;
    const record = pick(ready);
    const step = nextStep(record);
    const { key } = record;
    if (!isSendable(record)) throw new Error("A question or a goal was sent");
    if (step === "read") {
      const item = zotero.items.get(key);
      put(item ? found(record, item) : missing(record, zotero.version));
      return;
    }
    records.set(key, departed(record));
    if (record.wish.kind === "delete") {
      if (typeof record.server === "string")
        throw new Error("A delete went out with no version");
      const answer = zotero.delete(key, record.server.version);
      if (answer.kind === "deleted") mustBeSeen(key, answer.before);
      request = { key, answer };
      return;
    }
    const { version, fromTrash, fields } = saveRequest({
      ...record,
      wish: record.wish,
    });
    const answer = zotero.save(key, {
      version,
      fields,
      trashed: fromTrash ? false : undefined,
    });
    if (answer.kind === "saved" && answer.before)
      mustBeSeen(key, answer.before, fields);
    request = { key, answer };
  };
  const receive = (lost: boolean) => {
    if (!request) return;
    const { key, answer } = request;
    request = null;
    const record = records.get(key);
    if (!record || !isSendable(record)) {
      losses.add("an answer has no record");
      return;
    }
    if (lost) {
      if (fault === "forgets-sent")
        records.set(key, {
          ...record,
          wish: { ...record.wish, delivery: { kind: "ready" } },
        });
      return;
    }
    switch (answer.kind) {
      case "refused":
        return put(refusedBy(record, { kind: "no-write-access" }));
      case "saved":
        return put(saved(record, answer.item));
      case "deleted":
        return put(missing(record, answer.version));
      case "stale":
        // The record stays unanswered, so its next step is a read.
        return;
    }
  };
  const startDownload = () => {
    if (online && !download)
      download = { version: zotero.version, rows: new Map(zotero.items) };
  };
  const commitDownload = () => {
    if (!download) return;
    replica = download;
    download = null;
    downloading = false;
    for (const record of records.values()) {
      const row = rowOf(record.key);
      put(
        fault === "sync-proves-save" && row && isSendable(record)
          ? found(record, row)
          : record,
      );
    }
  };

  const change = (
    key: string,
    unit: Unit,
    { seen: from, to }: { seen: UnitValue; to: UnitValue },
  ) => {
    const record = recordOf(key);
    const before =
      record.wish.kind === "save" ? record.wish.changes[unit] : undefined;
    const undone =
      before !== undefined &&
      (before.seen === to ||
        (record.wish.kind === "save" &&
          record.wish.delivery.kind === "unanswered" &&
          record.wish.delivery.request !== "delete" &&
          valueOf(record.wish.delivery.request, unit) === to));
    const next = edited(record, { unit, from, to }, rowOf(key));
    if (!next) return;
    deletes.delete(key);
    put(next);
    const kept =
      (next.wish.kind === "save" || next.wish.kind === "deleted-there") &&
      next.wish.changes[unit] !== undefined;
    if (kept) wish({ key, unit, value: to }, undone);
    else wishes.delete(id(key, unit));
  };

  const deviceEvents = {
    create() {
      const fields = newFields("device");
      const record = created(identityOf(newKey()), fields);
      put(record);
      for (const unit of UNITS) {
        const value = valueOf(fields, unit);
        if (value !== null) wish({ key: record.key, unit, value });
      }
    },
    edit() {
      const marks = [...screen()];
      if (marks.length === 0 || downloading) return;
      const [key, fields] = pick(marks);
      const unit = pick(UNITS);
      const now = valueOf(fields, unit);
      const used = zotero.writes.filter(
        (write) => write.key === key && write.unit === unit,
      );
      const to =
        unit === "tag:t"
          ? now
            ? null
            : "t"
          : random() < 0.35 && used.length > 0
            ? pick(used).value
            : newValue("device", unit);
      if (to !== now) change(key, unit, { seen: now, to });
    },
    openEditor() {
      const marks = [...screen()];
      if (marks.length === 0 || downloading) return;
      const [key, fields] = pick(marks);
      editor = { key, unit: "comment", seen: valueOf(fields, "comment") };
    },
    typeInEditor() {
      if (!editor || downloading) return;
      const { key, unit, seen: from } = editor;
      if (!records.has(key) && !rowOf(key)) return;
      const now = valueOf(screen().get(key) ?? {}, unit);
      const { wish: open } = recordOf(key);
      const pending =
        open.kind === "save" && open.changes[unit] !== undefined;
      if (now !== from && !pending) seen.delete(`${id(key, unit)} ${now}`);
      const to = newValue("device", unit);
      change(key, unit, { seen: from, to });
      editor = { key, unit, seen: to };
    },
    erase() {
      const marks = [...screen()];
      if (marks.length === 0 || downloading || random() < 0.4) return;
      const [key, fields] = pick(marks);
      put(erased(recordOf(key), rowOf(key)));
      deletes.set(key, { at: zotero.now, fields });
      forget(key);
    },
    undoErase() {
      const keys = [...deletes.keys()].filter(
        (key) => records.has(key) || !rowOf(key),
      );
      if (keys.length === 0 || downloading) return;
      const key = pick(keys);
      const record = records.get(key) ?? null;
      const { fields } = deletes.get(key)!;
      put(undeleted(identityOf(key), record, fields));
      deletes.delete(key);
      if (record && record.wish.kind !== "absent") return;
      for (const unit of UNITS) {
        const value = valueOf(fields, unit);
        if (value !== null) wish({ key, unit, value });
      }
    },
    decide() {
      const open = [...records.values()].filter(hasQuestion);
      if (open.length === 0) return;
      const record = pick(open);
      const { key, wish: asked } = record;
      const choice = random() < 0.5 ? "mine" : "zotero";
      if (asked.kind === "save") {
        const unit = pick(UNITS.filter((of) => asked.changes[of]?.theirs));
        seen.add(`${id(key, unit)} ${asked.changes[unit]!.theirs!.value}`);
        if (choice === "zotero") wishes.delete(id(key, unit));
        put(answeredForUnit(record, unit, choice));
        return;
      }
      if (asked.kind === "delete")
        for (const unit of UNITS)
          seen.add(`${id(key, unit)} ${valueOf(asked.theirs!, unit)}`);
      if (choice === "zotero") {
        deletes.delete(key);
        forget(key);
      }
      put(answered(record, choice));
    },
    drop() {
      const refused = [...records.values()].filter(
        (record) =>
          isSendable(record) && record.wish.delivery.kind === "refused",
      );
      if (refused.length === 0 || random() < 0.5) return;
      const record = pick(refused);
      if (record.wish.kind === "save") forget(record.key);
      deletes.delete(record.key);
      put(dropped(record));
    },
    send,
    receive: () => receive(false),
    loseAnswer: () => receive(true),
    startDownload,
    commitDownload,
    network() {
      online = !online;
      if (online) return;
      receive(true);
      download = null;
    },
    restart() {
      receive(true);
      download = null;
      editor = null;
      records = new Map(structuredClone([...records]));
    },
    rebuildReplica() {
      if (random() < 0.6) return;
      replica = { version: 0, rows: new Map() };
      download = null;
      downloading = true;
    },
    access() {
      if (random() >= 0.3) return;
      zotero.writable = !zotero.writable;
      if (zotero.writable)
        for (const record of records.values()) put(retried(record));
    },
  };
  const computerEvents = {
    computerEdit() {
      const keys = [...zotero.items.keys()].filter((key) => zotero.live(key));
      if (keys.length === 0) return;
      const key = pick(keys);
      const unit = pick(UNITS);
      zotero.saveOnComputer(key, { [unit]: newValue("computer", unit) });
      computerWrites.set(id(key, unit), zotero.now);
    },
    computerDelete() {
      if (random() < 0.6 || zotero.items.size === 0) return;
      const key = pick([...zotero.items.keys()]);
      const { trashed } = zotero.items.get(key)!;
      if (random() < 0.5) zotero.deleteOnComputer(key);
      else zotero.saveOnComputer(key, {}, !trashed);
      computerWrites.set(key, zotero.now);
      for (const unit of UNITS)
        computerWrites.set(id(key, unit), zotero.now);
    },
  };

  const look = () => {
    const shown = screen();
    for (const [key, fields] of shown)
      for (const unit of UNITS)
        seen.add(`${id(key, unit)} ${valueOf(fields, unit)}`);
    for (const record of records.values())
      if (hasQuestion(record) && !shown.has(record.key))
        losses.add("a question is on a hidden mark");
    if (downloading) return;
    for (const { key, unit, value, at, undone } of wishes.values()) {
      const record = records.get(key);
      const changedThere = (computerWrites.get(id(key, unit)) ?? -1) >= at;
      if (
        !undone &&
        !changedThere &&
        !computerWrites.has(key) &&
        !(record && hasQuestion(record)) &&
        valueOf(shown.get(key) ?? {}, unit) !== value
      )
        losses.add("an own change goes from the screen");
    }
    for (const [key, { at }] of deletes) {
      const record = records.get(key);
      const refused =
        record?.wish.kind === "delete" &&
        record.wish.delivery.kind === "refused";
      const returnedThere = (computerWrites.get(key) ?? -1) > at;
      if (
        shown.has(key) &&
        !refused &&
        !returnedThere &&
        !(record && hasQuestion(record))
      )
        losses.add("a deleted mark comes back");
    }
  };

  const reached = ({ key, unit, value, at }: Wanted) => {
    const writes = zotero.writes.filter(
      (write) => write.key === key && write.unit === unit,
    );
    return writes.some(
      (write, index) =>
        write.value === value &&
        (write.at >= at || (writes[index + 1]?.at ?? Infinity) > at),
    );
  };

  const FREQUENT: Readonly<Record<string, number>> = {
    edit: 4,
    typeInEditor: 2,
    send: 4,
    receive: 3,
    startDownload: 2,
    commitDownload: 2,
    computerEdit: 2,
  };
  const events = Object.entries({
    ...deviceEvents,
    ...(alone ? {} : computerEvents),
  }).flatMap(([name, event]) =>
    Array.from({ length: FREQUENT[name] ?? 1 }, () => event),
  );

  for (let i = 0; i < 2; i += 1)
    zotero.saveOnComputer(newKey(), newFields("device"));
  startDownload();
  commitDownload();
  look();
  for (let step = 0; step < steps; step += 1) {
    zotero.now += 1;
    pick(events)();
    look();
  }

  online = true;
  zotero.writable = true;
  receive(false);
  for (const record of records.values()) put(retried(record));
  for (let round = 0; round < 80; round += 1) {
    zotero.now += 1;
    send();
    receive(false);
    deviceEvents.decide();
    startDownload();
    commitDownload();
    look();
  }

  for (const wanted of wishes.values()) {
    const { key, unit, value, undone } = wanted;
    const item = zotero.live(key);
    const changedThere = item
      ? computerWrites.has(id(key, unit))
      : computerWrites.has(key);
    if (
      (!item || valueOf(item.fields, unit) !== value) &&
      !undone &&
      !(changedThere && reached(wanted))
    )
      losses.add("an own change is lost with no question");
  }
  for (const [key, { at }] of deletes)
    if (zotero.live(key) && !((computerWrites.get(key) ?? -1) > at))
      losses.add("an own delete is lost with no question");
  const shown = screen();
  const live = [...zotero.items].filter(([, { trashed }]) => !trashed);
  const same = live.every(([key, { fields }]) =>
    UNITS.every(
      (unit) =>
        shown.has(key) &&
        valueOf(shown.get(key)!, unit) === valueOf(fields, unit),
    ),
  );
  if (shown.size !== live.length || !same)
    losses.add("the screen differs from Zotero at the end");
  if (records.size > 0) losses.add("a record stays at the end");
  return [...losses];
}
