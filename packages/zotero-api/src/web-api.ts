import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";

import {
  Collection,
  Group,
  GroupRoles,
  Item,
  KeyDescription,
  Setting,
  VersionMap,
} from "./object.ts";
import { refusal } from "./refusal.ts";
import { Source } from "./source.ts";

const optional = Schema.optionalKey;

export const library = {
  libraryType: Schema.Literals(["users", "groups"]),
  libraryID: Schema.Int,
};

// The request loop reads both delay headers through decodeRetryResponse.
export const versioned = { "last-modified-version": Schema.Int };
const counted = { ...versioned, "total-results": optional(Schema.Int) };

const fileAddress = Schema.String.pipe(
  HttpApiSchema.asText({ contentType: "application/json" }),
);

export const refusals = [
  refusal("Forbidden", 403),
  refusal("NotFound", 404),
  refusal("RateLimited", 429),
  refusal("Unavailable", 503),
];

const versionList = HttpApiSchema.WithHeaders(
  HttpApiSchema.StreamUint8Array({ contentType: "application/json" }),
  versioned,
);

const versions = {
  format: Schema.Literal("versions"),
  since: Schema.Int,
  includeTrashed: optional(Schema.Literal(1)),
};

export const DeletionList = Schema.StructWithRest(
  Schema.Struct({
    collections: Schema.Array(Schema.String),
    items: Schema.Array(Schema.String),
    settings: optional(Schema.Array(Schema.String)),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);

export const SettingList = Schema.Record(
  Schema.String,
  Schema.StructWithRest(
    Schema.Struct({ value: Schema.Unknown, version: Schema.Int }),
    [Schema.Record(Schema.String, Schema.Unknown)],
  ),
);

export const common = [
  "zotero-dataserver@318c442:controllers/ApiController.php:86",
  "zotero-dataserver@318c442:controllers/ApiController.php:290",
  "zotero-dataserver@318c442:controllers/ApiController.php:757",
  "zotero-dataserver@318c442:controllers/ApiController.php:773",
  "zotero-dataserver@318c442:controllers/ApiController.php:1544",
  "zotero-dataserver@318c442:controllers/ApiController.php:164",
  "zotero-dataserver@318c442:controllers/ItemsController.php:1081",
  "zotero-dataserver@318c442:controllers/ApiController.php:553",
  "zotero-dataserver@318c442:controllers/ApiController.php:556",
  "zotero-dataserver@318c442:controllers/ApiController.php:1410",
];

export const WebApi = HttpApiGroup.make("webApi").add(
  HttpApiEndpoint.get("currentKey", "/keys/current", {
    success: KeyDescription,
    error: refusals,
  }).annotate(Source, [
    ...common,
    "zotero-dataserver@318c442:include/config/routes.inc.php:99",
    "zotero-dataserver@318c442:controllers/KeysController.php:35",
    "zotero-dataserver@318c442:controllers/KeysController.php:51",
    "zotero-dataserver@318c442:controllers/KeysController.php:86",
    "zotero-dataserver@318c442:model/Key.inc.php:527",
    "zotero-dataserver@318c442:model/Key.inc.php:528",
    "zotero-dataserver@318c442:model/Key.inc.php:554",
    "zotero-dataserver@318c442:model/Key.inc.php:559",
    "zotero-dataserver@318c442:model/Key.inc.php:565",
    "zotero-dataserver@318c442:model/Key.inc.php:547",
    "zotero-dataserver@318c442:model/Key.inc.php:571",
  ]),
  HttpApiEndpoint.get("groupVersions", "/users/:userID/groups", {
    params: { userID: Schema.Int },
    query: { format: Schema.Literal("versions") },
    success: HttpApiSchema.WithHeaders(VersionMap, {
      "total-results": Schema.Int,
    }),
    error: refusals,
  }).annotate(Source, [
    ...common,
    "zotero-dataserver@318c442:include/config/routes.inc.php:117",
    "zotero-dataserver@318c442:controllers/GroupsController.php:225",
    "zotero-dataserver@318c442:controllers/GroupsController.php:279",
    "zotero-dataserver@318c442:controllers/GroupsController.php:282",
    "zotero-dataserver@318c442:model/Groups.inc.php:318",
    "zotero-dataserver@318c442:model/API.inc.php:1049",
    "zotero-dataserver@318c442:model/API.inc.php:1105",
  ]),
  HttpApiEndpoint.get("groupRoles", "/users/:userID/groups", {
    params: { userID: Schema.Int },
    query: {
      format: Schema.Literal("json"),
      limit: Schema.Int,
      start: Schema.Int,
    },
    success: HttpApiSchema.WithHeaders(Schema.Array(GroupRoles), {
      "total-results": Schema.Int,
    }),
    error: refusals,
  }).annotate(Source, [
    ...common,
    "zotero-dataserver@318c442:include/config/routes.inc.php:117",
    "zotero-dataserver@318c442:controllers/GroupsController.php:225",
    "zotero-dataserver@318c442:controllers/GroupsController.php:270",
    "zotero-dataserver@318c442:model/Groups.inc.php:106",
    "zotero-dataserver@318c442:model/Group.inc.php:452",
    "zotero-dataserver@318c442:model/Group.inc.php:821",
    "zotero-dataserver@318c442:model/Group.inc.php:836",
    "zotero-dataserver@318c442:model/API.inc.php:1049",
  ]),
  HttpApiEndpoint.get("group", "/groups/:groupID", {
    params: { groupID: Schema.Int },
    success: Group,
    error: refusals,
  }).annotate(Source, [
    ...common,
    "zotero-dataserver@318c442:include/config/routes.inc.php:14",
    "zotero-dataserver@318c442:controllers/GroupsController.php:191",
    "zotero-dataserver@318c442:controllers/GroupsController.php:195",
    "zotero-dataserver@318c442:controllers/GroupsController.php:198",
    "zotero-dataserver@318c442:controllers/GroupsController.php:214",
    "zotero-dataserver@318c442:model/Group.inc.php:776",
    "zotero-dataserver@318c442:model/Group.inc.php:777",
    "zotero-dataserver@318c442:model/Group.inc.php:802",
    "zotero-dataserver@318c442:model/Group.inc.php:821",
  ]),
  HttpApiEndpoint.get(
    "collectionVersions",
    "/:libraryType/:libraryID/collections",
    { params: library, query: versions, success: versionList, error: refusals },
  ).annotate(Source, [
    ...common,
    "zotero-dataserver@318c442:include/config/routes.inc.php:117",
    "zotero-dataserver@318c442:controllers/CollectionsController.php:33",
    "zotero-dataserver@318c442:controllers/CollectionsController.php:109",
    "zotero-dataserver@318c442:controllers/CollectionsController.php:209",
    "zotero-dataserver@318c442:controllers/CollectionsController.php:232",
    "zotero-dataserver@318c442:model/Collections.inc.php:89",
    "zotero-dataserver@318c442:model/Collections.inc.php:145",
    "zotero-dataserver@318c442:controllers/ApiController.php:1553",
  ]),
  HttpApiEndpoint.get("topItemVersions", "/:libraryType/:libraryID/items/top", {
    params: library,
    query: versions,
    success: versionList,
    error: refusals,
  }).annotate(Source, [
    ...common,
    "zotero-dataserver@318c442:include/config/routes.inc.php:19",
    "zotero-dataserver@318c442:controllers/ItemsController.php:399",
    "zotero-dataserver@318c442:controllers/ItemsController.php:404",
    "zotero-dataserver@318c442:controllers/ItemsController.php:284",
    "zotero-dataserver@318c442:model/Items.inc.php:116",
    "zotero-dataserver@318c442:model/Items.inc.php:132",
    "zotero-dataserver@318c442:model/Items.inc.php:412",
    "zotero-dataserver@318c442:model/Items.inc.php:666",
  ]),
  HttpApiEndpoint.get("itemVersions", "/:libraryType/:libraryID/items", {
    params: library,
    query: {
      ...versions,
      itemType: Schema.Literals(["note", "attachment", "annotation"]),
    },
    success: versionList,
    error: refusals,
  }).annotate(Source, [
    ...common,
    "zotero-dataserver@318c442:include/config/routes.inc.php:117",
    "zotero-dataserver@318c442:controllers/ItemsController.php:266",
    "zotero-dataserver@318c442:controllers/ItemsController.php:284",
    "zotero-dataserver@318c442:controllers/ItemsController.php:631",
    "zotero-dataserver@318c442:controllers/ItemsController.php:726",
    "zotero-dataserver@318c442:model/Items.inc.php:330",
    "zotero-dataserver@318c442:model/Items.inc.php:377",
    "zotero-dataserver@318c442:model/Items.inc.php:412",
    "zotero-dataserver@318c442:model/Items.inc.php:666",
  ]),
  HttpApiEndpoint.get("items", "/:libraryType/:libraryID/items", {
    params: library,
    query: {
      itemKey: Schema.String,
      limit: Schema.Int,
      includeTrashed: Schema.Literal(1),
    },
    success: HttpApiSchema.WithHeaders(Schema.Array(Item), counted),
    error: refusals,
  }).annotate(Source, [
    ...common,
    "zotero-dataserver@318c442:include/config/routes.inc.php:117",
    "zotero-dataserver@318c442:model/API.inc.php:500",
    "zotero-dataserver@318c442:controllers/ItemsController.php:284",
    "zotero-dataserver@318c442:controllers/ItemsController.php:736",
    "zotero-dataserver@318c442:model/API.inc.php:1049",
    "zotero-dataserver@318c442:model/API.inc.php:1135",
    "zotero-dataserver@318c442:model/Item.inc.php:4342",
    "zotero-dataserver@318c442:model/Item.inc.php:4682",
    "zotero-dataserver@318c442:model/Item.inc.php:4497",
    "zotero-dataserver@318c442:model/Item.inc.php:4728",
    "zotero-dataserver@318c442:model/Item.inc.php:4391",
    "zotero-dataserver@318c442:model/Item.inc.php:4404",
    "zotero-dataserver@318c442:model/Storage.inc.php:57",
    "zotero-dataserver@318c442:model/Item.inc.php:4855",
    "zotero-dataserver@318c442:model/Item.inc.php:4860",
    "zotero-dataserver@318c442:model/Items.inc.php:1861",
    "zotero-dataserver@318c442:misc/shard.sql:121",
    "zotero-dataserver@318c442:model/Item.inc.php:4458",
  ]),
  HttpApiEndpoint.get("collections", "/:libraryType/:libraryID/collections", {
    params: library,
    query: { collectionKey: Schema.String, limit: Schema.Int },
    success: HttpApiSchema.WithHeaders(Schema.Array(Collection), counted),
    error: refusals,
  }).annotate(Source, [
    ...common,
    "zotero-dataserver@318c442:include/config/routes.inc.php:117",
    "zotero-dataserver@318c442:model/API.inc.php:500",
    "zotero-dataserver@318c442:controllers/CollectionsController.php:109",
    "zotero-dataserver@318c442:controllers/CollectionsController.php:242",
    "zotero-dataserver@318c442:model/API.inc.php:1049",
    "zotero-dataserver@318c442:model/Collection.inc.php:658",
    "zotero-dataserver@318c442:model/Collection.inc.php:699",
    "zotero-dataserver@318c442:model/Collection.inc.php:694",
    "zotero-dataserver@318c442:model/Collection.inc.php:722",
    "zotero-dataserver@318c442:model/Collection.inc.php:725",
  ]),
  HttpApiEndpoint.get("deleted", "/:libraryType/:libraryID/deleted", {
    params: library,
    query: { since: Schema.Int },
    success: HttpApiSchema.WithHeaders(DeletionList, versioned),
    error: [...refusals, refusal("DeleteLogExpired", 409)],
  }).annotate(Source, [
    ...common,
    "zotero-dataserver@318c442:include/config/routes.inc.php:117",
    "zotero-dataserver@318c442:controllers/DeletedController.php:38",
    "zotero-dataserver@318c442:controllers/DeletedController.php:41",
    "zotero-dataserver@318c442:controllers/DeletedController.php:67",
    "zotero-dataserver@318c442:controllers/DeletedController.php:70",
    "zotero-dataserver@318c442:controllers/DeletedController.php:83",
    "zotero-dataserver@318c442:controllers/ApiController.php:1553",
    "zotero@213b0d7d7:chrome/content/zotero/xpcom/sync/syncAPIClient.js:159",
  ]),
  HttpApiEndpoint.get("settings", "/:libraryType/:libraryID/settings", {
    params: library,
    query: { since: optional(Schema.Int) },
    headers: { "if-modified-since-version": optional(Schema.Int) },
    success: [
      HttpApiSchema.WithHeaders(SettingList, versioned),
      HttpApiSchema.Empty(304),
    ],
    error: refusals,
  }).annotate(Source, [
    ...common,
    "zotero-dataserver@318c442:include/config/routes.inc.php:117",
    "zotero-dataserver@318c442:controllers/SettingsController.php:37",
    "zotero-dataserver@318c442:controllers/SettingsController.php:129",
    "zotero-dataserver@318c442:controllers/SettingsController.php:234",
    "zotero-dataserver@318c442:model/Settings.inc.php:70",
    "zotero-dataserver@318c442:controllers/SettingsController.php:238",
    "zotero-dataserver@318c442:model/Setting.inc.php:188",
    "zotero-dataserver@318c442:model/Setting.inc.php:189",
    "zotero-dataserver@318c442:controllers/ApiController.php:1319",
    "zotero-dataserver@318c442:controllers/ApiController.php:1326",
  ]),
  HttpApiEndpoint.get(
    "setting",
    "/:libraryType/:libraryID/settings/:settingKey",
    {
      params: { ...library, settingKey: Schema.NonEmptyString },
      success: HttpApiSchema.WithHeaders(Setting, versioned),
      error: refusals,
    },
  ).annotate(Source, [
    ...common,
    "zotero-dataserver@318c442:include/config/routes.inc.php:103",
    "zotero-dataserver@318c442:controllers/SettingsController.php:37",
    "zotero-dataserver@318c442:controllers/SettingsController.php:66",
    "zotero-dataserver@318c442:controllers/SettingsController.php:120",
    "zotero-dataserver@318c442:controllers/SettingsController.php:121",
    "zotero-dataserver@318c442:model/Setting.inc.php:188",
    "zotero-dataserver@318c442:model/Setting.inc.php:189",
  ]),
  HttpApiEndpoint.get(
    "fileViewUrl",
    "/:libraryType/:libraryID/items/:itemKey/file/view/url",
    {
      params: { ...library, itemKey: Schema.String },
      success: fileAddress,
      error: refusals,
    },
  ).annotate(Source, [
    ...common,
    "zotero-dataserver@318c442:include/config/routes.inc.php:28",
    "zotero-dataserver@318c442:include/config/routes.inc.php:34",
    "zotero-dataserver@318c442:controllers/ApiController.php:487",
    "zotero-dataserver@318c442:controllers/ApiController.php:491",
    "zotero-dataserver@318c442:controllers/ApiController.php:806",
    "zotero-dataserver@318c442:controllers/ApiController.php:857",
    "zotero-dataserver@318c442:controllers/ItemsController.php:163",
    "zotero-dataserver@318c442:controllers/ItemsController.php:758",
    "zotero-dataserver@318c442:controllers/ItemsController.php:761",
    "zotero-dataserver@318c442:controllers/ItemsController.php:797",
    "zotero-dataserver@318c442:controllers/ItemsController.php:799",
    "zotero-dataserver@318c442:controllers/ItemsController.php:815",
    "zotero-dataserver@318c442:controllers/ItemsController.php:824",
    "zotero-dataserver@318c442:model/Attachments.inc.php:56",
    "zotero-dataserver@318c442:model/Attachments.inc.php:94",
  ]),
  HttpApiEndpoint.head("itemTypes", "/itemTypes", {
    success: HttpApiSchema.WithHeaders(HttpApiSchema.Empty(200), {
      "zotero-schema-version": Schema.Int,
    }),
  }).annotate(Source, [
    ...common,
    "zotero-dataserver@318c442:include/config/routes.inc.php:120",
    "zotero-dataserver@318c442:controllers/ApiController.php:121",
    "zotero-dataserver@318c442:controllers/MappingsController.php:86",
    "zotero-dataserver@318c442:controllers/ApiController.php:556",
  ]),
);
