import type { ExcerptSummary } from "#obsidian/excerpt-image/contract.ts";
import type {
  ExcerptPrepareError,
  PreparedCardExcerpt,
  PreparedExcerpts,
} from "#obsidian/excerpt-image/preparation.ts";
import type { ExcerptOutcome } from "#obsidian/excerpt-image/service.ts";
import { Effect, Layer } from "effect";
import type { TFile } from "obsidian";

import type { Annotation, TemplateLink } from "@zotlit/db";
import { annotationHasCacheImage } from "@zotlit/db/domain";
import { markdownLinker } from "@zotlit/obsidian-kit/obsidian-file-manager.ts";
import type { MetadataCache } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import type { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import type { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import {
  syntheticFile,
  vaultPathLinker,
} from "@zotlit/plugin-services/obsidian/attachment-import/markdown-link.ts";
import { formatIndexedKey } from "@zotlit/zotero-types/keys";
import { annotationOpenUri } from "@zotlit/zotero-types/uri";

import {
  excerptAssetIdentity,
  isLegacyExcerptAssetPath,
  isOwnedExcerptAssetPath,
} from "#obsidian/excerpt-image/contract.ts";
import { ExcerptPreparation } from "#obsidian/excerpt-image/preparation.ts";
import {
  isExcerptOf,
  referencedExcerpts,
} from "#obsidian/excerpt-image/references.ts";

export type MaterializedExcerpt =
  | {
      kind: "saved";
      path: string;
      outcome: Extract<ExcerptOutcome, { kind: "available" }>;
    }
  | { kind: "reused"; path: string }
  | { kind: "retained"; path: string }
  | { kind: "kept"; linkpath: string }
  | { kind: "unavailable"; reason: "disabled" | "source" | "write" };

type ExcerptLinkTarget = { path: string } | { linkpath: string };

export type ExcerptMarkdownLink = (
  target: ExcerptLinkTarget,
  subpath?: string,
  alias?: string,
) => string;

interface PreparedExcerpt {
  result: MaterializedExcerpt;
  previousLink?: { linkpath: string };
  sourceLink: string;
  used: boolean;
  prepared: boolean;
}

export interface NoteExcerpt extends PreparedExcerpt {
  annotation: Annotation;
  helper: TemplateLink;
}

const DRAFT: MaterializedExcerpt = {
  kind: "kept",
  linkpath: "zotlit-excerpt-draft",
};

const isDraft = ({ used, prepared }: PreparedExcerpt) => used && !prepared;

/** From here, Obsidian writes a path unchanged in each of its link formats. */
const VAULT_ROOT = "";

export const excerptMarkdownLink = Effect.zipWith(
  markdownLinker,
  vaultPathLinker,
  (link, linkToPath) =>
    (notePath: string): ExcerptMarkdownLink =>
    (target, subpath, alias) =>
      "linkpath" in target
        ? link(syntheticFile(target.linkpath), VAULT_ROOT, { subpath, alias })
        : linkToPath(target.path, notePath, { subpath, alias }),
);

export function noteExcerpts(
  markdownLink: ExcerptMarkdownLink,
  prepareImages: (
    images: readonly NoteExcerpt[],
  ) => Effect.Effect<void, ExcerptPrepareError>,
): PreparedExcerpts {
  const candidates = new Map<string, NoteExcerpt>();
  const drafts = () => [...candidates.values()].filter(isDraft);
  return {
    hasDraft: () => drafts().length > 0,
    prepare: Effect.gen(function* () {
      const images = drafts();
      yield* prepareImages(images);
      for (const image of images) image.prepared = true;
    }),
    annotationImageLink(annotation) {
      if (!annotationHasCacheImage(annotation.type)) return null;
      const prior = candidates.get(annotation.indexedKey);
      if (prior) return prior.helper;
      const excerpt: NoteExcerpt = {
        annotation,
        result: { kind: "unavailable", reason: "source" },
        sourceLink: `[Zotero](${annotationOpenUri({ attachmentKey: annotation.parentKey, annotationKey: annotation.key, groupID: annotation.groupID, pageLabel: annotation.pageLabel })})`,
        used: false,
        prepared: false,
        helper: () => "",
      };
      excerpt.helper = createExcerptLink(markdownLink, excerpt);
      candidates.set(annotation.indexedKey, excerpt);
      return excerpt.helper;
    },
    summary: () => summarizeExcerpts(candidates.values()),
  };
}

export function cardExcerpt(
  markdownLink: ExcerptMarkdownLink,
  options: {
    materialize: Effect.Effect<MaterializedExcerpt>;
    sourceLink: string;
    image: boolean;
  },
): PreparedCardExcerpt {
  const { materialize, sourceLink, image } = options;
  const state: PreparedExcerpt = {
    result: { kind: "unavailable", reason: "source" },
    sourceLink,
    used: false,
    prepared: false,
  };
  return {
    helper: image ? createExcerptLink(markdownLink, state) : null,
    hasDraft: () => isDraft(state),
    prepare: Effect.map(materialize, (result) => {
      state.result = result;
      state.prepared = true;
    }),
    summary: () => summarizeExcerpts([state]),
  };
}

const keepPreviousExcerpts = Effect.fnUntraced(function* (
  images: readonly NoteExcerpt[],
  previousNote: TFile,
) {
  const previous = yield* referencedExcerpts(previousNote);
  for (const image of images) {
    const { indexedKey, parentKey, groupID } = image.annotation;
    const attachmentKey = formatIndexedKey(parentKey, groupID);
    const annotation = {
      annotationKey: indexedKey,
      identities: [excerptAssetIdentity(attachmentKey, indexedKey)],
    };
    const path =
      previous.paths.find((path) => isExcerptOf(annotation, previous, path)) ??
      previous.paths.find((path) => isLegacyExcerptAssetPath(path, indexedKey));
    const linkpath = path
      ? previous.linkpathByPath.get(path)
      : previous.vaultLinksWithoutFile.find(
          (link) =>
            isOwnedExcerptAssetPath(link, annotation.identities) ||
            isLegacyExcerptAssetPath(link, indexedKey),
        );
    if (linkpath) image.result = { kind: "kept", linkpath };
  }
});

export const layerExcerptsWithoutFiles = Layer.effect(
  ExcerptPreparation,
  Effect.gen(function* () {
    const markdownLinkFrom = yield* excerptMarkdownLink;
    const context = yield* Effect.context<MetadataCache | Vault | Workspace>();
    return ExcerptPreparation.of({
      forNote: Effect.fn("ExcerptPreparation.forNote")(
        ({ notePath, previousNote }) =>
          Effect.sync(() =>
            noteExcerpts(markdownLinkFrom(notePath), (images) =>
              previousNote
                ? keepPreviousExcerpts(images, previousNote).pipe(
                    Effect.provideContext(context),
                  )
                : Effect.void,
            ),
          ),
      ),
      forCard: Effect.fn("ExcerptPreparation.forCard")(
        ({ annotation, notePath, sourceLink }) =>
          Effect.sync(() =>
            cardExcerpt(markdownLinkFrom(notePath), {
              materialize: Effect.succeed({
                kind: "unavailable",
                reason: "source",
              }),
              sourceLink,
              image: annotationHasCacheImage(annotation.type),
            }),
          ),
      ),
    });
  }),
);

function createExcerptLink(
  markdownLink: ExcerptMarkdownLink,
  state: PreparedExcerpt,
): TemplateLink {
  const render = (embed: boolean, alias?: string, subpath?: string) => {
    state.used = true;
    const result = state.prepared ? state.result : DRAFT;
    if (result.kind === "unavailable") {
      const explanation =
        result.reason === "disabled"
          ? m.excerpt_image_import_disabled()
          : m.excerpt_image_unavailable();
      return `${explanation}${state.sourceLink ? ` ${state.sourceLink}` : ""}`;
    }
    const link = markdownLink(state.previousLink ?? result, subpath, alias);
    return embed ? `!${link}` : link;
  };
  return Object.assign(
    (alias?: string, subpath?: string) => render(false, alias, subpath),
    {
      renderEmbed: (alias?: string, subpath?: string) =>
        render(true, alias, subpath),
    },
  );
}

function summarizeExcerpts(states: Iterable<PreparedExcerpt>): ExcerptSummary {
  const summary: ExcerptSummary = { zotero: 0, unchecked: 0, unavailable: 0 };
  for (const { used, result } of states) {
    if (!used || result.kind === "kept" || result.kind === "reused") continue;
    if (result.kind === "unavailable") summary.unavailable++;
    else if (result.kind === "retained")
      summary.notRefreshed = (summary.notRefreshed ?? 0) + 1;
    else if (result.outcome.provenance === "zotero") summary.zotero++;
    else if (result.outcome.freshness !== "checked") summary.unchecked++;
  }
  return summary;
}
