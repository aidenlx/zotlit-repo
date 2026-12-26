import { Predicate, Schema, SchemaGetter } from "effect";

import type { SearchKind } from "@zotlit/item-query";
import { nameDictionary } from "@zotlit/item-query/name-dictionary";
import type { NameDictionary } from "@zotlit/item-query/name-dictionary";
import { DELIMITED_FORMATS } from "@zotlit/shared/delimited";

import { libraryScopeWire } from "./library-scope.ts";

export const QUERY_DATASETS = ["items", "attachments", "annotations"] as const;

const NamedLibraries = Schema.Struct({
  scope: libraryScopeWire,
  parameter: Schema.Literal("library"),
});
export type NamedLibraries = typeof NamedLibraries.Type;

const Formulas = Schema.declare(
  (input: unknown): input is Readonly<Record<string, string>> =>
    Predicate.isObject(input) &&
    Object.values(input).every((text) => typeof text === "string"),
).pipe(
  Schema.decodeTo(
    Schema.declare((input: unknown): input is NameDictionary<string> =>
      Predicate.isObject(input),
    ),
    {
      decode: SchemaGetter.transform((record) =>
        nameDictionary(Object.entries(record)),
      ),
      encode: SchemaGetter.transform((dictionary) => ({ ...dictionary })),
    },
  ),
);

export const SEARCH_IN = [
  "item",
  "annotation",
  "note",
  "abstract",
  "page",
] as const satisfies readonly SearchKind[];

export const QUERY_EXPORT_FORMATS = ["json", ...DELIMITED_FORMATS] as const;

export const DecodedQuery = Schema.Struct({
  from: Schema.Literals(QUERY_DATASETS),
  libraries: Schema.NullOr(NamedLibraries),
  limit: Schema.NullOr(Schema.Int),
  group: Schema.optionalKey(Schema.String),
  filter: Schema.optionalKey(Schema.String),
  search: Schema.optionalKey(Schema.String),
  searchKinds: Schema.optionalKey(Schema.Array(Schema.Literals(SEARCH_IN))),
  fields: Schema.optionalKey(Schema.Array(Schema.String)),
  formulas: Schema.optionalKey(Formulas),
  sort: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        field: Schema.String,
        direction: Schema.Literals(["asc", "desc"]),
      }),
    ),
  ),
  output: Schema.optionalKey(Schema.String),
  format: Schema.Literals(QUERY_EXPORT_FORMATS),
  id: Schema.optionalKey(Schema.String),
  context: Schema.optionalKey(
    Schema.Struct({
      item: Schema.optionalKey(Schema.String),
      attachment: Schema.optionalKey(Schema.String),
    }),
  ),
});
export type DecodedQuery = typeof DecodedQuery.Type;

export const DecodedValues = Schema.Struct({
  kind: Schema.Literals(["collections", "tags"]),
  match: Schema.optionalKey(Schema.String),
  limit: Schema.NullOr(Schema.Int),
  libraries: Schema.NullOr(NamedLibraries),
});
export type DecodedValues = typeof DecodedValues.Type;
