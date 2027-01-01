import type {
  PreparedCardExcerpt,
  PreparedExcerpts,
} from "#obsidian/excerpt-image/preparation.ts";
import { Effect, Layer } from "effect";

import { markInertPlaceholder } from "@zotlit/db/template-data";
import type { ZoteroFileProblem } from "@zotlit/plugin-services/core/zotero-files/refusal.ts";

import { noteExcerpts } from "#obsidian/excerpt-image/note-excerpts.ts";
import { ExcerptPreparation } from "#obsidian/excerpt-image/preparation.ts";

export const plannedExcerpts = () =>
  noteExcerpts(
    (target) => `[[${"path" in target ? target.path : target.linkpath}]]`,
    { preview: true },
    (images) =>
      Effect.sync(() => {
        for (const image of images)
          image.result = { kind: "planned", path: `Images/${image.subject.key}.webp` };
      }),
  );

export const noExcerpts = (): PreparedExcerpts => ({
  annotationImageLink: () => null,
  hasDraft: () => false,
  prepare: Effect.void,
  refusals: () => [],
  replaceOldImages: Effect.void,
});

const noCardExcerpt: PreparedCardExcerpt = {
  helper: null,
  hasDraft: () => false,
  prepare: Effect.void,
  refusals: () => [],
};

export const layerNoExcerpts = Layer.mock(ExcerptPreparation, {
  forNote: () => Effect.sync(noExcerpts),
  forCard: () => Effect.succeed(noCardExcerpt),
});

export function refusedExcerpts(problem: ZoteroFileProblem): PreparedExcerpts {
  const printed = new Set<string>();
  return {
    ...noExcerpts(),
    annotationImageLink: ({ indexedKey }) =>
      markInertPlaceholder(() => {
        printed.add(indexedKey);
        return `[[Images/${indexedKey}.webp]]`;
      }, problem.reason),
    refusals: () =>
      Array.from(printed, (key) => ({
        subject: { kind: "annotation", key, pageLabel: "2" },
        problem,
      })),
  };
}

export const layerRefusedExcerpts = (problem: ZoteroFileProblem) =>
  Layer.mock(ExcerptPreparation, {
    forNote: () => Effect.sync(() => refusedExcerpts(problem)),
  });
