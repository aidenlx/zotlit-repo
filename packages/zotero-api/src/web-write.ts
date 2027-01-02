import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";

import {
  AnnotationDraft,
  ItemChange,
  PaperDraft,
  WriteResult,
} from "./local-write.ts";
import { Setting } from "./object.ts";
import { refusal } from "./refusal.ts";
import { Source } from "./source.ts";
import { common, library, refusals, versioned } from "./web-api.ts";

export const AnnotationCreate = Schema.Struct({
  ...AnnotationDraft.fields,
  version: Schema.Literal(0),
});
export type AnnotationCreate = typeof AnnotationCreate.Type;

const access = [
  "zotero-dataserver@318c442:include/config/routes.inc.php:117",
  "zotero-dataserver@318c442:controllers/ApiController.php:332",
  "zotero-dataserver@318c442:controllers/ItemsController.php:36",
];

export const WebWrite = HttpApiGroup.make("webWrite").add(
  HttpApiEndpoint.post("writeItems", "/:libraryType/:libraryID/items", {
    params: library,
    payload: Schema.Array(
      Schema.Union([AnnotationCreate, PaperDraft, ItemChange]),
    ),
    success: HttpApiSchema.WithHeaders(WriteResult, versioned),
    error: [
      ...refusals,
      refusal("BadRequest", 400),
      refusal("PayloadTooLarge", 413),
    ],
  }).annotate(Source, [
    ...common,
    ...access,
    "zotero-dataserver@318c442:controllers/ItemsController.php:581",
    "zotero-dataserver@318c442:model/API.inc.php:37",
    "zotero-dataserver@318c442:model/API.inc.php:1181",
    "zotero-dataserver@318c442:model/API.inc.php:1271",
    "zotero-dataserver@318c442:model/API.inc.php:1285",
    "zotero-dataserver@318c442:model/API.inc.php:1301",
    "zotero-dataserver@318c442:model/DataObjects.inc.php:353",
    "zotero-dataserver@318c442:model/DataObjects.inc.php:364",
    "zotero-dataserver@318c442:model/DataObjects.inc.php:367",
    "zotero-dataserver@318c442:model/DataObjects.inc.php:441",
    "zotero-dataserver@318c442:model/DataObjects.inc.php:445",
    "zotero-dataserver@318c442:model/Items.inc.php:1907",
    "zotero-dataserver@318c442:model/Items.inc.php:1699",
    "zotero-dataserver@318c442:model/Items.inc.php:1811",
    "zotero-dataserver@318c442:model/Items.inc.php:1864",
    "zotero-dataserver@318c442:model/Items.inc.php:2466",
    "zotero-dataserver@318c442:model/Items.inc.php:2471",
    "zotero-dataserver@318c442:model/Items.inc.php:2478",
    "zotero-dataserver@318c442:model/Results.inc.php:79",
    "zotero-dataserver@318c442:model/Results.inc.php:83",
    "zotero-dataserver@318c442:model/Results.inc.php:86",
    "zotero-dataserver@318c442:model/Results.inc.php:91",
    "zotero-dataserver@318c442:model/Results.inc.php:93",
  ]),
  HttpApiEndpoint.put(
    "writeSetting",
    "/:libraryType/:libraryID/settings/:settingKey",
    {
      params: { ...library, settingKey: Schema.NonEmptyString },
      payload: Setting,
      success: HttpApiSchema.WithHeaders(HttpApiSchema.NoContent, versioned),
      error: [
        ...refusals,
        refusal("BadRequest", 400),
        refusal("PreconditionFailed", 412),
      ],
    },
  ).annotate(Source, [
    ...common,
    "zotero-dataserver@318c442:include/config/routes.inc.php:103",
    "zotero-dataserver@318c442:controllers/SettingsController.php:44",
    "zotero-dataserver@318c442:controllers/SettingsController.php:82",
    "zotero-dataserver@318c442:controllers/SettingsController.php:105",
    "zotero-dataserver@318c442:controllers/SettingsController.php:117",
    "zotero-dataserver@318c442:controllers/ApiController.php:1253",
    "zotero-dataserver@318c442:controllers/ApiController.php:1266",
    "zotero-dataserver@318c442:model/Settings.inc.php:37",
    "zotero-dataserver@318c442:model/Settings.inc.php:245",
    "zotero-dataserver@318c442:model/Setting.inc.php:140",
  ]),
  HttpApiEndpoint.delete(
    "deleteItem",
    "/:libraryType/:libraryID/items/:itemKey",
    {
      params: { ...library, itemKey: Schema.NonEmptyString },
      headers: { "if-unmodified-since-version": Schema.Int },
      success: HttpApiSchema.WithHeaders(HttpApiSchema.NoContent, versioned),
      error: [...refusals, refusal("PreconditionFailed", 412)],
    },
  ).annotate(Source, [
    ...common,
    ...access,
    "zotero-dataserver@318c442:controllers/ApiController.php:1080",
    "zotero-dataserver@318c442:controllers/ApiController.php:1131",
    "zotero-dataserver@318c442:controllers/ApiController.php:1141",
    "zotero-dataserver@318c442:controllers/ApiController.php:1221",
    "zotero-dataserver@318c442:controllers/ApiController.php:1253",
    "zotero-dataserver@318c442:controllers/ApiController.php:1266",
  ]),
);
