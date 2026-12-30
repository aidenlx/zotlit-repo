import type {
  DeleteWish,
  Refusal,
  SaveWish,
  ServerCopy,
  UnitFields,
  UnsentAnnotation,
} from "./model.ts";
import {
  copyOf,
  hasQuestion,
  inTrash,
  mapChanges,
  newestCopy,
  READY,
  unitsOf,
  valueOf,
  wantedFields,
  withUnknownCopy,
} from "./model.ts";
import { rebased } from "./rebase.ts";

export type SendableAnnotation = UnsentAnnotation & {
  readonly wish: SaveWish | DeleteWish;
};

export const isSendable = (
  record: UnsentAnnotation,
): record is SendableAnnotation =>
  record.wish.kind === "save" || record.wish.kind === "delete";

export type ReadAnswer =
  | { readonly kind: "item"; readonly item: ServerCopy }
  | { readonly kind: "no-item"; readonly libraryVersion: number }
  | { readonly kind: "forbidden" }
  | { readonly kind: "busy" }
  | { readonly kind: "failed" }
  | { readonly kind: "offline" };

export type WriteAnswer =
  | ReadAnswer
  | { readonly kind: "unchanged" }
  | { readonly kind: "other-version" }
  | { readonly kind: "refused"; readonly refusal: Refusal };

export type Exchange =
  | { readonly step: "read"; readonly answer: ReadAnswer }
  | { readonly step: "save" | "delete"; readonly answer: WriteAnswer };

export type SaveRequest =
  | { readonly kind: "create"; readonly fields: UnitFields }
  | {
      readonly kind: "change";
      readonly version: number;
      readonly fromTrash: boolean;
      readonly fields: UnitFields;
    };

export function saveRequest(
  record: UnsentAnnotation & { readonly wish: SaveWish },
): SaveRequest {
  const fields = wantedFields(record.wish.changes);
  const copy = copyOf(record);
  if (!copy) return { kind: "create", fields };
  const { version, trashed: fromTrash } = copy;
  return { kind: "change", version, fromTrash, fields };
}

/** Store this before the request leaves. */
export function departed(record: SendableAnnotation): UnsentAnnotation {
  const { wish } = record;
  const request = wish.kind === "save" ? wantedFields(wish.changes) : "delete";
  return { ...record, delivery: { kind: "unanswered", request } };
}

/** `record` is as the user has it now: it can be newer than the request. */
export function answeredBy(
  record: UnsentAnnotation,
  { step, answer }: Exchange,
): UnsentAnnotation {
  if (!isSendable(record)) return record;
  switch (answer.kind) {
    case "item":
      return step === "read"
        ? found(record, answer.item)
        : saved(record, answer.item);
    case "unchanged": {
      const { version, fields } = copyOf(record)!;
      const sent = sentFields(record);
      return saved(record, {
        version,
        trashed: false,
        fields: { ...fields, ...sent },
      });
    }
    case "no-item":
      return missing(record, answer.libraryVersion);
    case "refused":
      return {
        ...record,
        delivery: isSameRequest(record)
          ? { kind: "refused", refusal: answer.refusal }
          : READY,
      };
    case "forbidden":
      // A refused read does not tell about the request before it.
      return step === "read" ? record : { ...record, delivery: READY };
    case "other-version":
      return { ...record, delivery: { kind: "rejected" } };
    case "busy":
    case "failed":
    case "offline":
      return record;
  }
}

export function questionUpdatedByRow(
  record: UnsentAnnotation,
  row: ServerCopy | null,
): UnsentAnnotation {
  const item = newestCopy(record, row);
  if (!hasQuestion(record) || !item || item === copyOf(record)) return record;
  return answeredBy(record, { step: "read", answer: { kind: "item", item } });
}

const sentFields = ({ delivery }: UnsentAnnotation): UnitFields =>
  delivery.kind === "unanswered" && delivery.request !== "delete"
    ? delivery.request
    : {};

/** Zotero saved the request. What it stored for a sent value is that value. */
function saved(record: SendableAnnotation, item: ServerCopy): UnsentAnnotation {
  const { wish } = record;
  const sent = sentFields(record);
  const changes = mapChanges(wish.changes, (unit, change) => {
    if (!(unit in sent)) return change;
    return valueOf(sent, unit) === change.to
      ? null
      : { seen: valueOf(item.fields, unit), to: change.to };
  });
  const base = {
    ...record,
    server: item,
    delivery: READY,
    libraryVersion: Math.max(record.libraryVersion, item.version),
  };
  if (wish.kind === "save") return { ...base, wish: { ...wish, changes } };
  const stored = Object.fromEntries(
    unitsOf(sent)
      .filter((unit) => valueOf(wish.saw, unit) === valueOf(sent, unit))
      .map((unit) => [unit, valueOf(item.fields, unit)]),
  );
  return {
    ...base,
    wish: { ...wish, saw: { ...wish.saw, ...stored }, changes },
  };
}

function found(record: SendableAnnotation, item: ServerCopy): UnsentAnnotation {
  const { wish } = record;
  const sent = sentFields(record);
  const base = {
    ...record,
    server: item,
    delivery: READY,
    libraryVersion: Math.max(record.libraryVersion, item.version),
  };
  const changes = rebased(wish.changes, item, sent);
  if (wish.kind === "delete") {
    if (item.trashed) return { ...base, wish: { kind: "absent" } };
    const unchanged = unitsOf({ ...item.fields, ...wish.saw }).every((unit) => {
      const now = valueOf(item.fields, unit);
      return (
        now === valueOf(wish.saw, unit) ||
        now === wish.changes[unit]?.seen ||
        (unit in sent && now === valueOf(sent, unit))
      );
    });
    return {
      ...base,
      wish: {
        ...wish,
        before: "save",
        changes,
        theirs: unchanged ? null : item.fields,
      },
    };
  }
  const newlyTrashed = item.trashed && !inTrash(record);
  if (newlyTrashed) {
    if (unitsOf(wish.changes).length === 0)
      return { ...base, wish: { kind: "absent" } };
    return { ...base, wish: { kind: "deleted-there", changes } };
  }
  return { ...base, wish: { ...wish, changes } };
}

function missing(
  record: SendableAnnotation,
  libraryVersion: number,
): UnsentAnnotation {
  const { wish, delivery } = record;
  const copy = copyOf(record);
  const base = {
    ...record,
    delivery: READY,
    libraryVersion: Math.max(record.libraryVersion, libraryVersion),
  };
  if (wish.kind === "delete") return { ...base, wish: { kind: "absent" } };
  if (!copy) return { ...base, wish };
  const whole = withUnknownCopy(base, {
    ...copy.fields,
    ...wantedFields(wish.changes),
  });
  const ownDelete =
    delivery.kind === "unanswered" && delivery.request === "delete";
  if (ownDelete || copy.trashed) return whole;
  return {
    ...whole,
    wish:
      unitsOf(wish.changes).length === 0
        ? { kind: "absent" }
        : { kind: "deleted-there", changes: whole.wish.changes },
  };
}

function isSameRequest({ wish, delivery }: SendableAnnotation): boolean {
  if (delivery.kind !== "unanswered") return false;
  const { request } = delivery;
  if (wish.kind === "delete" || request === "delete")
    return wish.kind === "delete" && request === "delete";
  const now = wantedFields(wish.changes);
  return (
    unitsOf(now).length === unitsOf(request).length &&
    unitsOf(now).every((unit) => valueOf(now, unit) === valueOf(request, unit))
  );
}
