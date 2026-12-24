import type { Brand } from "effect";

import type { ResolvedAnnotationTypeName } from "@zotlit/db";

import type { NewAnnotationKey } from "./new-key.ts";

export type Unit = "mark" | "color" | "comment" | `tag:${string}`;

export const isTag = (unit: Unit): unit is `tag:${string}` =>
  unit.startsWith("tag:");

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

export type Refusal =
  | { readonly kind: "no-write-access" }
  | { readonly kind: "library-read-only" }
  | { readonly kind: "pdf-not-in-zotero" }
  | { readonly kind: "too-large" }
  | { readonly kind: "invalid"; readonly message: string };

type Unanswered = {
  readonly kind: "unanswered";
  readonly request: UnitFields | "delete";
};

export type Delivery =
  | { readonly kind: "ready" }
  | Unanswered
  | {
      readonly kind: "refused";
      readonly refusal: Refusal;
      /** Zotero refused the read, so it can have this request. */
      readonly unanswered?: Unanswered;
    };

export type SaveWish = {
  readonly kind: "save";
  readonly changes: UnitChanges;
  readonly delivery: Delivery;
};

export type DeleteWish = {
  readonly kind: "delete";
  readonly saw: UnitFields;
  readonly changes: UnitChanges;
  readonly theirs: UnitFields | null;
  readonly delivery: Delivery;
};

export type Wish =
  | SaveWish
  | DeleteWish
  | { readonly kind: "deleted-there"; readonly changes: UnitChanges }
  | { readonly kind: "absent" };

export interface AnnotationIdentity {
  readonly key: string;
  readonly userID: number;
  readonly attachmentKey: string;
  readonly type: ResolvedAnnotationTypeName;
}

export interface UnsentAnnotation extends AnnotationIdentity {
  readonly server: ServerState;
  readonly wish: Wish;
  readonly libraryVersion: number;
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

type Unsaved = UnsentAnnotation & { readonly wish: SaveWish };

export function created(
  identity: AnnotationIdentity & { readonly key: NewAnnotationKey },
  fields: UnitFields,
): Unsaved {
  return withNoCopy({ ...identity, libraryVersion: 0 }, "never-sent", fields);
}

export const withUnknownCopy = (
  base: Omit<UnsentAnnotation, "server" | "wish">,
  fields: UnitFields,
): Unsaved => withNoCopy(base, "unknown", fields);

/** With no copy from Zotero, the changes must hold the whole annotation. */
function withNoCopy(
  base: Omit<UnsentAnnotation, "server" | "wish">,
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
    wish: { kind: "save", changes, delivery: READY },
  };
}

export const inTrash = (record: UnsentAnnotation): boolean =>
  copyOf(record)?.trashed === true;

export const clashes = (changes: UnitChanges): boolean =>
  unitsOf(changes).some((unit) => changes[unit]!.theirs !== undefined);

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

const hasNothingToSave = (record: UnsentAnnotation, { changes }: SaveWish) =>
  unitsOf(changes).length === 0 && !inTrash(record);

export function nextStep(record: UnsentAnnotation): NextStep | null {
  const { wish } = record;
  if (hasQuestion(record) || wish.kind === "absent") return null;
  if (wish.kind === "deleted-there" || wish.delivery.kind === "refused")
    return null;
  if (wish.delivery.kind === "unanswered") return "read";
  if (wish.kind === "save")
    return hasNothingToSave(record, wish) ? null : "save";
  return copyOf(record) && !inTrash(record) ? "delete" : "read";
}

export function isCovered(
  record: UnsentAnnotation,
  replicaVersion: number,
): boolean {
  const { wish, libraryVersion } = record;
  const settled =
    wish.kind === "absent" ||
    (wish.kind === "save" &&
      wish.delivery.kind === "ready" &&
      hasNothingToSave(record, wish));
  return settled && replicaVersion >= libraryVersion;
}

export function newestCopy(
  record: UnsentAnnotation,
  row: ServerCopy | null,
): ServerCopy | null {
  const copy = copyOf(record);
  return copy && row && row.version > copy.version ? row : copy;
}

export function shownFields(
  record: UnsentAnnotation,
  row: ServerCopy | null,
): UnitFields | null {
  const { wish } = record;
  if (wish.kind === "absent") return null;
  if (
    wish.kind === "delete" &&
    (wish.theirs || wish.delivery.kind !== "refused")
  )
    return wish.theirs;
  return {
    ...newestCopy(record, row)?.fields,
    ...wantedFields(wish.changes),
  };
}
