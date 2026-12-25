import { Context } from "effect";

import type { GeneratedOutlineProvider } from "@zotlit/shared/document-view";

type PageStructureRecordParts = readonly Uint8Array<ArrayBuffer>[];

export class PdfOutliner extends Context.Service<
  PdfOutliner,
  GeneratedOutlineProvider<PageStructureRecordParts>
>()("zotlit/annotations/PdfOutliner") {}
