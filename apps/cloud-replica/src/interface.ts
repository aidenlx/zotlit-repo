import { Schema } from "effect";

import type {
  Diagnostic,
  MatchRange,
  SearchIndexCoverage,
} from "@zotlit/item-query";
import {
  QUERY_ID_FORM,
  QUERY_ID_MAX_LENGTH,
} from "@zotlit/query-views/worker/item-query/contract.ts";
import { CLI_ARGUMENTS_SHAPE } from "@zotlit/query-views/worker/item-query/render.ts";
import type { PageQualityStatus } from "@zotlit/shared/anchor";
export { CLI_ARGUMENTS_SHAPE } from "@zotlit/query-views/worker/item-query/render.ts";

/**
 * The arguments of a ZotLit Query CLI command, flag name to value, as `obsidian zotlit:query` takes them.
 * `query`, `values`, `schema` and `guide` decode their argument with this schema and answer `invalid-argument` for another shape. The message holds no value of the arguments.
 */
export const CliArguments = Schema.Record(
  Schema.String,
  Schema.String.annotate({ message: CLI_ARGUMENTS_SHAPE }),
).annotate({ message: CLI_ARGUMENTS_SHAPE });
export type CliArguments = typeof CliArguments.Type;

/**
 * One ZotLit Query CLI answer: the JSON envelope text, byte-equal to the text that the CLI prints.
 * On an object with no copy, `query`, `values` and `schema` answer `ok: false` with a {@link NoCopyDiagnostic} at once.
 * A defect of the query code answers `ok: false` with an {@link InternalErrorDiagnostic}: no read rejects.
 */
export type CliAnswer = string;

/** The items of the whole copy, with notes, attachments and annotations. */
export type LibrarySize =
  | "under 1k"
  | "1k to 10k"
  | "10k to 50k"
  | "50k to 100k"
  | "100k or more";

/**
 * What a `query` or `values` read cost. It holds no text of the arguments: each field name is of the field list of ZotLit, or `other`.
 * It holds no time, because the clock of the object moves only by the length of a pause: the caller measures it.
 */
export interface ReadCost {
  /** The rows that the statements of this read gave to the query code, and the rows that they counted. A statement that filters in SQL reads more. */
  readonly rowsRead: number;
  /** The rows of the storage that the statements of this read took, one for each chunk that the cache did not hold. */
  readonly chunksRead: number;
  /** Absent when the read ended before it had the rows of the answer. */
  readonly rowsReturned?: number;
  readonly librarySize?: LibrarySize;
  /** The dataset of a query, or the kind of a values read. Absent when the arguments do not decode. */
  readonly from?:
    | "items"
    | "attachments"
    | "annotations"
    | "collections"
    | "tags";
  /** `filter` and `sort` are absent when the query does not plan. The sort is the default sort when the query names none. */
  readonly filter?: readonly string[];
  readonly sort?: readonly string[];
  /** The copy opened during this read, so its time holds the start of the engine. */
  readonly opened?: boolean;
  /** A sync or another read ran in the object during this read, so its time holds their work. */
  readonly beside?: "sync" | "read";
}

export interface CostedAnswer {
  readonly answer: CliAnswer;
  readonly cost: ReadCost;
}

export const QUERY_ID_RULE = `The id of a read must be ${QUERY_ID_FORM}.`;

/**
 * The id that the caller gives to a read (`query`, `values`, `schema`), so that `cancel` names that read. One read at a time holds an id.
 */
export const QueryId = Schema.String.annotate({ message: QUERY_ID_RULE }).check(
  Schema.isPattern(/^[\w.-]+$/, { message: QUERY_ID_RULE }),
  Schema.isMaxLength(QUERY_ID_MAX_LENGTH, { message: QUERY_ID_RULE }),
);

/**
 * The answer of `cancel`. `stopping`: a read with this id runs; it stops at its next pause and answers `query-time-limit`. `not-running`: no read with this id runs, and nothing changes. `invalid-request`: the id does not have the form of {@link QueryId}.
 */
export type CancelAnswer =
  | { readonly state: "stopping" | "not-running" }
  | { readonly state: "invalid-request"; readonly reason: string };

export const SYNC_REQUEST_RULES = {
  userID:
    "userID must be a positive integer: the Zotero user ID that the key belongs to.",
  apiKey: "apiKey must be a string that is not empty: the Zotero API key.",
} as const;

export const SYNC_REQUEST_SHAPE =
  "The sync request must be an object with the fields userID and apiKey.";

/**
 * The request of `sync`. `userID` is the Zotero user ID that the key belongs to: a key of another user ends the sync as refused.
 * `apiKey` is the Zotero API key: the object keeps it in memory for one sync and never stores it.
 * Effect Schema puts the input value in its default issue messages ("Expected <type>, got <input>"). Thus each check gives its rule as its message, and no message holds a value of the request.
 */
