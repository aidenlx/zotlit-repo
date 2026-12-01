import { Effect } from "effect";

import { libraryFilePaths } from "@zotlit/plugin-services/obsidian/library-source/paths.ts";

import { buildAnnotationResolvers } from "#desktop/template/annotation-render.ts";
import { renderAnnotationCitationWith } from "#obsidian/note-feature/annotation-citation.ts";

export const renderAnnotationCitation = Effect.fn(
  "NoteFeature.renderAnnotationCitation",
)(function* (annotationKey: string) {
  const { dataDir, baseAttachmentPath } = yield* libraryFilePaths;
  const resolvers = buildAnnotationResolvers({
    zoteroPref: { dataDir, baseAttachmentPath },
    attachmentImport: {
      decide: (path, origin) => ({
        approved: false,
        path,
        origin,
        reason: "no-trusted-root",
      }),
      resolveLink: () => () => "",
    },
  });
  return yield* renderAnnotationCitationWith(annotationKey, resolvers);
});
