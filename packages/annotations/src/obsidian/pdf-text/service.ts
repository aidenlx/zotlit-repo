import type { Effect, Stream } from "effect";
import { Context } from "effect";
import type { RpcClientError } from "effect/rpc";

import type { SettingsMutationError } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import type { DbUnavailable } from "@zotlit/zotero-reads/contract/rpc.ts";

export interface PdfCounts {
  /** PDFs whose words a search finds now. */
  readonly searchable: number;
  /** PDFs with no text, such as scans, and PDFs that the Reader cannot read. */
  readonly noText: number;
  readonly unreadFileMissing: number;
}

export interface NoReading {
  /** With no Reader, the state is NoReader also when the reading is off. */
  readonly _tag: "NoReader" | "Off";
  readonly searchable: number;
}

/**
 * The part of the PDFs that a search covers. Preparing, also with no reading:
 * a search can find more later by itself. `waiting` counts the PDFs that ZotLit
 * reads next, and those whose text the search does not have yet.
 */
export type PdfTextState =
  | NoReading
  | ({ readonly _tag: "Preparing"; readonly waiting: number } & PdfCounts)
  | ({ readonly _tag: "Done" } & PdfCounts);

export class PdfTextReading extends Context.Service<
  PdfTextReading,
  {
    /** Null: nothing is known yet, or the source keeps no text of its PDFs. */
    readonly changes: Stream.Stream<PdfTextState | null>;
    /** The disk that the texts of all libraries use on this computer. 0 with no text, and when the size cannot be read. */
    readonly storedBytes: Effect.Effect<number>;
    /** Turns the reading off in this vault, and deletes the texts of all libraries. */
    readonly deleteTexts: Effect.Effect<
      void,
      SettingsMutationError | DbUnavailable | RpcClientError.RpcClientError
    >;
  }
>()("zotlit/pdf-text/PdfTextReading") {}
