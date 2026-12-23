import provenance from "@zotlit/pdfjs/provenance.json" with { type: "json" };
import type { ReaderApi } from "@zotlit/reader-api";

import type { ExcerptEngine } from "./renderer.ts";

export const VENDORED_PDFJS_BUILD: string = provenance.commit;

export function readerEngineId(pdfjsBuild: string): string {
  return `zotlit-reader:${pdfjsBuild}`;
}

export function readerEngine(api: ReaderApi): ExcerptEngine | null {
  if (api.pdfjsBuild !== VENDORED_PDFJS_BUILD) return null;
  return {
    id: readerEngineId(api.pdfjsBuild),
    borrows: true,
    load: (source, options) => api.loadDocument(source, options),
  };
}
