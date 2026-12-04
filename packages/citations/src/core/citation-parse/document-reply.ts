import type { CitationDocumentRecord } from "#worker/citation-index/store.ts";
import { Effect, Stream } from "effect";

import { ParseFailed } from "./client.ts";

import { CHUNKED_FIELDS } from "#worker/citation-index/document-chunks.ts";

function applyChunk(
  document: CitationDocumentRecord | null,
  json: string,
): CitationDocumentRecord | null {
  const value: unknown = JSON.parse(json);
  if (document === null)
    return value === null
      ? null
      : {
          ...(value as CitationDocumentRecord),
          citekeys: [],
          wikilinks: [],
          malformedWikilinks: [],
          annotations: [],
          malformedAnnotationCitations: [],
          citations: [],
        };
  const { field, items } = value as {
    field: (typeof CHUNKED_FIELDS)[number];
    items: unknown;
  };
  if (!CHUNKED_FIELDS.includes(field) || !Array.isArray(items))
    throw new TypeError("The parse Worker sent a malformed document");
  const into: unknown[] = document[field];
  for (const item of items as unknown[]) into.push(item);
  return document;
}

export const decodeDocumentChunks = <E>(chunks: Stream.Stream<string, E>) =>
  Effect.suspend(() => {
    let document: CitationDocumentRecord | null = null;
    return Stream.runForEach(chunks, (json) =>
      Effect.try({
        try: () => {
          document = applyChunk(document, json);
        },
        catch: (error) => ParseFailed.make({ message: String(error) }),
      }).pipe(Effect.andThen(Effect.yieldNow)),
    ).pipe(
      Effect.map(() => {
        for (const citation of document?.citations ?? [])
          citation.keys = citation.items.map(({ citationKey, start, end }) => ({
            citekey: citationKey,
            start,
            end,
          }));
        return document;
      }),
    );
  });
