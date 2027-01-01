import type { AccountApiError } from "#core/api.ts";
import type { PdfTextError } from "#core/pdf-text.ts";
import type { AccountState } from "#core/state.ts";
import { Array as Arr, Effect, Layer, Option, Stream } from "effect";

import type { ErrorCode, PdfTextSearch } from "@zotlit/cloud-contract";
import { AttachmentKey, MAX_PDF_TEXT_HOLDERS } from "@zotlit/cloud-contract";
import { CLOUD_PAGES_OF_SEARCH } from "@zotlit/item-query/cloud-pages";
import type { CloudPages } from "@zotlit/item-query/cloud-pages";
import type {
  CloudPdfTextCalls,
  CloudTextProblem,
  PdfInCloud,
  PdfTextCall,
} from "@zotlit/obsidian-kit/cloud-pdf-texts.ts";
import {
  CloudPdfTexts,
  CloudTextRefused,
} from "@zotlit/obsidian-kit/cloud-pdf-texts.ts";
import { wholePage } from "@zotlit/shared/anchor";
import { parseAnchorSubpath } from "@zotlit/shared/anchor-link";

import { zoteroStateOf } from "./zotero-connection.ts";

import { Account } from "#core/account.ts";
import { failedRead } from "#core/read-failure.ts";

const PROBLEMS: Partial<Record<string, CloudTextProblem>> = {
  pdf_text_off: "sync-ended",
  library_busy: "busy",
  not_in_library_copy: "not-in-copy",
  pdf_text_too_large: "not-kept",
  invalid_request: "not-kept",
  pdf_text_version_refused: "version",
  client_update_required: "version",
  plan_required: "no-plan",
  zotero_not_connected: "no-zotero",
  library_too_large: "library-too-large",
} satisfies Partial<Record<ErrorCode, CloudTextProblem>>;

const problemOf = (code: string | undefined): CloudTextProblem =>
  (code === undefined ? undefined : PROBLEMS[code]) ?? "failed";

function refusalOf(error: PdfTextError): CloudTextRefused {
  const refused = (problem: CloudTextProblem) =>
    CloudTextRefused.make({ problem });
  switch (error._tag) {
    case "PdfTextRefused":
      return refused(problemOf(error.code));
    case "AccountRefused": {
      const { kind, retryAt } = error.refusal;
      return CloudTextRefused.make({
        problem: kind === "limit" ? "too-many" : "unavailable",
        retryAt,
      });
    }
    case "AccountApiFailed":
      return refused(
        error.category === "transport" ? "offline" : problemOf(error.code),
      );
    case "AccountRefreshUnsettled":
      return refused(error.reason === "transport" ? "offline" : "failed");
    case "AccountSignedOut":
      return refused("signed-out");
    case "Unauthorized":
      return refused("failed");
  }
}

const factsOf = (error: PdfTextError) => {
  if (error._tag !== "PdfTextRefused") {
    const { warning: _warning, ...facts } = failedRead(error);
    return facts;
  }
  const { code, requestId } = error;
  return { code, ...(requestId === undefined ? {} : { requestId }) };
};

const refusing = <A>(
  operation: string,
  call: Effect.Effect<A, PdfTextError | AccountApiError>,
): Effect.Effect<A, CloudTextRefused> =>
  call.pipe(
    Effect.tapError((error) =>
      Effect.logInfo("ZotLit Cloud did not take a call for PDF text").pipe(
        Effect.annotateLogs({ operation, ...factsOf(error) }),
      ),
    ),
    Effect.mapError((error) => refusalOf(error)),
  );

const isWithoutZotero = (error: AccountApiError) => {
  const { kind } = zoteroStateOf(error);
  return kind === "not-connected" || kind === "refused";
};

const isSignedIn = (state: AccountState) => state._tag === "SignedIn";

const wireCall = ({ syncId, recordVersion }: PdfTextCall) => ({
  sync_id: syncId,
  record_version: recordVersion,
});

const wirePdf = ({ library: { type, id }, key }: PdfInCloud) => ({
  library: { type, id },
  key: AttachmentKey.make(key),
});

const nameOf = ({
  library: { type, id },
  key,
}: {
  readonly library: { readonly type: string; readonly id: number };
  readonly key: string;
}) => `${type} ${id} ${key}`;

