import type { Effect, Stream } from "effect";
import { Context } from "effect";
import type { RpcClientError } from "effect/rpc";

import type { PdfCounts, StoredPdfs } from "@zotlit/db/pdf-text";
import type { SettingsMutationError } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import type { DbUnavailable } from "@zotlit/zotero-reads/contract/rpc.ts";

export const READ_PDFS_ROW = "settings_search_read_pdfs";

/**
 * What a search finds in the PDFs, and whether ZotLit reads PDFs here. Texts
 * can wait for the page index in each case. With no reading, ZotLit knows only
 * the PDFs that have a stored text.
 */
export type PdfTextState =
  | ({
      /** With no Reader, the state is NoReader also when the reading is off. */
      readonly _tag: "NoReader" | "Off";
    } & StoredPdfs)
  | ({ readonly _tag: "On" } & PdfCounts);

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
