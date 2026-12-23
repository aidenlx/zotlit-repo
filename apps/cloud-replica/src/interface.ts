import { Schema } from "effect";

import type { Diagnostic } from "@zotlit/item-query";
import {
  QUERY_ID_FORM,
  QUERY_ID_MAX_LENGTH,
} from "@zotlit/query-views/worker/item-query/contract.ts";

export const QUERY_CAPABILITIES = { wordSearch: "none" } as const;

import { CLI_ARGUMENTS_SHAPE } from "@zotlit/query-views/worker/item-query/render.ts";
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

/** The number of items of the whole copy, notes, attachments and annotations included, as a range. */
export type LibrarySize =
  | "under 1k"
  | "1k to 10k"
  | "10k to 50k"
  | "50k to 100k"
  | "100k or more";

/**
 * What a `query` or `values` read cost. It holds no text of the arguments: each field name is of the field list of ZotLit, or `other`.
 * It holds no time, because the clock of the object does not move while a query runs: the caller measures it.
 */
export interface ReadCost {
  /** The rows that the statements of this read gave to the query code, and the rows that they counted. A statement that filters in SQL reads more. */
  readonly rowsRead: number;
  /** The rows of the storage that this read took, one for each chunk that the cache did not hold. */
  readonly chunksRead: number;
  /** The rows of the answer. Absent when the read ended before it had them. */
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
  /** This read opened the copy, so its time holds the start of the engine. */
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
   * `id` ({@link QueryId}) names the read for `cancel`. An id that another running read holds answers `query-id-in-use`, and an id of another form answers `invalid-argument`.
   */
  query(args: CliArguments, id?: string): Promise<CliAnswer>;
  /** With `cost: true`, the answer comes with its {@link ReadCost}, also when it is a refusal. */
  query(
    args: CliArguments,
    id: string | undefined,
    options: { readonly cost: true },
  ): Promise<CostedAnswer>;
  /** `zotlit:query-values` on the copy. `id` and `options` as in `query`. */
  values(args: CliArguments, id?: string): Promise<CliAnswer>;
  values(
    args: CliArguments,
    id: string | undefined,
    options: { readonly cost: true },
  ): Promise<CostedAnswer>;
  /** `zotlit:query-schema`. `id` as in `query`. */
  schema(args: CliArguments, id?: string): Promise<CliAnswer>;
  /**
   * Stops the read with this id at its next pause, and answers at once: the read answers `query-time-limit`. The clock of the object does not stop a read, because on Cloudflare it moves only by the length of a pause, so the caller calls `cancel` when its own limit for the read is reached (`QUERY_TIME_LIMIT_MS` after its call), and does not wait for the answer of the read.
   */
  cancel(id: string): Promise<CancelAnswer>;
  /** `zotlit:query-guide`. */
  guide(args: CliArguments): Promise<CliAnswer>;
  /** Removes the copy and each row of the object. It stops a sync that runs, and waits for each read that started before it. */
  erase(): Promise<void>;
  source(): Promise<SourceOffer>;
}