export const SyncRequest = Schema.Struct({
  userID: Schema.Number.annotate({ message: SYNC_REQUEST_RULES.userID })
    .check(
      Schema.isInt({ message: SYNC_REQUEST_RULES.userID }),
      Schema.isGreaterThan(0, { message: SYNC_REQUEST_RULES.userID }),
    )
    .annotateKey({ messageMissingKey: SYNC_REQUEST_RULES.userID }),
  apiKey: Schema.RedactedFromValue(
    Schema.String.annotate({ message: SYNC_REQUEST_RULES.apiKey }).check(
      Schema.isNonEmpty({ message: SYNC_REQUEST_RULES.apiKey }),
    ),
  ).annotateKey({ messageMissingKey: SYNC_REQUEST_RULES.apiKey }),
}).annotate({ message: SYNC_REQUEST_SHAPE });
export type SyncRequest = typeof SyncRequest.Encoded;
export type SyncCommand = typeof SyncRequest.Type;

/**
 * The answer of `sync` to a request that does not have the shape of {@link SyncRequest}. The object does not change.
 * `reason` names the first wrong field and its rule, and holds no value of the request.
 */
export interface InvalidSyncRequest {
  readonly state: "invalid-request";
  readonly reason: string;
}

export type SyncProgress =
  | {
      readonly phase: "download";
      readonly done: number;
      readonly total: number | null;
    }
  | { readonly phase: "apply"; readonly done: number; readonly total: number }
  | { readonly phase: "waiting" };

export interface LibraryCopy {
  readonly library: { readonly type: "user" | "group"; readonly id: number };
  readonly version: number;
}

/**
 * The copy that queries read: the library versions of the last sync that committed, and its end time (ISO 8601).
 * `stamp` names the format of the store that holds the copy.
 */
export interface Copy {
  readonly libraries: readonly LibraryCopy[];
  readonly syncedAt: string;
  readonly stamp: number;
}

export type ReplicaStatus =
  | { readonly state: "never-synced" }
  | {
      readonly state: "syncing";
      readonly progress: SyncProgress | null;
      readonly copy: Copy | null;
    }
  | { readonly state: "ready"; readonly copy: Copy }
  /** The key does not work for this account: Zotero refused it, it can read no library, or it belongs to another Zotero user. */
  | {
      readonly state: "refused";
      readonly reason: string;
      readonly copy: Copy | null;
    }
  | {
      readonly state: "failed";
      readonly reason: string;
      readonly copy: Copy | null;
    }
  /** An update of ZotLit changed the format of the copy: the object holds no copy until a sync makes it again, from the first request of a sync. */
  | {
      readonly state: "outdated";
      readonly reason: string;
      readonly copy: null;
    };

type WithoutCopy<S> = S extends { readonly copy: Copy }
  ? never
  : S extends { readonly copy: Copy | null }
    ? S & { readonly copy: null }
    : S;

/** The status of an object that holds no copy: no sync ran, the first sync runs, the last sync was refused or failed and left no copy that a reader can open, the store lost the copy, an update of ZotLit changed the format of the copy, or an erase runs. */
export type NoCopyStatus = WithoutCopy<ReplicaStatus>;

export interface NoCopyDiagnostic extends Diagnostic {
  readonly code: "source-unavailable";
  readonly replica: NoCopyStatus;
}

/** The diagnostic of a read that a defect of the replica ended. The message holds no part of the arguments; the log of the object holds the detail. */
export interface InternalErrorDiagnostic extends Omit<Diagnostic, "code"> {
  readonly code: "internal-error";
}

export const PDF_TEXT_RULES = {
  syncId: "syncId must be a string: the answer of startPdfTexts.",
  recordVersion:
    "recordVersion must be an integer: the RECORD_VERSION of the caller.",
  md5: "md5 must be the MD5 hash of the PDF file, 32 characters of 0-9 and a-f.",
  count: "pageCount and textPages must be integers of 0 or more.",
  library:
    'library must have the type "user" or "group" and the ID of the user or the group at zotero.org.',
  key: "key must be the Zotero key of the attachment.",
  parts:
    "parts must be the Uint8Array parts of encodeRecord, each in raw deflate.",
  search:
    "The search must have a word to find on a page, and no condition like author: or year:.",
  limit: "limit must be an integer from 1 to 50.",
  shape: "The argument must have the fields of its type.",
} as const;

const ruled = <S extends Schema.Top>(
  schema: S,
  rule: keyof typeof PDF_TEXT_RULES,
) =>
  schema
    .annotate({ message: PDF_TEXT_RULES[rule] })
    .annotateKey({ messageMissingKey: PDF_TEXT_RULES[rule] });

const count = Schema.Number.check(
  Schema.isInt({ message: PDF_TEXT_RULES.count }),
  Schema.isGreaterThanOrEqualTo(0, { message: PDF_TEXT_RULES.count }),
);

