import type {
  AnnotationIdentity,
  DeleteWish,
  Delivery,
  ServerCopy,
  Unit,
  UnitChange,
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
} from "./model.ts";
import type { NewAnnotationKey } from "./new-key.ts";
import { wholeAnnotation } from "./rebase.ts";

export interface UnitEdit {
  readonly unit: Unit;
  readonly from: UnitValue;
  readonly to: UnitValue;
}

export function created(
  identity: AnnotationIdentity & { readonly key: NewAnnotationKey },
  fields: UnitFields,
): UnsentAnnotation {
  return {
    ...identity,
    server: "never-sent",
    wish: { kind: "save", changes: wholeAnnotation(fields), delivery: READY },
    libraryVersion: 0,
  };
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
  delivery.kind === "refused" ? READY : delivery;

/** `null`: the annotation is gone, and the caller must tell the user. */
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
      if (wish.theirs) return edited(answered(record, "zotero"), edit, row);
      if (wish.delivery.kind === "refused")
        return edited(kept(record, wish), edit, row);
      return null;
    case "deleted-there":
      return {
        ...record,
        wish: {
          ...wish,
          changes: withEdit(wish, edit, copyOf(record)),
          full: { ...wish.full, [edit.unit]: edit.to },
        },
      };
    case "save":
      return {
        ...record,
        wish: {
          kind: "save",
          changes: withEdit(wish, edit, newestCopy(record, row)),
          delivery: unrefused(wish.delivery),
        },
      };
  }
}

function withEdit(
  wish: { readonly changes: UnitChanges; readonly delivery?: Delivery },
  { unit, from, to }: UnitEdit,
  copy: ServerCopy | null,
): UnitChanges {
  const { [unit]: before, ...others } = wish.changes;
  const put = (change: UnitChange) => ({ ...others, [unit]: change });
  if (before) {
    const undone = to === before.seen || to === before.theirs?.value;
    const canHaveArrived = wish.delivery?.kind === "unanswered";
    return undone && copy && !canHaveArrived ? others : put({ ...before, to });
  }
  if (!copy) return put({ seen: from, to });
  const now = valueOf(copy.fields, unit);
  if (to === now || to === from) return others;
  return put(
    now === from
      ? { seen: from, to }
      : { seen: from, to, theirs: { value: now } },
  );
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
          saw: wish.full,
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
    case "save":
      if (server === "never-sent" && wish.delivery.kind !== "unanswered")
        return { ...record, wish: { kind: "absent" } };
      return {
        ...record,
        wish: {
          kind: "delete",
          saw: shownFields(record, row) ?? {},
          changes: wish.changes,
          theirs: clashes(wish.changes) ? copyOf(record)!.fields : null,
          delivery: unrefused(wish.delivery),
        },
      };
  }
}

export function undeleted(
  identity: AnnotationIdentity,
  record: UnsentAnnotation | null,
  fields: UnitFields,
): UnsentAnnotation {
  if (!record || record.wish.kind === "absent")
    return {
      ...identity,
      server: "unknown",
      wish: { kind: "save", changes: wholeAnnotation(fields), delivery: READY },
      libraryVersion: record?.libraryVersion ?? 0,
    };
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
    return choice === "mine"
      ? erased(record, null)
      : {
          ...record,
          wish: { kind: "save", changes: {}, delivery: wish.delivery },
        };
  if (wish.kind !== "deleted-there") return record;
  if (choice === "zotero") return { ...record, wish: { kind: "absent" } };
  return {
    ...record,
    wish: {
      kind: "save",
      changes: copyOf(record) ? wish.changes : wholeAnnotation(wish.full),
      delivery: READY,
    },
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
    ? { ...record, wish: { ...wish, delivery: READY } }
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
