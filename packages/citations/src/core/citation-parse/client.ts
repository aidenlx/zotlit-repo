import type { CitationGroup } from "#core/pandoc/citations.ts";
import type {
  IndexAnswer,
  IndexRequest,
  RestoredPath,
} from "#worker/citation-index/index-store.ts";
import type {
  ElementCitation,
  ElementInput,
  NoteScanRecord,
} from "#worker/citation-index/scan-note.ts";
import type {
  AnchoredRecord,
  CitationDocumentRecord,
} from "#worker/citation-index/store.ts";
import type { Effect, Stream } from "effect";
import { Schema } from "effect";

export class ParseWorkerDied extends Schema.TaggedError<
  ParseWorkerDied,
  { readonly brand: unique symbol }
>()("ParseWorkerDied", {
  message: Schema.String,
}) {}

export class ParseWorkerUnavailable extends Schema.TaggedError<
  ParseWorkerUnavailable,
  { readonly brand: unique symbol }
>()("ParseWorkerUnavailable", {
  message: Schema.String,
}) {}

export class ParseFailed extends Schema.TaggedError<
  ParseFailed,
  { readonly brand: unique symbol }
>()("ParseFailed", {
  message: Schema.String,
}) {}

export class ParseSuperseded extends Schema.TaggedError<
  ParseSuperseded,
  { readonly brand: unique symbol }
>()("ParseSuperseded", {
  path: Schema.String,
  generation: Schema.Int,
}) {}

export type ParseError =
  | ParseWorkerDied
  | ParseWorkerUnavailable
  | ParseFailed
  | ParseSuperseded;

export interface ParseRequest {
  path: string;
  generation: number;
  text: string;
}

export interface ParseReply {
  path: string;
  generation: number;
  record: NoteScanRecord;
}

export interface ParseClient {
  parse(
    request: ParseRequest,
    isCurrent?: () => boolean,
  ): Effect.Effect<ParseReply, ParseError>;
}

export type ParseWorkerState =
  | { readonly state: "stopped" }
  | { readonly state: "connecting" }
  | { readonly state: "live" }
  | { readonly state: "restarting" }
  | { readonly state: "closed" };

export interface IndexClient {
  readonly states: Stream.Stream<ParseWorkerState>;
  index(
    appId: string,
    request: IndexRequest,
  ): Effect.Effect<IndexAnswer, ParseError>;
  restore(appId: string): Effect.Effect<RestoredPath[], ParseError>;
  records(
    appId: string,
    paths: readonly string[],
  ): Effect.Effect<AnchoredRecord[], ParseError>;
  document(
    appId: string,
    path: string,
  ): Effect.Effect<CitationDocumentRecord | null, ParseError>;
  move(
    appId: string,
    oldPath: string,
    path: string,
  ): Effect.Effect<void, ParseError>;
  drop(appId: string, path: string): Effect.Effect<void, ParseError>;
  clear(appId: string): Effect.Effect<void, ParseError>;
}

export interface CitationParseClient extends ParseClient, IndexClient {
  parseElements(
    texts: readonly ElementInput[],
  ): Effect.Effect<ElementCitation[][], ParseError>;
  parseWritten(
    texts: readonly string[],
  ): Effect.Effect<readonly CitationGroup[], ParseError>;
}
export const decodeElements = (json: string) =>
  JSON.parse(json) as ElementCitation[][];
export const decodeWritten = (json: string) =>
  JSON.parse(json) as readonly CitationGroup[];

export const decodeParseReply = (json: string): ParseReply =>
  JSON.parse(json) as ParseReply;
