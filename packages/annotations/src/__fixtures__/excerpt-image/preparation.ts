import type {
  PreparedCardExcerpt,
  PreparedExcerpts,
} from "#obsidian/excerpt-image/preparation.ts";
import { Effect, Layer } from "effect";

import type { ZoteroFileProblem } from "@zotlit/plugin-services/core/zotero-files/refusal.ts";

import { ExcerptPreparation } from "#obsidian/excerpt-image/preparation.ts";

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

export const layerRefusedExcerpts = (problem: ZoteroFileProblem) =>
  Layer.mock(ExcerptPreparation, {
    forNote: () =>
      Effect.sync(() => {
        const printed = new Set<string>();
        return {
          ...noExcerpts(),
          annotationImageLink:
            ({ indexedKey }) =>
            () => {
              printed.add(indexedKey);
              return `[[Images/${indexedKey}.webp]]`;
            },
          refusals: () =>
            Array.from(printed, (key) => ({
              subject: { kind: "annotation", key, pageLabel: "2" },
              problem,
            })),
        } satisfies PreparedExcerpts;
      }),
  });
