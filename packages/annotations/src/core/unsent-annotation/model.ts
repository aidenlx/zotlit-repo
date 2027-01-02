import type { Brand } from "effect";

import type { ResolvedAnnotationTypeName } from "@zotlit/db";
import type { Target } from "@zotlit/plugin-services/core/zotero-writes/answers.ts";

import { markOf } from "./mark.ts";
import type { NewAnnotationKey } from "./new-key.ts";
import type { LimitedField } from "./stored-form.ts";
import { isTooLong, isZoteroOrg } from "./stored-form.ts";

export type Unit = "mark" | "color" | "comment" | `tag:${string}`;

export const isTag = (unit: Unit): unit is `tag:${string}` =>
  unit.startsWith("tag:");

export const tagNameOf = (unit: `tag:${string}`): string =>
  unit.slice("tag:".length);

export type UnitValue = string | null;

export type UnitFields = Readonly<Partial<Record<Unit, UnitValue>>>;

export interface ServerCopy {
  readonly version: number;
  readonly fields: UnitFields;
  readonly trashed: boolean;
}

type NoCopy = ("never-sent" | "unknown") & Brand.Brand<"NoCopy">;

export type ServerState = ServerCopy | NoCopy;

export interface UnitChange {
  readonly seen: UnitValue;
  readonly to: UnitValue;
  readonly theirs?: { readonly value: UnitValue };
}

export type UnitChanges = Readonly<Partial<Record<Unit, UnitChange>>>;

/** Zotero refuses this annotation. `delivery.ts` judges the access to its library. */
export type Refusal =
  | { readonly kind: "pdf-not-in-zotero" }
  | { readonly kind: "too-large" }
  | { readonly kind: "invalid"; readonly message: string };

export type QuestionField = "comment" | "color" | "position" | "text";

export interface OpenQuestion {
  /** The user first, then Zotero. */
  readonly kind: "change-vs-change" | "delete-vs-change";
  /** Those that differ. Empty: only tags or the page label, or not known. */
  readonly fields: readonly QuestionField[];
}

export type Delivery =
  | { readonly kind: "ready" }
  /** Zotero can have it. Only a read tells. */
  | { readonly kind: "unanswered"; readonly request: UnitFields | "delete" }
  /** Zotero did not take it, because it has another version or none. */
  | { readonly kind: "rejected" }
  | { readonly kind: "refused"; readonly refusal: Refusal };

export type SaveWish = {
  readonly kind: "save";
  readonly changes: UnitChanges;
};

export type DeleteWish = {
  readonly kind: "delete";
  readonly before: "save" | "deleted-there";
  readonly saw: UnitFields;
  readonly changes: UnitChanges;
  readonly theirs: UnitFields | null;
};

export type Wish =
  | SaveWish
  | DeleteWish
  | { readonly kind: "deleted-there"; readonly changes: UnitChanges }
  | { readonly kind: "absent" };

export type { Target };

export interface AnnotationIdentity {
  readonly key: string;
  readonly target: Target;
  readonly attachmentKey: string;
  readonly type: ResolvedAnnotationTypeName;
}

export interface UnsentAnnotation extends AnnotationIdentity {
  readonly server: ServerState;
  readonly wish: Wish;
  readonly delivery: Delivery;
  readonly tagTyping?: string;
  readonly libraryVersion: number;
  /**
   * Epoch milliseconds of the first change since Zotero last had everything.
   * `null`: Zotero needs nothing more.
   */
  readonly unsentSince: number | null;
}

export type NextStep = "read" | "save" | "delete";

export const READY: Delivery = { kind: "ready" };

export const unitsOf = (of: Readonly<Partial<Record<Unit, unknown>>>): Unit[] =>
  Object.keys(of) as Unit[];

export const valueOf = (fields: UnitFields, unit: Unit): UnitValue =>
  fields[unit] ?? null;

export function mapChanges(
  changes: UnitChanges,
  map: (unit: Unit, change: UnitChange) => UnitChange | null,
): UnitChanges {
  return Object.fromEntries(
    unitsOf(changes).flatMap((unit) => {
      const next = map(unit, changes[unit]!);
      return next ? [[unit, next]] : [];
    }),
  );
}

export const wantedFields = (changes: UnitChanges): UnitFields =>
  Object.fromEntries(unitsOf(changes).map((unit) => [unit, changes[unit]!.to]));

export const copyOf = ({ server }: UnsentAnnotation): ServerCopy | null =>
  typeof server === "string" ? null : server;

type Base = Omit<UnsentAnnotation, "server" | "wish" | "delivery">;
type Unsaved = UnsentAnnotation & { readonly wish: SaveWish };

