import { Effect } from "effect";

import { libraryFilePaths } from "@zotlit/plugin-services/obsidian/library-source/paths.ts";

import { renderAnnotationCitationWith } from "#obsidian/note-feature/annotation-citation.ts";
import { buildAnnotationResolvers } from "#obsidian/template/annotation-render.ts";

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
