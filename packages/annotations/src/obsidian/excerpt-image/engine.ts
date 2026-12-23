import type { ReaderApi } from "@zotlit/reader-api";

import type { ExcerptEngine } from "./renderer.ts";

export const TESTED_READER_PDFJS_BUILDS: readonly string[] = [
  "4ef2758b9684618e14f847615235c29fe1ca16aa",
  "e83baf789f328880e3b42c4b0fcd6977d18dbd3b",
  "ed603a6fe542d32c7eafdb6491829a787aeaa6d2",
];

export function readerEngineId(pdfjsBuild: string): string {
  return `zotlit-reader:${pdfjsBuild}`;
}

export function readerEngine(api: ReaderApi): ExcerptEngine | null {
  if (!TESTED_READER_PDFJS_BUILDS.includes(api.pdfjsBuild)) return null;
  return {
    id: readerEngineId(api.pdfjsBuild),
    borrows: true,
    load: (source, options) => api.loadDocument(source, options),
  };
}
