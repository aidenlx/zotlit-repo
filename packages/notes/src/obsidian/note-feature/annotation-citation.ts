import { Effect, Schema } from "effect";

import type {
  AnnotationCitation,
  InertCitationTemplate,
} from "@zotlit/annotations/obsidian/annot-view/note-actions.ts";
import {
  buildAnnotationsTemplateData,
  narrowBaseDataToCiteItemData,
  resolveIndexedKeyLibraryIn,
} from "@zotlit/db";
import type {
  AnnotationResolvers,
  CiteRef,
  TemplateParentItemData,
} from "@zotlit/db";
import { creatorSummary } from "@zotlit/plugin-kernel/item-summary.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import {
  InertTemplateError,
  plainTemplateError,
} from "#core/template/errors.ts";
import { Template } from "#obsidian/template/service.ts";

export const fileFreeResolvers: AnnotationResolvers = {
  filePath: () => null,
  fileLink: () => () => null,
  commentToMarkdown: (html) => html,
  authorsShort: creatorSummary,
  annotationImageLink: () => null,
};

export function annotationCiteRefs(
  parentItem: TemplateParentItemData | null,
  pageLabel: string | null,
): readonly CiteRef[] | null {
  if (!parentItem?.citekey) return null;
  return [
    {
      citationKey: parentItem.citekey,
      item: narrowBaseDataToCiteItemData(parentItem, parentItem.citekey),
      label: "page",
      locator: pageLabel,
    },
  ];
}

export const renderAnnotationCitationWith = Effect.fn(
  "NoteFeature.renderAnnotationCitation",
)(function* (annotationKey: string, resolvers: AnnotationResolvers) {
  const sources = yield* Effect.scoped(
    Effect.gen(function* () {
      const reads = yield* (yield* ZoteroReads).snapshot;
      const libraries = yield* reads.Libraries({});
      const selector = resolveIndexedKeyLibraryIn(libraries, annotationKey);
      return selector
        ? yield* reads.AnnotationSources({
            libraryID: selector.libraryID,
            keys: [selector.key],
          })
        : null;
    }),
  );
  const [data] = sources
    ? buildAnnotationsTemplateData(sources, resolvers).values()
    : [];
  if (!data) return { kind: "not-in-database" } satisfies AnnotationCitation;
  const refs = annotationCiteRefs(data.parentItem, data.pageLabel);
  if (!refs) return { kind: "no-citation-key" } satisfies AnnotationCitation;
  const text = yield* (yield* Template).renderCitation(refs, "main");
  return { kind: "citation", text } satisfies AnnotationCitation;
});

export const inertCitationAnswer = <E, R>(
  citation: Effect.Effect<AnnotationCitation, E, R>,
): Effect.Effect<AnnotationCitation | InertCitationTemplate, E, R> =>
  citation.pipe(
    Effect.catch((cause) => {
      const error = plainTemplateError(cause);
      return Schema.is(InertTemplateError)(error)
        ? Effect.succeed<InertCitationTemplate>({
            kind: "inert-template",
            message: error.message,
          })
        : Effect.fail(cause);
    }),
  );
