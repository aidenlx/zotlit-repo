import type {
  DeleteWish,
  Delivery,
  Refusal,
  SaveWish,
  ServerCopy,
  UnitFields,
  UnsentAnnotation,
} from "./model.ts";
import {
  copyOf,
  inTrash,
  mapChanges,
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

export interface SaveRequest {
  /** 0: Zotero must not have the annotation. */
  readonly version: number;
  readonly fromTrash: boolean;
  readonly fields: UnitFields;
}

export function saveRequest(
  record: UnsentAnnotation & { readonly wish: SaveWish },
): SaveRequest {
  return {
    version: copyOf(record)?.version ?? 0,
    fromTrash: inTrash(record),
    fields: wantedFields(record.wish.changes),
  };
}

/** Store this before the request leaves. */
export function departed(record: SendableAnnotation): UnsentAnnotation {
  const { wish } = record;
  return withDelivery(record, {
    kind: "unanswered",
    request: wish.kind === "save" ? wantedFields(wish.changes) : "delete",
  });
}

const withDelivery = (
  record: SendableAnnotation,
  delivery: Delivery,
): UnsentAnnotation => ({ ...record, wish: { ...record.wish, delivery } });

const sentFields = ({ delivery }: SaveWish | DeleteWish): UnitFields =>
  delivery.kind === "unanswered" && delivery.request !== "delete"
    ? delivery.request
    : {};

/** Zotero saved the request. What it stored for a sent value is that value. */
export function saved(
  record: SendableAnnotation,
  item: ServerCopy,
): UnsentAnnotation {
  const { wish } = record;
  const sent = sentFields(wish);
  const changes = mapChanges(wish.changes, (unit, change) => {
    if (!(unit in sent)) return change;
    return valueOf(sent, unit) === change.to
      ? null
      : { seen: valueOf(item.fields, unit), to: change.to };
  });
  const base = {
    ...record,
    server: item,
    libraryVersion: Math.max(record.libraryVersion, item.version),
  };
  if (wish.kind === "save")
    return { ...base, wish: { ...wish, changes, delivery: READY } };
  const stored = Object.fromEntries(
    unitsOf(sent)
      .filter((unit) => valueOf(wish.saw, unit) === valueOf(sent, unit))
      .map((unit) => [unit, valueOf(item.fields, unit)]),
  );
  return {
    ...base,
    wish: {
      ...wish,
      saw: { ...wish.saw, ...stored },
      changes,
      delivery: READY,
    },
  };
}

export function found(
  record: SendableAnnotation,
  item: ServerCopy,
): UnsentAnnotation {
  const { wish } = record;
  const sent = sentFields(wish);
  const base = {
    ...record,
    server: item,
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
        changes,
        theirs: unchanged ? null : item.fields,
        delivery: READY,
      },
    };
  }
  const newlyTrashed = item.trashed && !inTrash(record);
  if (newlyTrashed) {
    if (unitsOf(wish.changes).length === 0)
      return { ...base, wish: { kind: "absent" } };
    return { ...base, wish: { kind: "deleted-there", changes } };
  }
  return { ...base, wish: { ...wish, changes, delivery: READY } };
}

export function missing(
  record: SendableAnnotation,
  libraryVersion: number,
): UnsentAnnotation {
  const { wish } = record;
  const copy = copyOf(record);
  const base = {
    ...record,
    libraryVersion: Math.max(record.libraryVersion, libraryVersion),
  };
  if (wish.kind === "delete") return { ...base, wish: { kind: "absent" } };
  if (!copy) return { ...base, wish: { ...wish, delivery: READY } };
  const whole = withUnknownCopy(base, {
    ...copy.fields,
    ...wantedFields(wish.changes),
  });
  const ownDelete =
    wish.delivery.kind === "unanswered" && wish.delivery.request === "delete";
  if (ownDelete || copy.trashed) return whole;
  return {
    ...whole,
    wish:
      unitsOf(wish.changes).length === 0
        ? { kind: "absent" }
        : { kind: "deleted-there", changes: whole.wish.changes },
  };
}

export function refusedBy(
  record: SendableAnnotation,
  refusal: Refusal,
): UnsentAnnotation {
  return withDelivery(
    record,
    sameRequest(record.wish) ? { kind: "refused", refusal } : READY,
  );
}

export function readRefused(
  record: SendableAnnotation,
  refusal: Refusal,
): UnsentAnnotation {
  const { delivery } = record.wish;
  return withDelivery(record, {
    kind: "refused",
    refusal,
    ...(delivery.kind === "unanswered" && { unanswered: delivery }),
  });
}

function sameRequest(wish: SaveWish | DeleteWish): boolean {
  if (wish.delivery.kind !== "unanswered") return false;
  const { request } = wish.delivery;
  if (wish.kind === "delete" || request === "delete")
    return wish.kind === "delete" && request === "delete";
  const now = wantedFields(wish.changes);
  return (
    unitsOf(now).length === unitsOf(request).length &&
    unitsOf(now).every((unit) => valueOf(now, unit) === valueOf(request, unit))
  );
}
