import { Stream } from "effect";

import type { CitationDocumentRecord } from "./store.ts";

export const DOCUMENT_CHUNK_BYTES = 256 * 1024;

export const CHUNKED_FIELDS = [
  "citekeys",
  "wikilinks",
  "malformedWikilinks",
  "annotations",
  "malformedAnnotationCitations",
  "citations",
] as const;

export function documentChunks(
  document: CitationDocumentRecord | null,
): string[] {
  if (!document) return ["null"];
  const {
    citekeys,
    wikilinks,
    malformedWikilinks,
    annotations,
    malformedAnnotationCitations,
    citations,
    ...header
  } = document;
  const fields = {
    citekeys,
    wikilinks,
    malformedWikilinks,
    annotations,
    malformedAnnotationCitations,
    citations: citations.map(({ keys: _keys, ...citation }) => citation),
  };
  const chunks = [JSON.stringify(header)];
  for (const field of CHUNKED_FIELDS) {
    const prefix = `{"field":"${field}","items":[`;
    let items: string[] = [];
    let bytes = prefix.length + 2;
    const flush = () => {
      chunks.push(`${prefix}${items.join(",")}]}`);
      items = [];
      bytes = prefix.length + 2;
    };
    for (const item of fields[field]) {
      const json = JSON.stringify(item);
      if (items.length > 0 && bytes + json.length + 1 > DOCUMENT_CHUNK_BYTES)
        flush();
      items.push(json);
      bytes += json.length + 1;
    }
    if (items.length > 0) flush();
  }
  return chunks;
}

export const documentStream = (document: CitationDocumentRecord | null) =>
  Stream.fromIterable(documentChunks(document), { chunkSize: 1 });
