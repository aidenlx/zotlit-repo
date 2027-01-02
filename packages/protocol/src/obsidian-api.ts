import { Schema, SchemaTransformation } from "effect";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiMiddleware,
  HttpApiSecurity,
} from "effect/http-api";

import {
  ClientVersion,
  RequestProblems,
  Unauthorized,
} from "@zotlit/cloud-contract";

export const OBSIDIAN_API_PREFIX = "/zotlit/v1";

const debugDirs = {
  profilePath: Schema.optionalKey(Schema.UndefinedOr(Schema.String)),
  dataPath: Schema.optionalKey(Schema.UndefinedOr(Schema.String)),
};

const dbUpdated = Schema.Struct({
  ...debugDirs,
  event: Schema.Literal("db/updated"),
});

const readerAnnotSelect = Schema.Struct({
  ...debugDirs,
  event: Schema.Literal("reader/annot-select"),
  itemID: Schema.Finite,
  attachmentID: Schema.Finite,
  selected: Schema.Array(Schema.Finite),
});

const readerActive = Schema.Struct({
  ...debugDirs,
  event: Schema.Literal("reader/active"),
  itemID: Schema.Finite,
  attachmentID: Schema.Finite,
  selected: Schema.Array(Schema.Finite),
});

const readerInactive = Schema.Struct({
  ...debugDirs,
  event: Schema.Literal("reader/inactive"),
});

const UNKNOWN_EVENT =
  /^(?!db\/updated$|reader\/annot-select$|reader\/active$|reader\/inactive$)/u;

const unknownEvent = Schema.Struct({
  ...debugDirs,
  event: Schema.String.pipe(
    Schema.check(Schema.isPattern(UNKNOWN_EVENT)),
    Schema.decodeTo(
      Schema.Literal("unknown"),
      SchemaTransformation.transform<"unknown", string>({
        decode: () => "unknown",
        encode: (value) => value,
      }),
    ),
  ),
});

const notifyRequestSchema = Schema.Union([
  dbUpdated,
  readerAnnotSelect,
  readerActive,
  readerInactive,
  unknownEvent,
]);

export type ObsidianNotifyEvent = typeof notifyRequestSchema.Type;

export class ObsidianAuth extends HttpApiMiddleware.Service<ObsidianAuth>()(
  "zotlit/obsidian/ObsidianAuth",
  {
    requiredForClient: true,
    security: { bearer: HttpApiSecurity.bearer },
    error: [Unauthorized],
  },
) {}

const notifyGroup = HttpApiGroup.make("notify")
  .add(
    HttpApiEndpoint.post("send", "/notify", {
      payload: notifyRequestSchema,
    }),
  )
  .middleware(ObsidianAuth);

export const ObsidianApi = HttpApi.make("ZotlitObsidian")
  .add(notifyGroup)
  .prefix(OBSIDIAN_API_PREFIX)
  .middleware(ClientVersion)
  .middleware(RequestProblems);
