import type { Effect, Stream } from "effect";
import { Context } from "effect";
import type { RpcClientError } from "effect/rpc";

import type { SettingsMutationError } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import type { DbUnavailable } from "@zotlit/zotero-reads/contract/rpc.ts";

export interface PdfCounts {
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
 * Preparing comes also with no Reader or with the reading off, while stored
 * texts wait for the page index. `waiting` counts the PDFs to read and those
 * whose text is not in the index yet.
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
