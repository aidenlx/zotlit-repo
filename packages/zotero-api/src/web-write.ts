import { Schema, Struct } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";

import { AnnotationDraft, ItemPatch, WriteResult } from "./local-write.ts";
import { refusal } from "./refusal.ts";
import { Source } from "./source.ts";
import { common, library, refusals, versioned } from "./web-api.ts";

export const AnnotationCreate = Schema.Struct({
  ...AnnotationDraft.fields,
  key: Schema.NonEmptyString,
  version: Schema.Literal(0),
});
export type AnnotationCreate = typeof AnnotationCreate.Type;

export const AnnotationChange = Schema.Struct({
  ...Struct.omit(ItemPatch.fields, ["lastRead"]),
  key: Schema.NonEmptyString,
  version: Schema.Int.check(Schema.isGreaterThan(0)),
  deleted: Schema.optionalKey(Schema.Literal(0)),
});
export type AnnotationChange = typeof AnnotationChange.Type;

const WriteReport = Schema.StructWithRest(
  Schema.Struct({
    ...WriteResult.schema.fields,
    unchanged: Schema.Record(Schema.String, Schema.String),
  }),
  WriteResult.records,
);

const access = [
  "zotero-dataserver@318c442:include/config/routes.inc.php:117",
  "zotero-dataserver@318c442:controllers/ApiController.php:332",
  "zotero-dataserver@318c442:controllers/ItemsController.php:36",
];

export const WebWrite = HttpApiGroup.make("webWrite").add(
  HttpApiEndpoint.post("writeItems", "/:libraryType/:libraryID/items", {
    params: library,
    payload: Schema.Array(Schema.Union([AnnotationCreate, AnnotationChange])),
    success: HttpApiSchema.WithHeaders(WriteReport, versioned),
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
    "zotero-dataserver@318c442:model/Results.inc.php:79",
    "zotero-dataserver@318c442:model/Results.inc.php:83",
    "zotero-dataserver@318c442:model/Results.inc.php:86",
    "zotero-dataserver@318c442:model/Results.inc.php:91",
    "zotero-dataserver@318c442:model/Results.inc.php:93",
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
