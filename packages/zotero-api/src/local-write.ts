import { Schema, SchemaGetter, SchemaTransformation } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";

import { retryAfterMs, RetryDelay } from "@zotlit/shared/retry-delay";

import {
  disabled,
  itemJSON,
  localLibrary,
  otherServer,
  server,
  unsupported,
} from "./local-read.ts";
import { Item } from "./object.ts";
import { refusal } from "./refusal.ts";
import { Source } from "./source.ts";

const optional = Schema.optionalKey;

const Denied = Schema.Struct({ denied: Schema.Literal(true) }).pipe(
  Schema.decodeTo(
    Schema.TaggedStruct("Denied", {}),
    SchemaTransformation.transform({
      decode: () => ({ _tag: "Denied" as const }),
      encode: () => ({ denied: true as const }),
    }),
  ),
  HttpApiSchema.status(403),
);

const cooldown = Schema.Struct({ "retry-after": optional(Schema.String) }).pipe(
  Schema.decodeTo(
    Schema.Struct({ retryAfterMs: Schema.UndefinedOr(RetryDelay) }),
    {
      decode: SchemaGetter.transform((headers) => ({
        retryAfterMs: retryAfterMs(headers),
      })),
      encode: SchemaGetter.transform(({ retryAfterMs: ms }) =>
        ms === undefined ? {} : { "retry-after": String(Math.ceil(ms / 1000)) },
      ),
    },
  ),
);

const writing = { "zotero-server-id": Schema.String };

const written = { ...server, "last-modified-version": Schema.Int };

const serverRefusals = [
  otherServer,
  refusal("PreconditionRequired", 428),
  unsupported,
];
const writeRefusals = [
  ...serverRefusals,
  refusal("Unauthorized", 401),
  refusal("Forbidden", 403),
];

const Tag = Schema.Struct({ tag: Schema.String, type: Schema.Int });

export const AnnotationDraft = Schema.Struct({
  annotationType: Schema.Literals([
    "highlight",
    "underline",
    "note",
    "image",
    "ink",
    "text",
  ]),
  itemType: Schema.Literal("annotation"),
  parentItem: Schema.NonEmptyString,
  annotationText: optional(Schema.String),
  annotationComment: Schema.String,
  annotationColor: Schema.String,
  annotationPageLabel: Schema.String,
  annotationSortIndex: Schema.String,
  annotationPosition: Schema.String,
  tags: optional(Schema.Array(Tag)),
});

export const ItemPatch = Schema.Struct({
  version: Schema.Int,
  annotationColor: optional(Schema.String),
  annotationComment: optional(Schema.String),
  annotationText: optional(Schema.String),
  annotationSortIndex: optional(Schema.String),
  annotationPosition: optional(Schema.String),
  tags: optional(Schema.Array(Tag)),
  lastRead: optional(Schema.Int),
});

const Refused = Schema.StructWithRest(
  Schema.Struct({ code: Schema.Int, message: Schema.String }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);

export const WriteResult = Schema.StructWithRest(
  Schema.Struct({
    successful: Schema.Record(Schema.String, Item),
    success: Schema.Record(Schema.String, Schema.String),
    failed: Schema.Record(Schema.String, Refused),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);

const itemPath = "/api/:libraryType/:libraryID/items/:itemKey";
const item = { ...localLibrary, itemKey: Schema.NonEmptyString };

const gate = [
  "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:278",
  "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:278",
  "zotero@10.0.0:chrome/content/zotero/xpcom/server/server.js:393",
  "zotero@10.0.10:chrome/content/zotero/xpcom/server/server.js:385",
  "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:630",
  "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:635",
  "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:630",
  "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:635",
];

const auth = [
  "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:676",
  "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:199",
  "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:676",
  "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:199",
  "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:671",
  "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:671",
  "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:317",
  "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:317",
];

export const LocalWrite = HttpApiGroup.make("localWrite").add(
  HttpApiEndpoint.post("authorize", "/api/local/authorize", {
    headers: writing,
    payload: Schema.Struct({ appName: Schema.String }),
    success: HttpApiSchema.WithHeaders(
      Schema.StructWithRest(
        Schema.Struct({ key: Schema.String, remember: Schema.Boolean }),
        [Schema.Record(Schema.String, Schema.Unknown)],
      ),
      server,
    ),
    error: [
      ...serverRefusals,
      Denied,
      disabled,
      HttpApiSchema.WithHeaders(refusal("TooManyRequests", 429), cooldown),
    ],
  }).annotate(Source, [
    ...gate,
    "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:868",
    "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:864",
    "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:856",
    "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:845",
    "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:635",
    "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:630",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:868",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:864",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:856",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:845",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:635",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:630",
  ]),
  HttpApiEndpoint.post("createItems", "/api/:libraryType/:libraryID/items", {
    params: localLibrary,
    headers: { ...writing, "zotero-write-token": Schema.String },
    payload: Schema.Array(AnnotationDraft),
    success: HttpApiSchema.WithHeaders(WriteResult, written),
    error: [...writeRefusals, refusal("BadRequest", 400)],
  }).annotate(Source, [
    ...gate,
    ...auth,
    ...itemJSON,
    "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:1058",
    "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:671",
    "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:317",
    "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:702",
    "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:2023",
    "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:2118",
    "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:2711",
    "zotero@10.0.0:chrome/content/zotero/xpcom/data/item.js:5679",
    "zotero@10.0.0:chrome/content/zotero/xpcom/data/item.js:5788",
    "zotero@10.0.0:chrome/content/zotero/xpcom/data/item.js:4508",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:1058",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:671",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:317",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:702",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:2033",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:2127",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:2719",
    "zotero@10.0.10:chrome/content/zotero/xpcom/data/item.js:5702",
    "zotero@10.0.10:chrome/content/zotero/xpcom/data/item.js:5811",
    "zotero@10.0.10:chrome/content/zotero/xpcom/data/item.js:4531",
  ]),
  HttpApiEndpoint.patch("updateItem", itemPath, {
    params: item,
    headers: writing,
    payload: ItemPatch,
    success: HttpApiSchema.WithHeaders(HttpApiSchema.NoContent, written),
    error: [...writeRefusals, refusal("BadRequest", 400)],
  }).annotate(Source, [
    ...gate,
    ...auth,
    "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:1226",
    "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:2232",
    "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:2168",
    "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:2179",
    "zotero@10.0.0:chrome/content/zotero/xpcom/data/item.js:5794",
    "zotero@10.0.0:chrome/content/zotero/xpcom/data/item.js:5795",
    "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:317",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:1226",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:2240",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:2177",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:2188",
    "zotero@10.0.10:chrome/content/zotero/xpcom/data/item.js:5817",
    "zotero@10.0.10:chrome/content/zotero/xpcom/data/item.js:5818",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:317",
  ]),
  HttpApiEndpoint.delete("deleteItem", itemPath, {
    params: item,
    headers: { ...writing, "if-unmodified-since-version": Schema.Int },
    success: HttpApiSchema.WithHeaders(HttpApiSchema.NoContent, written),
    error: [
      ...writeRefusals,
      refusal("NotFound", 404),
      refusal("BadRequest", 400),
    ],
  }).annotate(Source, [
    ...gate,
    ...auth,
    "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:1229",
    "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:2312",
    "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:2320",
    "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:2326",
    "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:2339",
    "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:2324",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:1229",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:2320",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:2328",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:2334",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:2347",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:2332",
  ]),
);
