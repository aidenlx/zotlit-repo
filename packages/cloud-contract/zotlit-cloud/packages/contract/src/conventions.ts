import { Context, Schema, SchemaTransformation } from "effect";
import { SecureRandom } from "effect/crypto";
import type { HttpApi, HttpApiGroup } from "effect/http-api";

import { ClientVersion } from "./middleware.ts";
import { RequestProblems } from "./problems.ts";

export const API_PREFIX = "/v1";

export const RetryClass = Context.Reference<"natural" | "keyed" | undefined>(
  "zotlit/contract/RetryClass",
  { defaultValue: () => undefined },
);
export const REQUEST_ID_HEADER = "request-id";

export const withConventions = <
  Id extends string,
  Groups extends HttpApiGroup.Constraint,
>(
  api: HttpApi.HttpApi<Id, Groups>,
) =>
  api.prefix(API_PREFIX).middleware(ClientVersion).middleware(RequestProblems);

const ISO_8601_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;

export const Timestamp = Schema.String.pipe(
  Schema.check(Schema.isPattern(ISO_8601_UTC)),
  Schema.annotate({
    identifier: "Timestamp",
    description: "An ISO 8601 time in UTC, such as 2027-01-01T12:34:56.789Z.",
  }),
  Schema.decodeTo(Schema.Date, SchemaTransformation.dateFromString),
);

const UnknownValue = Schema.String.pipe(
  Schema.decodeTo(
    Schema.Literal("unknown"),
    SchemaTransformation.transform<"unknown", string>({
      decode: () => "unknown",
      encode: (value) => value,
    }),
  ),
);

export function openEnum<const Values extends readonly [string, ...string[]]>(
  ...values: Values
) {
  return Schema.Union([Schema.Literals(values), UnknownValue]);
}

type OwnFields<Fields extends Schema.Struct.Fields> = Fields & {
  readonly object?: never;
  readonly id?: never;
};

export function resource<
  const Name extends string,
  Id extends Schema.Top,
  const Fields extends Schema.Struct.Fields,
>(object: Name, id: Id, fields: OwnFields<Fields>) {
  return Schema.Struct({ ...fields, object: Schema.tag(object), id });
}

export function singleton<
  const Name extends string,
  const Fields extends Schema.Struct.Fields,
>(object: Name, fields: OwnFields<Fields>) {
  return Schema.Struct<Fields & { readonly object: Schema.tag<Name> }>({
    ...fields,
    object: Schema.tag(object),
  });
}

export const ListQuery = Schema.Struct({
  limit: Schema.optionalKey(
    Schema.NumberFromString.pipe(
      Schema.check(
        Schema.isInt(),
        Schema.isBetween({ minimum: 1, maximum: 100 }),
      ),
    ),
  ),
  starting_after: Schema.optionalKey(Schema.String),
});

export function list<Item extends Schema.Top>(item: Item) {
  return {
    query: ListQuery,
    success: Schema.Struct({
      object: Schema.tag("list"),
      data: Schema.Array(item),
      has_more: Schema.Boolean,
    }),
  };
}

type BrandName<Brand extends string> = Parameters<
  typeof Schema.brand<Brand>
>[0];

export function opaqueId<const Brand extends string>(brand: BrandName<Brand>) {
  return Schema.String.pipe(Schema.brand<Brand>(brand));
}

export function prefixedId<const Brand extends string>(
  brand: BrandName<Brand>,
  prefix: string,
) {
  const schema = opaqueId<Brand>(brand).pipe(
    Schema.annotate({
      description: `An opaque id. The api makes it as ${prefix}_ and a random part.`,
    }),
  );
  return {
    schema,
    prefix,
    make: () =>
      schema.make(
        `${prefix}_${SecureRandom.uuidV4Unsafe().replaceAll("-", "")}`,
      ),
  };
}

export const AccountId = opaqueId("AccountId");
export type AccountId = typeof AccountId.Type;
