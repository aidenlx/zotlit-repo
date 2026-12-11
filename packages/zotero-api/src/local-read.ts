import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";

import { CslItem, Item, Library } from "./object.ts";
import { refusal } from "./refusal.ts";
import { Source } from "./source.ts";

const optional = Schema.optionalKey;

export const localLibrary = {
  libraryType: Schema.Literals(["users", "groups"]),
  libraryID: Schema.Int,
};

export const server = {
  "zotero-api-version": optional(Schema.String),
  "zotero-server-id": optional(Schema.String),
};

export const disabled = refusal("Forbidden", 403);
export const unsupported = refusal("NotImplemented", 501);
export const otherServer = refusal("PreconditionFailed", 412);

const libraryRefusals = [
  refusal("BadRequest", 400),
  disabled,
  otherServer,
  unsupported,
];
const itemRefusals = [...libraryRefusals, refusal("NotFound", 404)];

const asking = { "zotero-server-id": optional(Schema.String) };

const CslEntry = Schema.StructWithRest(
  Schema.Struct({
    key: Schema.NonEmptyString,
    library: Library,
    csljson: Schema.fromJsonString(Schema.Array(CslItem)),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);

const gate = [
  "zotero@9.0.0:chrome/content/zotero/xpcom/server/server.js:413",
  "zotero@9.0.0:chrome/content/zotero/xpcom/server/server.js:422",
  "zotero@9.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:115",
  "zotero@10.0.10:chrome/content/zotero/xpcom/server/server.js:413",
  "zotero@10.0.10:chrome/content/zotero/xpcom/server/server.js:420",
  "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:278",
  "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:254",
];

export const itemJSON = [
  "zotero@9.0.0:chrome/content/zotero/xpcom/data/dataObject.js:1371",
  "zotero@9.0.0:chrome/content/zotero/xpcom/data/dataObject.js:1372",
  "zotero@9.0.0:chrome/content/zotero/xpcom/data/item.js:5717",
  "zotero@9.0.0:chrome/content/zotero/xpcom/data/item.js:5763",
  "zotero@9.0.0:chrome/content/zotero/xpcom/data/item.js:5800",
  "zotero@9.0.0:chrome/content/zotero/xpcom/data/item.js:5815",
  "zotero@9.0.0:chrome/content/zotero/xpcom/data/item.js:3541",
  "zotero@9.0.0:chrome/content/zotero/xpcom/data/item.js:5775",
  "zotero@9.0.0:chrome/content/zotero/xpcom/data/item.js:5779",
  "zotero@9.0.0:chrome/content/zotero/xpcom/data/item.js:5934",
  "zotero@10.0.10:chrome/content/zotero/xpcom/data/dataObject.js:1503",
  "zotero@10.0.10:chrome/content/zotero/xpcom/data/dataObject.js:1504",
  "zotero@10.0.10:chrome/content/zotero/xpcom/data/item.js:6008",
  "zotero@10.0.10:chrome/content/zotero/xpcom/data/item.js:6054",
  "zotero@10.0.10:chrome/content/zotero/xpcom/data/item.js:6091",
  "zotero@10.0.10:chrome/content/zotero/xpcom/data/item.js:6106",
  "zotero@10.0.10:chrome/content/zotero/xpcom/data/item.js:3828",
  "zotero@10.0.10:chrome/content/zotero/xpcom/data/item.js:4114",
  "zotero@10.0.10:chrome/content/zotero/xpcom/data/item.js:6228",
  "zotero@10.0.10:chrome/content/zotero/xpcom/data/item.js:6232",
  "zotero@10.0.10:chrome/content/zotero/xpcom/data/item.js:6233",
];

export const LocalRead = HttpApiGroup.make("localRead").add(
  HttpApiEndpoint.get("root", "/api/", {
    success: HttpApiSchema.WithHeaders(
      Schema.String.pipe(HttpApiSchema.asText()),
      {
        ...server,
        "zotero-api-version": Schema.String,
        "zotero-schema-version": optional(Schema.String),
      },
    ),
    error: [disabled, unsupported],
  }).annotate(Source, [
    ...gate,
    "zotero@9.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:418",
    "zotero@9.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:388",
    "zotero@9.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:389",
    "zotero@9.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:390",
    "zotero@9.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:103",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:811",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:592",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:593",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:594",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:250",
  ]),
  HttpApiEndpoint.get("item", "/api/:libraryType/:libraryID/items/:itemKey", {
    params: { ...localLibrary, itemKey: Schema.NonEmptyString },
    headers: asking,
    success: HttpApiSchema.WithHeaders(Item, server),
    error: itemRefusals,
  }).annotate(Source, [
    ...gate,
    ...itemJSON,
    "zotero@9.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:743",
    "zotero@9.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:739",
    "zotero@9.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:127",
    "zotero@9.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:900",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:1237",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:1233",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:290",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:635",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:1718",
  ]),
  HttpApiEndpoint.get(
    "children",
    "/api/:libraryType/:libraryID/items/:itemKey/children",
    {
      params: { ...localLibrary, itemKey: Schema.NonEmptyString },
      query: {
        itemType: Schema.Literal("annotation"),
        limit: Schema.Int,
        start: Schema.Int,
        sort: Schema.Literal("dateAdded"),
        direction: Schema.Literal("asc"),
      },
      headers: asking,
      success: HttpApiSchema.WithHeaders(Schema.Array(Item), {
        ...server,
        "total-results": Schema.Int,
      }),
      error: itemRefusals,
    },
  ).annotate(Source, [
    ...gate,
    ...itemJSON,
    "zotero@9.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:726",
    "zotero@9.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:654",
    "zotero@9.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:163",
    "zotero@9.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:214",
    "zotero@9.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:225",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:1213",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:1141",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:345",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:396",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:407",
  ]),
  HttpApiEndpoint.get("cslItems", "/api/:libraryType/:libraryID/items", {
    params: localLibrary,
    query: { itemKey: Schema.String, include: Schema.Literal("csljson") },
    success: Schema.Array(CslEntry),
    error: libraryRefusals,
  }).annotate(Source, [
    ...gate,
    "zotero@9.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:709",
    "zotero@9.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:637",
    "zotero@9.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:923",
    "zotero@9.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:931",
    "zotero@9.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:103",
    "zotero@9.0.0:translators/CSL JSON.js:163",
    "zotero@9.0.0:chrome/content/zotero/xpcom/utilities/utilities_item.js:73",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:1196",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:1124",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:1743",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:1751",
    "zotero@10.0.10:chrome/content/zotero/xpcom/server/server_localAPI.js:250",
    "zotero@10.0.10:translators/CSL JSON.js:163",
    "zotero@10.0.10:chrome/content/zotero/xpcom/utilities/utilities_item.js:73",
  ]),
);
