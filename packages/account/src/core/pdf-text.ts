import { Effect, Schema } from "effect";

import type {
  ErrorCode,
  PdfText,
  PdfTextCheck,
  PdfTextCheckRequest,
  PdfTextRecord,
  PdfTextSearch,
  PdfTextSearchRequest,
  PdfTextUpload,
} from "@zotlit/cloud-contract";

import type { AccountApiError } from "./api.ts";

const REFUSAL_CODES = [
  "pdf_text_off",
  "pdf_text_version_refused",
  "pdf_text_too_large",
  "library_busy",
  "not_in_library_copy",
  "plan_required",
  "zotero_not_connected",
  "invalid_request",
] as const satisfies readonly ErrorCode[];
const PdfTextRefusalCode = Schema.Literals(REFUSAL_CODES);
const isRefusalCode = Schema.is(PdfTextRefusalCode);

/** A call that waits, such as one of too many uploads, fails with `AccountRefused` and its `retryAt`. */
export class PdfTextRefused extends Schema.TaggedError<
  PdfTextRefused,
  { readonly brand: unique symbol }
>()("PdfTextRefused", {
  code: PdfTextRefusalCode,
  requestId: Schema.optionalKey(Schema.String),
}) {}

export type PdfTextError = PdfTextRefused | AccountApiError;

interface PdfTextCalls<E, R> {
  /** `sync` is null while ZotLit Cloud keeps no text. */
  readonly state: Effect.Effect<PdfText, E, R>;
  readonly start: Effect.Effect<PdfText, E, R>;
  /** Deletes every text and ends the sync. It needs no plan. */
  readonly remove: Effect.Effect<PdfText, E, R>;
  check(request: PdfTextCheckRequest): Effect.Effect<PdfTextCheck, E, R>;
  upload(text: PdfTextUpload): Effect.Effect<PdfTextRecord, E, R>;
  search(request: PdfTextSearchRequest): Effect.Effect<PdfTextSearch, E, R>;
}

export type AccountPdfTexts = PdfTextCalls<PdfTextError, never>;

export type PdfTextRequests<R> = PdfTextCalls<AccountApiError, R>;

const refused = (
  error: AccountApiError,
): Effect.Effect<never, PdfTextError> => {
  if (error._tag !== "AccountApiFailed" || !isRefusalCode(error.code))
    return Effect.fail(error);
  const { code, requestId } = error;
  return Effect.fail(
    PdfTextRefused.make({
      code,
      ...(requestId === undefined ? {} : { requestId }),
    }),
  );
};

export const makePdfTexts = <R>(
  requests: PdfTextRequests<R>,
  inSession: <A>(
    request: Effect.Effect<A, AccountApiError, R>,
  ) => Effect.Effect<A, AccountApiError>,
): AccountPdfTexts => {
  const send = <A>(
    call: string,
    request: Effect.Effect<A, AccountApiError, R>,
  ): Effect.Effect<A, PdfTextError> =>
    inSession(request).pipe(
      Effect.catch((error) => refused(error)),
      Effect.withSpan(`Account.api.pdfText.${call}`),
    );

  // A check names a text that is too large as missing each time, so its md5
  // and record version stay here until the plugin stops.
  const tooLarge = new Set<string>();

  return {
    state: send("state", requests.state),
    start: send("start", requests.start),
    remove: send("remove", requests.remove),
    check: (request) => send("check", requests.check(request)),
    upload: (text) =>
      Effect.suspend(() => {
        const id = `${text.record_version}/${text.md5}`;
        if (tooLarge.has(id))
          return Effect.fail(
            PdfTextRefused.make({ code: "pdf_text_too_large" }),
          );
        return send("upload", requests.upload(text)).pipe(
          Effect.tapError((error) =>
            Effect.sync(() => {
              if (
                error._tag === "PdfTextRefused" &&
                error.code === "pdf_text_too_large"
              )
                tooLarge.add(id);
            }),
          ),
        );
      }),
    search: (request) => send("search", requests.search(request)),
  };
};
