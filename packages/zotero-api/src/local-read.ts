import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";

import { CslItem, Item, Library, Setting } from "./object.ts";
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
  "zotero@05bb142:chrome/content/zotero/xpcom/server/server.js:413",
  "zotero@05bb142:chrome/content/zotero/xpcom/server/server.js:420",
  "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:303",
  "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:279",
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
  "zotero@05bb142:chrome/content/zotero/xpcom/data/dataObject.js:1523",
  "zotero@05bb142:chrome/content/zotero/xpcom/data/dataObject.js:1524",
  "zotero@05bb142:chrome/content/zotero/xpcom/data/item.js:6063",
  "zotero@05bb142:chrome/content/zotero/xpcom/data/item.js:6109",
  "zotero@05bb142:chrome/content/zotero/xpcom/data/item.js:6146",
  "zotero@05bb142:chrome/content/zotero/xpcom/data/item.js:6161",
  "zotero@05bb142:chrome/content/zotero/xpcom/data/item.js:3883",
  "zotero@05bb142:chrome/content/zotero/xpcom/data/item.js:4169",
  "zotero@05bb142:chrome/content/zotero/xpcom/data/item.js:6283",
  "zotero@05bb142:chrome/content/zotero/xpcom/data/item.js:6287",
  "zotero@05bb142:chrome/content/zotero/xpcom/data/item.js:6288",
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
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:836",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:617",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:618",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:619",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:275",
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
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:1467",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:1463",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:315",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:660",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:1950",
    "zotero@05bb142:chrome/content/zotero/xpcom/data/item.js:6226",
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
        "last-modified-version": Schema.Int,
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
    "zotero@9.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:232",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:1443",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:1371",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:370",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:421",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:432",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:455",
  ]),
  HttpApiEndpoint.get("items", "/api/:libraryType/:libraryID/items", {
    params: localLibrary,
    query: { itemKey: Schema.NonEmptyString },
    headers: asking,
    success: HttpApiSchema.WithHeaders(Schema.Array(Item), {
      ...server,
      "last-modified-version": Schema.Int,
    }),
    error: itemRefusals,
  }).annotate(Source, [
    ...gate,
    ...itemJSON,
    "zotero@9.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:134",
    "zotero@9.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:229",
    "zotero@9.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:232",
    "zotero@9.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:637",
    "zotero@9.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:699",
    "zotero@9.0.0:chrome/content/zotero/xpcom/server/server_localAPI.js:709",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:322",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:444",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:455",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:1354",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:1416",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:1426",
  ]),
  HttpApiEndpoint.get(
    "setting",
    "/api/:libraryType/:libraryID/settings/:settingKey",
    {
      params: { ...localLibrary, settingKey: Schema.NonEmptyString },
      headers: asking,
      success: HttpApiSchema.WithHeaders(Setting, server),
      error: itemRefusals,
    },
  ).annotate(Source, [
    ...gate,
    // Zotero 9 and 10 have no such endpoint, and answer as they do to each unknown path.
    "zotero@9.0.0:chrome/content/zotero/xpcom/server/server.js:352",
    "zotero@10.0.0:chrome/content/zotero/xpcom/server/server.js:362",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:1108",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:1161",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:2423",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:2424",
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
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:1426",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:1354",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:1975",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:1983",
    "zotero@05bb142:chrome/content/zotero/xpcom/server/server_localAPI.js:275",
    "zotero@05bb142:translators/CSL JSON.js:163",
    "zotero@05bb142:chrome/content/zotero/xpcom/utilities/utilities_item.js:183",
  ]),
);
