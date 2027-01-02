import { Result, Schema, SemVer } from "effect";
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
  openEnum,
} from "@zotlit/cloud-contract";
import { INDEXED_KEY_RE } from "@zotlit/zotero-types/keys";

export const COMPANION_API_PREFIX = "/zotlit/v1";

/** The oldest Obsidian plugin that can use this Companion API. Raise it only when an older client cannot work. */
export const COMPANION_MINIMUM_CLIENT_VERSION = "2.3.0-beta.0";

/** The pref name below `extensions.zotero.` of the token that the Companion creates. */
export const COMPANION_TOKEN_PREF = "zotlit.localToken";

const indexedKey = Schema.String.check(Schema.isPattern(INDEXED_KEY_RE));

export const completePaperDetailsRequestSchema = Schema.Struct({
  attachmentKey: indexedKey,
  from: Schema.Union([
    /** Zotero finds the paper from the text of the file. */
    Schema.Struct({ source: Schema.Literal("file") }),
    /** A DOI, an ISBN, or another identifier that Zotero reads in the text. */
    Schema.Struct({
      source: Schema.Literal("identifier"),
      text: Schema.NonEmptyString,
    }),
  ]),
});

const failedReason = openEnum(
  "no-match",
  "no-identifier",
  "no-text",
  "unreadable",
  "file-missing",
  "offline",
  "read-only",
  "not-in-library",
  "has-parent",
  "not-pdf-or-epub",
  "error",
).pipe(
  Schema.annotate({
    description:
      "`no-match` for an identifier can also mean that its service, such as doi.org, did not answer: Zotero gives one error for both.",
  }),
);

export const completePaperDetailsResponseSchema = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("done"),
    attachmentKey: indexedKey,
    filename: Schema.String,
    renamed: Schema.Boolean.pipe(
      Schema.annotate({
        description:
          "Zotero renames the file after the paper when its settings say so.",
      }),
    ),
    canUndo: Schema.Boolean,
    parent: Schema.Struct({
      key: indexedKey,
      itemType: Schema.String,
      title: Schema.String,
      creators: Schema.Array(
        Schema.Struct({
          firstName: Schema.String,
          lastName: Schema.String,
          creatorType: Schema.String,
        }),
      ).pipe(
        Schema.annotate({
          description:
            "A name of one part is a `lastName` with an empty `firstName`.",
        }),
      ),
      date: Schema.String,
      publicationTitle: Schema.String.pipe(
        Schema.annotate({
          description: "The journal, the book or the proceedings.",
        }),
      ),
    }),
  }),
  Schema.Struct({
    status: Schema.Literal("failed"),
    reason: failedReason,
  }),
]);

export const undoPaperDetailsRequestSchema = Schema.Struct({
  attachmentKey: indexedKey,
});

const refusedReason = openEnum("changed-or-expired", "error").pipe(
  Schema.annotate({
    description:
      "The paper changed since, Zotero started again, or a day passed.",
  }),
);

export const undoPaperDetailsResponseSchema = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("undone"),
    attachmentKey: indexedKey,
    filename: Schema.String,
  }),
  Schema.Struct({
    status: Schema.Literal("refused"),
    reason: refusedReason,
  }),
]);

export const fileDownloadRequestSchema = Schema.Struct({
  files: Schema.Array(indexedKey),
  /** `false` starts no download, and asks about those that come now. */
  start: Schema.Boolean,
});

/** The files that come now. Zotero is done with each other file of the request. */
export const fileDownloadResponseSchema = Schema.Struct({
  downloading: Schema.Array(
    Schema.Struct({ key: indexedKey, percent: Schema.Finite }),
  ),
});

export type CompletePaperDetailsRequest =
  typeof completePaperDetailsRequestSchema.Type;
export type CompletePaperDetailsResponse =
  typeof completePaperDetailsResponseSchema.Type;
export type PaperDetailsSource = CompletePaperDetailsRequest["from"];
export type UndoPaperDetailsRequest = typeof undoPaperDetailsRequestSchema.Type;
export type UndoPaperDetailsResponse =
  typeof undoPaperDetailsResponseSchema.Type;
export type FileDownloadRequest = typeof fileDownloadRequestSchema.Type;
export type FileDownloadResponse = typeof fileDownloadResponseSchema.Type;

export class CompanionAuth extends HttpApiMiddleware.Service<CompanionAuth>()(
  "zotlit/companion/CompanionAuth",
  {
    requiredForClient: true,
    security: { bearer: HttpApiSecurity.bearer },
    error: [Unauthorized],
  },
) {}

const paperDetailsGroup = HttpApiGroup.make("paperDetails")
  .add(
    HttpApiEndpoint.post("complete", "/paper-details/complete", {
      payload: completePaperDetailsRequestSchema,
      success: completePaperDetailsResponseSchema,
    }),
    HttpApiEndpoint.post("undo", "/paper-details/undo", {
      payload: undoPaperDetailsRequestSchema,
      success: undoPaperDetailsResponseSchema,
    }),
  )
  .middleware(CompanionAuth);

const filesDownloadGroup = HttpApiGroup.make("filesDownload")
  .add(
    HttpApiEndpoint.post("download", "/files/download", {
      payload: fileDownloadRequestSchema,
      success: fileDownloadResponseSchema,
    }),
  )
  .middleware(CompanionAuth);

export const CompanionApi = HttpApi.make("ZotlitCompanion")
  .add(paperDetailsGroup)
  .add(filesDownloadGroup)
  .prefix(COMPANION_API_PREFIX)
  .middleware(ClientVersion)
  .middleware(RequestProblems);

export function meetsMinimumVersion(
  version: string | undefined,
  minimum: string | SemVer.SemVer,
): boolean {
  const parsed = SemVer.parse(version ?? "");
  const floor =
    typeof minimum === "string" ? SemVer.parseUnsafe(minimum) : minimum;
  return (
    Result.isSuccess(parsed) &&
    SemVer.isGreaterThanOrEqualTo(parsed.success, floor)
  );
}
