import { Context } from "effect";

import type { GeneratedOutlineProvider } from "@zotlit/shared/document-view";

/** Its source is the parts of a page-structure record, as PdfRecordParts of ZoteroReads gives them. */
export class PdfOutliner extends Context.Service<
  PdfOutliner,
  GeneratedOutlineProvider<readonly Uint8Array<ArrayBuffer>[]>
>()("zotlit/annotations/PdfOutliner") {}
