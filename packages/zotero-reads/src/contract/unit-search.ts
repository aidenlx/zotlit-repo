import { Schema } from "effect";

import type { UnitKind as StoredUnitKind } from "@zotlit/db/search";
import type { SearchGroup, SearchTerm } from "@zotlit/shared/search-string";

import { SearchComponentSchema } from "./search-index-state.ts";

type Expect<T extends true> = T;
type Equals<A, B> = [A, B] extends [B, A] ? true : false;

export const UNIT_KINDS = ["annotation", "note", "abstract"] as const;
export const UnitKindSchema = Schema.Literals(UNIT_KINDS);
export type UnitKind = typeof UnitKindSchema.Type;

const SearchTermSchema = Schema.Struct({
  text: Schema.String,
  quoted: Schema.Boolean,
  excluded: Schema.Boolean,
});

const SearchGroupSchema = Schema.NonEmptyArray(SearchTermSchema);

export const UnitSearchPayload = {
  terms: Schema.Array(SearchGroupSchema),
  kinds: Schema.optionalKey(Schema.Array(UnitKindSchema)),
  libraryIDs: Schema.Array(Schema.Int),
  limit: Schema.Int,
};

const UnitRangesSchema = Schema.Array(Schema.Tuple([Schema.Int, Schema.Int]));

export const UnitHitSchema = Schema.Struct({
  kind: UnitKindSchema,
  key: Schema.String,
  itemID: Schema.Int,
  attachmentID: Schema.NullOr(Schema.Int),
  parentItemID: Schema.Int,
  libraryID: Schema.Int,
  score: Schema.Finite,
  ranges: Schema.Struct({
    text: Schema.optionalKey(UnitRangesSchema),
    comment: Schema.optionalKey(UnitRangesSchema),
    abstract: Schema.optionalKey(UnitRangesSchema),
    note: Schema.optionalKey(UnitRangesSchema),
  }),
});
export type UnitHit = typeof UnitHitSchema.Type;

export const UnitIndexStateSchema = Schema.Union([
  Schema.TaggedStruct("Ready", {}),
  Schema.TaggedStruct("Building", { done: Schema.Int, total: Schema.Int }),
  Schema.TaggedStruct("Unavailable", {
    reason: Schema.Union([SearchComponentSchema, Schema.Literal("index")]),
  }),
]);
export type UnitIndexState = typeof UnitIndexStateSchema.Type;

export const UnitSearchAnswerSchema = Schema.Struct({
  hits: Schema.Array(UnitHitSchema),
  state: UnitIndexStateSchema,
  cut: Schema.Boolean,
});
export type UnitSearchAnswer = typeof UnitSearchAnswerSchema.Type;

export const unitSearchUnavailable = (
  reason: Extract<UnitIndexState, { _tag: "Unavailable" }>["reason"],
): UnitSearchAnswer => ({
  hits: [],
  state: { _tag: "Unavailable", reason },
  cut: false,
});

type _UnitKind = Expect<Equals<UnitKind, StoredUnitKind>>;
type _SearchTerm = Expect<Equals<typeof SearchTermSchema.Type, SearchTerm>>;
type _SearchGroup = Expect<
  Equals<typeof SearchGroupSchema.Type, SearchGroup<SearchTerm>>
>;
