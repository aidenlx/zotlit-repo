import { Schema } from "effect";

export const LibraryAccess = Schema.Literals([
  "edit",
  "no-permission",
  "group-read-only",
]);
export type LibraryAccess = typeof LibraryAccess.Type;

export const OnlineAccess = Schema.Struct({
  userID: Schema.Int,
  library: Schema.NullOr(
    Schema.Struct({ access: LibraryAccess, notes: Schema.Boolean }),
  ),
  groups: Schema.Record(Schema.String, LibraryAccess),
});
export type OnlineAccess = typeof OnlineAccess.Type;

/** `groupID` is `null` for My Library. */
export interface AskedLibrary {
  readonly groupID: number | null;
}

export type EditAccess =
  | { readonly kind: "unknown" }
  | { readonly kind: "known"; readonly access: OnlineAccess }
  | {
      readonly kind: "blocked";
      readonly problem: string;
      /** The rights of this account by the last answer of Zotero. */
      readonly last?: OnlineAccess;
    };

export interface AccessAnswer {
  readonly access: EditAccess;
  /** Grows with each answer, also with an equal one. */
  readonly serial: number;
  /** Grows with each new key, and with each sync that has a new or changed group. */
  readonly era: number;
}