function pagesOf({ status, progress, hits, cut }: PdfTextSearch): CloudPages {
  const pages = hits.flatMap(
    ({
      library,
      key,
      page_label,
      pdf_page,
      link,
      quality,
      snippet,
      ranges,
      unlisted,
    }) => {
      const { type, id } = library;
      if (pdf_page === null || (type !== "user" && type !== "group")) return [];
      const pageIndex = pdf_page - 1;
      return [
        {
          library: { type, id },
          key,
          pageIndex,
          pageLabel: page_label,
          snippet,
          ranges,
          unlisted,
          anchor:
            (link === null ? null : parseAnchorSubpath(link)) ??
            wholePage(pageIndex),
          ...(quality === "broken-cmap" && { quality }),
        },
      ];
    },
  );
  return {
    pages,
    state:
      status === "ready" || progress === null
        ? { _tag: "Ready", updating: false }
        : { _tag: "Building", ...progress },
    cut,
  };
}

export const cloudPdfTextCalls = ({
  state,
  changes,
  api: { me, pdfText, library, zotero },
}: Account["Service"]): CloudPdfTextCalls => ({
  signedIn: Effect.map(state, (now) => isSignedIn(now)),
  signedInChanges: Stream.unwrap(
    Effect.map(state, (now) => Stream.concat(Stream.make(now), changes)),
  ).pipe(
    Stream.map((now) => isSignedIn(now)),
    Stream.changes,
  ),
  accountId: refusing(
    "account",
    Effect.map(me, ({ id }) => id),
  ),
  runningSyncId: refusing(
    "state",
    Effect.map(pdfText.state, ({ sync }) => sync?.id ?? null),
  ),
  startOrJoin: refusing("start", pdfText.start).pipe(
    Effect.flatMap(({ sync }) =>
      sync === null
        ? Effect.fail(CloudTextRefused.make({ problem: "failed" }))
        : Effect.succeed(sync.id),
    ),
  ),
  removeTexts: refusing("remove", Effect.asVoid(pdfText.remove)),
  check: Effect.fnUntraced(function* <
    Pdf extends PdfInCloud & { readonly md5: string },
  >(call: PdfTextCall, pdfs: readonly Pdf[]) {
    const answers = yield* Effect.forEach(
      Arr.chunksOf(pdfs, MAX_PDF_TEXT_HOLDERS),
      (some) =>
        refusing(
          "check",
          pdfText.check({
            ...wireCall(call),
            holders: some.map((pdf) => ({ ...wirePdf(pdf), md5: pdf.md5 })),
          }),
        ),
      { concurrency: 1 },
    );
    const namedIn = (names: ReadonlySet<string>) =>
      pdfs.filter((pdf) => names.has(nameOf(pdf)));
    return {
      missing: namedIn(
        new Set(answers.flatMap(({ missing }) => missing.map(nameOf))),
      ),
      notInCopy: namedIn(
        new Set(answers.flatMap(({ not_in_copy }) => not_in_copy.map(nameOf))),
      ),
    };
  }),
  upload: (call, { md5, pageCount, textPages, pdfs, parts }) =>
    refusing(
      "upload",
      Effect.asVoid(
        pdfText.upload({
          ...wireCall(call),
          md5,
          page_count: pageCount,
          text_pages: textPages,
          attachments: Arr.map(pdfs, (pdf) => wirePdf(pdf)),
          parts,
        }),
      ),
    ),
  zoteroConnected: refusing(
    "zotero-connection",
    zotero.connection.pipe(
      Effect.as(true),
      Effect.catchIf(isWithoutZotero, () => Effect.succeed(false)),
    ),
  ),
  searchPages: (words) =>
    refusing(
      "search",
      Effect.map(
        pdfText.search({ search: words, limit: CLOUD_PAGES_OF_SEARCH }),
        (answer) => pagesOf(answer),
      ),
    ),
  libraryCopy: refusing(
    "library-copy",
    Effect.map(library.state, ({ status }) => status),
  ),
  copyLibrary: refusing(
    "copy-library",
    Effect.map(library.sync, ({ status }) => status),
  ),
});

export const layerCloudPdfTexts: Layer.Layer<CloudPdfTexts, never, Account> =
  Layer.effect(
    CloudPdfTexts,
    Effect.map(Account, (account) =>
      CloudPdfTexts.of(Option.some(cloudPdfTextCalls(account))),
    ),
  );

export const layerNoCloudPdfTexts: Layer.Layer<CloudPdfTexts> = Layer.succeed(
  CloudPdfTexts,
  CloudPdfTexts.of(Option.none()),
);
