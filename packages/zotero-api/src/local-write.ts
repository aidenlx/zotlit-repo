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
import { Item, Setting } from "./object.ts";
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
  key: Schema.NonEmptyString,
  version: Schema.Int,
});

/** A paper that has a title only, as Zotero's own "Create Parent Item" makes it. */
export const PaperDraft = Schema.Struct({
  key: Schema.NonEmptyString,
  version: Schema.Literal(0),
  itemType: Schema.Literal("document"),
  title: Schema.NonEmptyString,
  collections: Schema.Array(Schema.String),
});
export type PaperDraft = typeof PaperDraft.Type;

/** Zotero keeps each field that a change does not name. */
export const ItemChange = Schema.Struct({
  key: Schema.NonEmptyString,
  version: Schema.Int,
  annotationColor: optional(Schema.String),
  annotationComment: optional(Schema.String),
  annotationText: optional(Schema.String),
  annotationSortIndex: optional(Schema.String),
  annotationPosition: optional(Schema.String),
  tags: optional(Schema.Array(Tag)),
  /** Zotero takes it for a file of My Library only. */
  lastRead: optional(Schema.Int),
  parentItem: optional(
    Schema.Union([Schema.NonEmptyString, Schema.Literal(false)]),
  ),
  collections: optional(Schema.Array(Schema.String)),
  deleted: optional(Schema.Literals([0, 1])),
});
export type ItemChange = typeof ItemChange.Type;

const Refused = Schema.StructWithRest(
  Schema.Struct({ code: Schema.Int, message: Schema.String }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);

export const WriteResult = Schema.StructWithRest(
  Schema.Struct({
    successful: Schema.Record(Schema.String, Item),
    success: Schema.Record(Schema.String, Schema.String),
    unchanged: Schema.Record(Schema.String, Schema.String),
    failed: Schema.Record(Schema.String, Refused),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);

const itemPath = "/api/:libraryType/:libraryID/items/:itemKey";
const item = { ...localLibrary, itemKey: Schema.NonEmptyString };

const gate = [
  "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:278",
  "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:303",
  "zotero@10.0.0:chrome/content/zotero/xpcom/server/server.js:393",
  "zotero@05bb142:chrome/content/zotero/xpcom/server/server.js:385",
  "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:630",
  "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:635",
  "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:655",
  "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:660",
];

const auth = [
  "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:676",
  "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:199",
  "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:701",
  "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:224",
  "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:671",
  "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:696",
  "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:317",
  "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:342",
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
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:893",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:889",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:881",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:870",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:660",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:655",
  ]),
  HttpApiEndpoint.post("createItems", "/api/:libraryType/:libraryID/items", {
    params: localLibrary,
    headers: writing,
    payload: Schema.Array(
      Schema.Union([AnnotationDraft, PaperDraft, ItemChange]),
    ),
    success: HttpApiSchema.WithHeaders(WriteResult, written),
    error: [...writeRefusals, refusal("BadRequest", 400)],
  }).annotate(Source, [
    ...gate,
    ...auth,
    ...itemJSON,
    "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:1058",
    "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:671",
    "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:317",
    "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:2023",
    "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:2067",
    "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:2072",
    "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:2077",
    "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:2096",
    "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:2118",
    "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:2711",
    "zotero@10.0.0:chrome/content/zotero/xpcom/data/item.js:5679",
    "zotero@10.0.0:chrome/content/zotero/xpcom/data/item.js:5788",
    "zotero@10.0.0:chrome/content/zotero/xpcom/data/item.js:5966",
    "zotero@10.0.0:chrome/content/zotero/xpcom/data/item.js:4508",
    "zotero@10.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:1996",
    "zotero@10.0.0:chrome/content/zotero/xpcom/data/item.js:5942",
    "zotero@10.0.0:chrome/content/zotero/xpcom/data/item.js:5956",
    "zotero@10.0.0:chrome/content/zotero/xpcom/data/item.js:1954",
    "zotero@10.0.0:chrome/content/zotero/xpcom/data/item.js:5728",
    "zotero@10.0.0:chrome/content/zotero/xpcom/data/item.js:3843",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:1288",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:696",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:342",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:2450",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:2494",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:2499",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:2504",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:2522",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:2544",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:3136",
    "zotero@05bb142:chrome/content/zotero/xpcom/data/item.js:5757",
    "zotero@05bb142:chrome/content/zotero/xpcom/data/item.js:5866",
    "zotero@05bb142:chrome/content/zotero/xpcom/data/item.js:6044",
    "zotero@05bb142:chrome/content/zotero/xpcom/data/item.js:4586",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:2280",
    "zotero@05bb142:chrome/content/zotero/xpcom/data/item.js:6020",
    "zotero@05bb142:chrome/content/zotero/xpcom/data/item.js:6034",
    "zotero@05bb142:chrome/content/zotero/xpcom/data/item.js:2007",
    "zotero@05bb142:chrome/content/zotero/xpcom/data/item.js:5806",
    "zotero@05bb142:chrome/content/zotero/xpcom/data/item.js:3921",
  ]),
  HttpApiEndpoint.post(
    "writeSetting",
    "/api/:libraryType/:libraryID/settings",
    {
      params: localLibrary,
      headers: writing,
      payload: Schema.Record(Schema.String, Setting),
      success: HttpApiSchema.WithHeaders(HttpApiSchema.NoContent, written),
      error: [
        ...writeRefusals,
        refusal("NotFound", 404),
        refusal("BadRequest", 400),
      ],
    },
  ).annotate(Source, [
    ...gate,
    ...auth,
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:1016",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:1019",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:1056",
    // Zotero 10 answers that its POST to settings does not support the method.
    "zotero@10.0.0:chrome/content/zotero/xpcom/server/server.js:362",
    "zotero@10.0.0:chrome/content/zotero/xpcom/data/item.js:2231",
    "zotero@10.0.0:chrome/content/zotero/xpcom/data/item.js:3844",
    "zotero@10.0.0:chrome/content/zotero/xpcom/data/item.js:4039",
    "zotero@10.0.0:chrome/content/zotero/xpcom/data/item.js:3979",
    "zotero@10.0.0:chrome/content/zotero/xpcom/attachmentReadObserver.js:55",
    "zotero@10.0.0:chrome/content/zotero/xpcom/sync/syncLocal.js:1885",
    "zotero@10.0.0:chrome/content/zotero/xpcom/sync/syncLocal.js:1960",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:1126",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:1147",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:1155",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:1157",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:2336",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:2379",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:2393",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:2397",
    "zotero@05bb142:chrome/content/zotero/xpcom/syncedSettings.js:40",
    "zotero@05bb142:chrome/content/zotero/xpcom/data/item.js:2284",
    "zotero@05bb142:chrome/content/zotero/xpcom/data/item.js:3921",
    "zotero@05bb142:chrome/content/zotero/xpcom/data/item.js:4117",
    "zotero@05bb142:chrome/content/zotero/xpcom/data/item.js:4057",
    "zotero@05bb142:chrome/content/zotero/xpcom/attachmentReadObserver.js:55",
    "zotero@05bb142:chrome/content/zotero/xpcom/attachmentReadObserver.js:114",
    "zotero@05bb142:chrome/content/zotero/xpcom/sync/syncLocal.js:2066",
    "zotero@05bb142:chrome/content/zotero/xpcom/sync/syncLocal.js:2141",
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
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:1459",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:2737",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:2745",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:2751",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:2764",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:2749",
  ]),
);
