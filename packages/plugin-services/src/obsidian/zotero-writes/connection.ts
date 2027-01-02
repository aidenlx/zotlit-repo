import type {
  ItemDeleted,
  ItemRead,
  ItemWrite,
  ItemWritten,
  Target,
} from "#core/zotero-writes/answers.ts";
import type { Effect } from "effect";

export interface ZoteroReply<Answer> {
  readonly answer: Answer;
  readonly pauseMs: number | null;
}

export interface ZoteroConnection {
  readonly target: Target;
  /** An edit in Zotero can keep the version, so the version alone does not tell. */
  readonly editKeepsVersion: boolean;
  /** Finds an item in the trash too. */
  readonly readItem: (
    indexedKey: string,
  ) => Effect.Effect<ZoteroReply<ItemRead>>;
  /** Writes items of the library of `indexedKey`, in their order. */
  readonly writeItems: (
    indexedKey: string,
    writes: readonly ItemWrite[],
  ) => Effect.Effect<ZoteroReply<readonly ItemWritten[]>>;
  readonly deleteItem: (
    indexedKey: string,
    version: number,
  ) => Effect.Effect<ZoteroReply<ItemDeleted>>;
  readonly whyForbidden: (
    indexedKey: string,
  ) => Effect.Effect<"read-only" | "unauthorized">;
}