export function created(
  identity: AnnotationIdentity & { readonly key: NewAnnotationKey },
  fields: UnitFields,
): Unsaved {
  return withNoCopy(
    { ...identity, libraryVersion: 0, unsentSince: null },
    "never-sent",
    fields,
  );
}

export const withUnknownCopy = (base: Base, fields: UnitFields): Unsaved =>
  withNoCopy(base, "unknown", fields);

/** With no copy from Zotero, the changes must hold the whole annotation. */
function withNoCopy(
  base: Base,
  server: "never-sent" | "unknown",
  fields: UnitFields,
): Unsaved {
  const changes = Object.fromEntries(
    unitsOf(fields).flatMap((unit) => {
      const to = valueOf(fields, unit);
      return to === null ? [] : [[unit, { seen: null, to }]];
    }),
  );
  return {
    ...base,
    server: server as NoCopy,
    wish: { kind: "save", changes },
    delivery: READY,
  };
}

/** The next save makes again what Zotero had and deleted. */
export const comesBack = (record: UnsentAnnotation): boolean =>
  record.server === "unknown" && nextStep(record) === "save";

export const underNewKey = (
  record: UnsentAnnotation,
  key: NewAnnotationKey,
): UnsentAnnotation => ({ ...record, key, server: "never-sent" as NoCopy });

export const inTrash = (record: UnsentAnnotation): boolean =>
  copyOf(record)?.trashed === true;

export const clashingUnits = (changes: UnitChanges): Unit[] =>
  unitsOf(changes).filter((unit) => changes[unit]!.theirs !== undefined);

export const clashes = (changes: UnitChanges): boolean =>
  clashingUnits(changes).length > 0;

export const asksAboutDelete = ({ wish }: UnsentAnnotation): boolean =>
  wish.kind === "delete" && wish.theirs !== null;

export function hasQuestion({ wish }: UnsentAnnotation): boolean {
  switch (wish.kind) {
    case "save":
      return clashes(wish.changes);
    case "delete":
      return wish.theirs !== null;
    case "deleted-there":
      return true;
    case "absent":
      return false;
  }
}

/** Zotero needs nothing more for it. */
function isDone(record: UnsentAnnotation): boolean {
  const { wish, delivery } = record;
  if (wish.kind !== "save") return wish.kind === "absent";
  const hasChanges = unitsOf(wish.changes).length > 0 || inTrash(record);
  return !hasChanges && delivery.kind !== "unanswered";
}

export const sinceKept = (
  record: UnsentAnnotation,
  replaced: UnsentAnnotation | null,
  now: number,
): UnsentAnnotation => ({
  ...record,
  unsentSince: isDone(record) ? null : (replaced?.unsentSince ?? now),
});

export function tooLongField({
  target,
  wish,
  delivery,
}: UnsentAnnotation): LimitedField | null {
  if (!isZoteroOrg(target)) return null;
  if (wish.kind !== "save" || delivery.kind !== "ready") return null;
  const wanted = wantedFields(wish.changes);
  if (isTooLong("text", markOf(wanted).text)) return "text";
  const hasLongTag = unitsOf(wanted).some(
    (unit) =>
      isTag(unit) &&
      valueOf(wanted, unit) !== null &&
      isTooLong("tag", tagNameOf(unit)),
  );
  return hasLongTag ? "tag" : null;
}

export function nextStep(record: UnsentAnnotation): NextStep | null {
  const { wish, delivery } = record;
  if (hasQuestion(record) || isDone(record) || delivery.kind === "refused")
    return null;
  if (delivery.kind !== "ready") return "read";
  if (wish.kind === "save") return tooLongField(record) ? null : "save";
  return copyOf(record) && !inTrash(record) ? "delete" : "read";
}

export const isCovered = (
  record: UnsentAnnotation,
  replicaVersion: number,
): boolean =>
  isDone(record) &&
  (record.tagTyping === undefined || record.wish.kind === "absent") &&
  replicaVersion >= record.libraryVersion;

export function newestCopy(
  record: UnsentAnnotation,
  row: ServerCopy | null,
): ServerCopy | null {
  const copy = copyOf(record);
  return copy && row && row.version > copy.version ? row : copy;
}

export interface Beside {
  /** The annotation in the replica. */
  readonly row: ServerCopy | null;
  /** Zotero does not take the change (`isTurnedDown`), so a deleted mark is back. */
  readonly turnedDown: boolean;
}

export function shownFields(
  record: UnsentAnnotation,
  { row, turnedDown }: Beside,
): UnitFields | null {
  const { wish } = record;
  if (wish.kind === "absent") return null;
  if (wish.kind === "delete" && (wish.theirs || !turnedDown))
    return wish.theirs;
  return {
    ...newestCopy(record, row)?.fields,
    ...wantedFields(wish.changes),
  };
}
