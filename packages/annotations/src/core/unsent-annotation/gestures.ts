import type {
  AnnotationIdentity,
  DeleteWish,
  Delivery,
  ServerCopy,
  Unit,
  UnitChanges,
  UnitFields,
  UnitValue,
  UnsentAnnotation,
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

export interface UnitEdit {
  readonly unit: Unit;
  readonly from: UnitValue;
  readonly to: UnitValue;
}

export function opened(
  identity: AnnotationIdentity,
  server: ServerCopy,
): UnsentAnnotation {
  return {
    ...identity,
    server,
    wish: { kind: "save", changes: {}, delivery: READY },
    libraryVersion: 0,
  };
}

const unrefused = (delivery: Delivery): Delivery =>
  delivery.kind === "refused" ? (delivery.unanswered ?? READY) : delivery;

export function edited(
  record: UnsentAnnotation,
  edit: UnitEdit,
  row: ServerCopy | null,
): UnsentAnnotation | null {
  const { wish } = record;
  switch (wish.kind) {
    case "absent":
      return null;
    case "delete":
      return !wish.theirs && wish.delivery.kind === "refused"
        ? edited(kept(record, wish), edit, row)
        : null;
    case "deleted-there":
      return {
        ...record,
        wish: {
          ...wish,
          changes: withEdit(wish, edit, copyOf(record)),
        },
      };
    case "save": {
      const delivery = unrefused(wish.delivery);
      const { changes } = wish;
      return {
        ...record,
        wish: {
          kind: "save",
          changes: withEdit(
            { changes, delivery },
            edit,
            newestCopy(record, row),
          ),
          delivery,
        },
      };
    }
  }
}

function withEdit(
  wish: { readonly changes: UnitChanges; readonly delivery?: Delivery },
  { unit, from, to }: UnitEdit,
  copy: ServerCopy | null,
): UnitChanges {
  const { [unit]: before, ...others } = wish.changes;
  if (!before && to === from) return others;
  const change = { ...(before ?? { seen: from }), to };
  const canHaveArrived = before && wish.delivery?.kind === "unanswered";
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
  const { server, wish } = record;
  switch (wish.kind) {
    case "absent":
      return record;
    case "deleted-there":
      return {
        ...record,
        wish: {
          kind: "delete",
          saw: shownFields(record, row) ?? {},
          changes: wish.changes,
          theirs: null,
          delivery: READY,
        },
      };
    case "delete":
      return {
        ...record,
        wish: {
          ...wish,
          saw: wish.theirs ?? wish.saw,
          theirs: null,
          delivery: unrefused(wish.delivery),
        },
      };
    case "save": {
      const delivery = unrefused(wish.delivery);
      if (server === "never-sent" && delivery.kind !== "unanswered")
        return { ...record, wish: { kind: "absent" } };
      return {
        ...record,
        wish: {
          kind: "delete",
          saw: shownFields(record, row) ?? {},
          changes: wish.changes,
          theirs: clashes(wish.changes) ? copyOf(record)!.fields : null,
          delivery,
        },
      };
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
      { ...identity, libraryVersion: record?.libraryVersion ?? 0 },
      fields,
    );
  if (record.wish.kind !== "delete") return record;
  return kept(record, record.wish);
}

const kept = (
  record: UnsentAnnotation,
  { changes, delivery }: DeleteWish,
): UnsentAnnotation => ({
  ...record,
  wish: { kind: "save", changes, delivery: unrefused(delivery) },
});

export type Choice = "mine" | "zotero";

export function answered(
  record: UnsentAnnotation,
  choice: Choice,
): UnsentAnnotation {
  const { wish } = record;
  if (wish.kind === "delete" && wish.theirs)
    return choice === "mine" ? erased(record, null) : kept(record, wish);
  if (wish.kind !== "deleted-there") return record;
  if (choice === "zotero") return { ...record, wish: { kind: "absent" } };
  return {
    ...record,
    wish: { kind: "save", changes: wish.changes, delivery: READY },
  };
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
  return {
    ...record,
    wish: {
      ...wish,
      changes: choice === "mine" ? { ...others, [unit]: mine } : others,
    },
  };
}

export function retried(record: UnsentAnnotation): UnsentAnnotation {
  const { wish } = record;
  return (wish.kind === "save" || wish.kind === "delete") &&
    wish.delivery.kind === "refused"
    ? { ...record, wish: { ...wish, delivery: unrefused(wish.delivery) } }
    : record;
}

export function dropped(record: UnsentAnnotation): UnsentAnnotation {
  const { wish } = record;
  if (wish.kind === "delete" && wish.delivery.kind === "refused")
    return kept(record, wish);
  if (wish.kind !== "save" || wish.delivery.kind !== "refused") return record;
  return {
    ...record,
    wish:
      copyOf(record) && !inTrash(record)
        ? { kind: "save", changes: {}, delivery: READY }
        : { kind: "absent" },
  };
}
