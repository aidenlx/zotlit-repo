import { Struct } from "effect";

import type {
  AnnotationIdentity,
  Beside,
  Delivery,
  DeleteWish,
  ServerCopy,
  Unit,
  UnitChanges,
  UnitFields,
  UnitValue,
  UnsentAnnotation,
  Wish,
} from "./model.ts";
import {
  clashes,
  copyOf,
  inTrash,
  newestCopy,
  READY,
  shownFields,
  valueOf,
  withUnknownCopy,
} from "./model.ts";
import { rebasedChange } from "./rebase.ts";

import { bothComments } from "#core/annotation-repository/both-comments.ts";

export interface UnitEdit {
  readonly unit: Unit;
  readonly from: UnitValue;
  readonly to: UnitValue;
}

const withWish = (record: UnsentAnnotation, wish: Wish): UnsentAnnotation => ({
  ...record,
  wish,
  delivery: record.delivery.kind === "refused" ? READY : record.delivery,
});

export const opened = (
  identity: AnnotationIdentity,
  server: ServerCopy,
): UnsentAnnotation => ({
  ...identity,
  server,
  wish: { kind: "save", changes: {} },
  delivery: READY,
  libraryVersion: 0,
  unsentSince: null,
});

export function edited(
  record: UnsentAnnotation,
  edit: UnitEdit,
  beside: Beside,
): UnsentAnnotation | null {
  const { wish, delivery } = record;
  switch (wish.kind) {
    case "absent":
      return null;
    case "delete":
      return !wish.theirs && beside.turnedDown
        ? edited(kept(record, wish), edit, beside)
        : null;
    case "deleted-there": {
      const known = { copy: copyOf(record), delivery };
      const changes = withEdit(wish.changes, edit, known);
      return withWish(record, { ...wish, changes });
    }
    case "save": {
      const known = { copy: newestCopy(record, beside.row), delivery };
      const changes = withEdit(wish.changes, edit, known);
      return withWish(record, { kind: "save", changes });
    }
  }
}

function withEdit(
  changes: UnitChanges,
  { unit, from, to }: UnitEdit,
  { copy, delivery }: { copy: ServerCopy | null; delivery: Delivery },
): UnitChanges {
  const { [unit]: before, ...others } = changes;
  if (!before && to === from) return others;
  const change = { ...(before ?? { seen: from }), to };
  const canHaveArrived = before && delivery.kind === "unanswered";
  const next =
    copy && !canHaveArrived
      ? rebasedChange(unit, change, valueOf(copy.fields, unit))
      : change;
  return next ? { ...others, [unit]: next } : others;
}

export function erased(
  record: UnsentAnnotation,
  row: ServerCopy | null,
): UnsentAnnotation {
  const { server, wish, delivery } = record;
  switch (wish.kind) {
    case "absent":
      return record;
    case "delete":
      return withWish(record, {
        ...wish,
        saw: wish.theirs ?? wish.saw,
        theirs: null,
      });
    case "save":
    case "deleted-there": {
      const isUnsent = delivery.kind === "ready" || delivery.kind === "refused";
      if (server === "never-sent" && isUnsent)
        return withWish(record, { kind: "absent" });
      return withWish(record, {
        kind: "delete",
        before: wish.kind,
        saw: shownFields(record, { row, turnedDown: false }) ?? {},
        changes: wish.changes,
        theirs:
          wish.kind === "save" && clashes(wish.changes)
            ? copyOf(record)!.fields
            : null,
      });
    }
  }
}

export function undeleted(
  identity: AnnotationIdentity,
  record: UnsentAnnotation | null,
  fields: UnitFields,
): UnsentAnnotation {
  if (!record || record.wish.kind === "absent")
    return withUnknownCopy(
      {
        ...identity,
        libraryVersion: record?.libraryVersion ?? 0,
        unsentSince: null,
      },
      fields,
    );
  return record.wish.kind === "delete" ? kept(record, record.wish) : record;
}

const kept = (record: UnsentAnnotation, { before, changes }: DeleteWish) =>
  withWish(record, { kind: before, changes });

export type Choice = "mine" | "zotero";

export function answered(
  record: UnsentAnnotation,
  choice: Choice,
): UnsentAnnotation {
  const { wish } = record;
  if (wish.kind === "delete" && wish.theirs)
    return choice === "mine" ? erased(record, null) : kept(record, wish);
  if (wish.kind !== "deleted-there") return record;
  return withWish(
    record,
    choice === "mine"
      ? { kind: "save", changes: wish.changes }
      : { kind: "absent" },
  );
}

export function answeredForUnit(
  record: UnsentAnnotation,
  unit: Unit,
  choice: Choice,
): UnsentAnnotation {
  const { wish } = record;
  if (wish.kind !== "save") return record;
  const { [unit]: change, ...others } = wish.changes;
  if (!change?.theirs) return record;
  const mine = { seen: change.theirs.value, to: change.to };
  return withWish(record, {
    kind: "save",
    changes: choice === "mine" ? { ...others, [unit]: mine } : others,
  });
}

export function answeredWithBoth(
  record: UnsentAnnotation,
  beside: Beside,
): UnsentAnnotation {
  if (record.wish.kind !== "save") return record;
  const change = record.wish.changes.comment;
  if (!change?.theirs) return record;
  const mine = answeredForUnit(record, "comment", "mine");
  const to = bothComments(change.to, change.theirs.value);
  const typed: UnitEdit = { unit: "comment", from: change.to, to };
  return edited(mine, typed, beside) ?? record;
}

export function withTagTyping(
  record: UnsentAnnotation,
  text: string,
): UnsentAnnotation {
  if (text === (record.tagTyping ?? "")) return record;
  return text
    ? { ...record, tagTyping: text }
    : Struct.omit(record, ["tagTyping"]);
}

export const retried = (record: UnsentAnnotation): UnsentAnnotation =>
  record.delivery.kind === "refused" ? { ...record, delivery: READY } : record;

/** The user gives up a change that Zotero does not take. */
export function dropped(record: UnsentAnnotation): UnsentAnnotation {
  const { wish } = record;
  if (wish.kind === "delete") return kept(record, wish);
  return {
    ...withTagTyping(record, ""),
    wish:
      copyOf(record) && !inTrash(record)
        ? { kind: "save", changes: {} }
        : { kind: "absent" },
    delivery: READY,
  };
}