const md5 = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{32}$/, { message: PDF_TEXT_RULES.md5 }),
);

const pdfAttachment = {
  library: ruled(
    Schema.Struct({
      type: ruled(Schema.Literals(["user", "group"]), "library"),
      id: ruled(
        Schema.Number.check(Schema.isInt({ message: PDF_TEXT_RULES.library })),
        "library",
      ),
    }),
    "library",
  ),
  key: ruled(
    Schema.String.check(
      Schema.isPattern(/^[23456789A-NP-Z]{8}$/, {
        message: PDF_TEXT_RULES.key,
      }),
    ),
    "key",
  ),
};

const pdfTextCall = {
  syncId: ruled(Schema.String, "syncId"),
  recordVersion: ruled(Schema.Int, "recordVersion"),
};

export const PdfTextUpload = Schema.Struct({
  ...pdfTextCall,
  md5: ruled(md5, "md5"),
  pageCount: ruled(count, "count"),
  textPages: ruled(count, "count"),
  attachments: ruled(Schema.Array(Schema.Struct(pdfAttachment)), "shape"),
  /** The parts of `encodeRecord`, each in raw deflate, as the plugin stores them. */
  parts: ruled(Schema.Array(ruled(Schema.Uint8Array, "parts")), "parts"),
}).annotate({ message: PDF_TEXT_RULES.shape });
export type PdfTextUpload = typeof PdfTextUpload.Type;

/** The attachment has the file with this hash. */
const PdfHolder = Schema.Struct({ ...pdfAttachment, md5: ruled(md5, "md5") });
export type PdfHolder = typeof PdfHolder.Type;

export const PdfTextCheck = Schema.Struct({
  ...pdfTextCall,
  holders: ruled(Schema.Array(PdfHolder), "shape"),
}).annotate({ message: PDF_TEXT_RULES.shape });
export type PdfTextCheck = typeof PdfTextCheck.Type;

export const PdfPageSearch = Schema.Struct({
  /** Words, "phrases", -excluded words and OR, as in the search box of ZotLit. */
  search: ruled(Schema.String, "search"),
  /** The most hits of the answer: 20 when absent. */
  limit: Schema.optionalKey(
    ruled(
      Schema.Int.check(
        Schema.isBetween(
          { minimum: 1, maximum: 50 },
          { message: PDF_TEXT_RULES.limit },
        ),
      ),
      "limit",
    ),
  ),
}).annotate({ message: PDF_TEXT_RULES.shape });
export type PdfPageSearch = typeof PdfPageSearch.Type;

export interface PdfPageHit {
  readonly library: { readonly type: "user" | "group"; readonly id: number };
  /** The Zotero key of the attachment. */
  readonly key: string;
  /** The label that the PDF or Zotero gives the page. Absent when it has none. */
  readonly pageLabel?: string;
  /** From 1. */
  readonly pdfPage?: number;
  /** The place of the marked sentences in the PDF, as the subpath of a ZotLit link. */
  readonly link?: string;
  /** Why the text of the page is not what the page prints. Absent when it is. */
  readonly quality?: Exclude<PageQualityStatus, "read">;
  readonly snippet: string;
  /** UTF-16 offsets of the found words in the snippet. */
  readonly ranges: readonly MatchRange[];
  /** The number of matching pages of this PDF that `hits` leaves out because of its limit for each PDF. Each page counts on one hit only, so add the numbers of the hits of the PDF. Absent: 0. */
  readonly unlisted?: number;
}

export type PdfPageAnswer =
  | {
      readonly state: "searched";
      /** Best first. One PDF gives at most 3 pages with the whole words and 3 with their letters inside longer words. */
      readonly hits: readonly PdfPageHit[];
      /** `Building`: the search finds the pages of `done` of the `total` stored PDFs. `cut`: a match can be missing from `hits` and from `unlisted`, because of the index or the limit. */
      readonly index: Omit<SearchIndexCoverage, "index">;
    }
  /**
   * `off`: the sync of PDF texts is off. `not-in-copy`: the object holds no copy.
   * `busy`: a running sync downloaded the library again, and the texts do not have its new item IDs yet. Try again after it.
   */
  | { readonly state: "off" | "not-in-copy" | "busy" }
  | InvalidPdfTextRequest;

export interface InvalidPdfTextRequest {
  readonly state: "invalid-request";
  readonly reason: string;
}

/**
 * Why `missingPdfTexts` or `keepPdfText` refuses a call.
 * `off`: the sync of this `syncId` ended, so the caller turns its switch off.
 * `version`: the engine and the caller have another `RECORD_VERSION`.
 * `busy`: a sync of the library runs. Try again after it.
 * `not-in-copy`: the object holds no copy. For `keepPdfText` also: the copy has none of the named attachments as a PDF with a paper, outside the trash, with this `md5` or none.
 */
