import { Context, Effect } from "effect";

import type { GeneratedOutlineProvider } from "@zotlit/shared/document-view";
import type { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

type PageStructureRecordParts = readonly Uint8Array<ArrayBuffer>[];

export class PdfOutliner extends Context.Service<
  PdfOutliner,
  GeneratedOutlineProvider<PageStructureRecordParts>
>()("zotlit/annotations/PdfOutliner") {}

/** Empty when the PDF has bookmarks or no stored text, or the outliner gives nothing. */
export const generatedOutline = Effect.fnUntraced(function* (
  {
    outliner,
    reads,
  }: {
    readonly outliner: PdfOutliner["Service"];
    readonly reads: ZoteroReads["Service"]["reads"];
  },
  attachmentKey: string,
) {
  const pdf = yield* reads.UnoutlinedPdf({ attachmentKey });
  if (pdf === null) return [];
  const outline = yield* outliner.generate(
    `${pdf.md5}-${pdf.textID}`,
    reads.PdfRecordParts({ textID: pdf.textID }),
  );
  return outline ?? [];
});