export interface PdfTextRefusal {
  readonly state: "off" | "version" | "busy" | "not-in-copy";
}

export type PdfTextState =
  | { readonly state: "off" }
  | {
      readonly state: "on";
      readonly syncId: string;
      readonly recordVersion: number;
      /** The stored records, one for each `md5`. A PDF with no text, such as a scan, counts too. */
      readonly texts: number;
      /** Those of them whose pages a search does not find yet. */
      readonly unindexed: number;
      /** The size of the tables of the texts and their index, before the compression of the storage. */
      readonly bytes: number;
    };

/** `too-large`: a part passes `PDF_PART_BYTES` after its inflate, the parts pass `PDF_TEXT_BYTES`, or the record has more than `MAX_INDEXED_PAGES` pages. */
export type PdfTextKeepAnswer =
  | { readonly state: "kept" | "too-large" }
  | PdfTextRefusal
  | InvalidPdfTextRequest;

export type PdfTextCheckAnswer =
  | {
      readonly state: "checked";
      /** The object has no text of these bytes for these attachments: upload them. */
      readonly missing: readonly PdfHolder[];
      /** The copy has no such PDF, or has another `md5` of it, so an upload of them is refused. */
      readonly notInCopy: readonly PdfHolder[];
    }
  | PdfTextRefusal
  | InvalidPdfTextRequest;

export interface SourceOffer {
  /** The address of the source repository of this Worker script (AGPL-3.0). */
  readonly repository: string;
  /** The commit that this build was made from. */
  readonly commit: string;
}

export interface ReplicaMethods {
  /** Starts a sync in the alarm of the object, or joins the sync that runs, and answers the state. A new sync answers after its alarm is set. During an erase, `sync` answers after the erase, and the sync starts then. */
  sync(request: SyncRequest): Promise<ReplicaStatus | InvalidSyncRequest>;
  status(): Promise<ReplicaStatus>;
  /**
   * `zotlit:query` on the copy. A query starts no sync and does not wait for the end of a sync. When the object holds a copy, the query waits until the steps of the lifecycle that came before it have run.
   * The answer comes with its {@link ReadCost}, also when it is a refusal. `id` ({@link QueryId}) names the read for `cancel`. An id that another running read holds answers `query-id-in-use`, and an id of another form answers `invalid-argument`.
   */
  query(args: CliArguments, id?: string): Promise<CostedAnswer>;
  /** `zotlit:query-values` on the copy. `id` as in `query`. */
  values(args: CliArguments, id?: string): Promise<CostedAnswer>;
  /** `zotlit:query-schema`. `id` as in `query`. */
  schema(args: CliArguments, id?: string): Promise<CliAnswer>;
  /** `zotlit:read`: pages of the text of one PDF, or its bookmarks. The object makes no outline. It takes no `id`, so `cancel` cannot stop it, and it counts no {@link ReadCost}. */
  read(args: CliArguments): Promise<CliAnswer>;
  /**
   * Stops the read with this id at its next pause, and answers at once: the read answers `query-time-limit`. The clock of the object does not stop a read, because on Cloudflare it moves only by the length of a pause, so the caller calls `cancel` when its own limit for the read is reached (`QUERY_TIME_LIMIT_MS` after its call), and does not wait for the answer of the read.
   */
  cancel(id: string): Promise<CancelAnswer>;
  /** `zotlit:query-guide`. */
  guide(args: CliArguments): Promise<CliAnswer>;
  /** Turns on the sync of PDF texts, and answers its `syncId`. When it is on, answers the `syncId` that it has. */
  startPdfTexts(): Promise<string>;
  pdfTexts(): Promise<PdfTextState>;
  missingPdfTexts(
    syncId: string,
    recordVersion: number,
    holders: readonly PdfHolder[],
  ): Promise<PdfTextCheckAnswer>;
  /** Keeps the text of one PDF for each of its attachments that the copy has. A text goes after a sync when the copy has none of its attachments, or has another `md5` of them. An upload also replaces the text of an attachment that has no `md5` in Zotero. */
  keepPdfText(upload: PdfTextUpload): Promise<PdfTextKeepAnswer>;
  /** Finds the pages of the PDF texts that have the words, in every library of the copy. It also answers while the index is not complete, and during a sync. */
  searchPdfPages(request: PdfPageSearch): Promise<PdfPageAnswer>;
  /** Turns off the sync of PDF texts and removes every PDF text and its index. A call with the earlier `syncId` then answers `off`. */
  endPdfTexts(): Promise<void>;
  /** Removes the copy, the PDF texts and each other row of the object. It stops a sync that runs, and waits for each read that started before it. */
  erase(): Promise<void>;
  source(): Promise<SourceOffer>;
}
