import type { ProfileBindingSettings } from "#obsidian/profile/bindings.ts";
import type { PrintedZoteroFiles } from "#obsidian/template/zotero-files.ts";
import { Effect } from "effect";
import type { TFile } from "obsidian";

import { ExcerptPreparation } from "@zotlit/annotations/obsidian/excerpt-image/preparation.ts";
import type { NoteExcerptOptions } from "@zotlit/annotations/obsidian/excerpt-image/preparation.ts";
import { buildNoteContextFromSource, toTemplateCollection } from "@zotlit/db";
import type {
  ItemFacets,
  ItemTag,
  NoteResolvers,
  NoteSource,
  TemplateCollection,
  TemplateFilenameItemData,
} from "@zotlit/db";
import { markdownLinker } from "@zotlit/obsidian-kit/obsidian-file-manager.ts";
import type { MarkdownLinker } from "@zotlit/obsidian-kit/obsidian-file-manager.ts";
import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { creatorSummary } from "@zotlit/plugin-kernel/item-summary.ts";
import type { Settings } from "@zotlit/plugin-services/core/settings/schema.ts";
import {
  syntheticFile,
  vaultPathLinker,
} from "@zotlit/plugin-services/obsidian/attachment-import/markdown-link.ts";
import type { VaultPathLinker } from "@zotlit/plugin-services/obsidian/attachment-import/markdown-link.ts";
import { libraryFilePaths } from "@zotlit/plugin-services/obsidian/library-source/paths.ts";
import { NoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import { joinNotePath } from "@zotlit/templates";

import type { NoteNameDocument } from "./note-path.ts";

import { baseNoteName } from "#core/note-feature/filename.ts";
import { childNoteLink } from "#obsidian/note-import/child-note-link.ts";
import { getProfileBinding } from "#obsidian/profile/bindings.ts";
import { buildAnnotationResolvers } from "#obsidian/template/annotation-render.ts";
import { Template } from "#obsidian/template/service.ts";
import { printedZoteroFiles } from "#obsidian/template/zotero-files.ts";

const logged = withLogCategory("note-feature");

export type NoteResolverServices = NoteIndex | Template | Vault;

type NoteResolverRun = <A, E>(
  effect: Effect.Effect<A, E, NoteResolverServices>,
) => A;

interface NoteTarget {
  path: string;
  file: TFile | null;
}

export function templateFacets(facets: ItemFacets): {
  itemTags: readonly ItemTag[];
  itemCollections: TemplateCollection[];
} {
  return {
    itemTags: facets.tags,
    itemCollections: facets.collections.map(toTemplateCollection),
  };
}

export function itemFacets(
  source: NoteSource,
): ReturnType<typeof templateFacets> {
  const { itemID } = source.item;
  return templateFacets({
    tags: source.tagsByItemID.get(itemID) ?? [],
    collections: source.collectionsByItemID.get(itemID) ?? [],
  });
}

function buildNoteResolvers(
  run: NoteResolverRun,
  options: {
    settings: ProfileBindingSettings | null;
    document: NoteNameDocument | undefined;
    sourcePath: string;
    files: PrintedZoteroFiles;
    link: MarkdownLinker;
    linkToPath: VaultPathLinker;
    newNoteKey?: string;
  },
): NoteResolvers {
  const resolvingFallback = new Set<string>();
  const resolveTarget = (item: TemplateFilenameItemData): NoteTarget =>
    item.indexedKey === options.newNoteKey
      ? { path: options.sourcePath, file: null }
      : resolveNoteTarget(run, item, {
          settings: options.settings,
          document: options.document,
          sourcePath: options.sourcePath,
          resolvingFallback,
        });
  const failed = (message: string, itemKey: string, error: unknown) =>
    run(
      Effect.logError(message).pipe(
        Effect.annotateLogs({ itemKey, error }),
        logged,
      ),
    );

  return {
    annotation: buildAnnotationResolvers(options.files),
    item: {
      authorsShort: creatorSummary,
      notePath: (item) => {
        try {
          return resolveTarget(item).path;
        } catch (error) {
          failed(
            "Failed to resolve literature note path",
            item.indexedKey,
            error,
          );
          return null;
        }
      },
      noteLink: (item, alias, subpath) => {
        try {
          const { path, file } = resolveTarget(item);
          const { link, linkToPath, sourcePath } = options;
          return file
            ? link(file, sourcePath, { subpath, alias })
            : linkToPath(path, sourcePath, { subpath, alias });
        } catch (error) {
          failed(
            "Failed to resolve literature note link",
            item.indexedKey,
            error,
          );
          return null;
        }
      },
    },
    resolveChildNote: (note) =>
      childNoteLink(
        {
          importedNote: (noteKey) =>
            run(
              Effect.flatMap(NoteIndex, (noteIndex) =>
                noteIndex.getImportedNoteByNoteKey(noteKey),
              ),
            )[0],
          link: options.link,
        },
        note,
        options.sourcePath,
      ),
  };
}

type NoteTextOptions = Pick<
  NoteExcerptOptions,
  "reads" | "settings" | "previousNote" | "outcomes" | "preview"
> & {
  readonly path: string;
  readonly document: NoteNameDocument | undefined;
  readonly newNoteKey?: string;
};

export const noteTemplateFiles = Effect.fnUntraced(function* ({
  path,
  document,
  newNoteKey,
  ...options
}: NoteTextOptions) {
  const images = yield* (yield* ExcerptPreparation).forNote({
    ...options,
    notePath: path,
  });
  const paths = yield* libraryFilePaths;
  const files = {
    ...printedZoteroFiles(paths, images),
    plannedImages: images.plannedImages,
  };
  const context = yield* Effect.context<NoteResolverServices>();
  const resolvers = buildNoteResolvers(Effect.runSyncWith(context), {
    settings: options.settings,
    document,
    sourcePath: path,
    files,
    link: yield* markdownLinker,
    linkToPath: yield* vaultPathLinker,
    newNoteKey,
  });
  return { resolvers, images, files };
});

export const noteContext = Effect.fnUntraced(function* ({
  source,
  ...options
}: NoteTextOptions & { readonly source: NoteSource }) {
  const { resolvers, images, files } = yield* noteTemplateFiles(options);
  return {
    buildContext: () => buildNoteContextFromSource(source, resolvers),
    images,
    files,
  };
});

function resolveNoteTarget(
  run: NoteResolverRun,
  item: TemplateFilenameItemData,
  options: {
    settings: Readonly<Settings> | null;
    document: NoteNameDocument | undefined;
    sourcePath: string;
    resolvingFallback: Set<string>;
  },
): NoteTarget {
  const byItemKey = run(
    Effect.flatMap(NoteIndex, (noteIndex) =>
      noteIndex.getNotesByItemKey(item.indexedKey),
    ),
  )[0];
  if (byItemKey) return { path: byItemKey.path, file: byItemKey };

  const { settings, document, sourcePath, resolvingFallback } = options;
  if (settings === null) {
    throw new Error("Settings are not loaded");
  }

  if (resolvingFallback.has(item.indexedKey)) {
    throw new Error("Recursive literature note path resolution");
  }
  resolvingFallback.add(item.indexedKey);
  try {
    const folderSetting = getProfileBinding(settings, "note.literature-folder");
    const rel = baseNoteName(
      document
        ? document.renderFilename(item)
        : run(
            Effect.flatMap(Template, (template) =>
              template.renderFilename(item),
            ),
          ),
    );
    const path = joinNotePath(folderSetting, rel);
    if (
      // oxlint-disable-next-line zotlit-search/no-lowercase-match -- a path compares as the file system does, which ignores letter case and keeps accents
      path.toLowerCase() === sourcePath.toLowerCase() ||
      run(
        Effect.flatMap(Vault, (vault) =>
          vault.getAbstractFileByPathInsensitive(path),
        ),
      )
    ) {
      throw new Error(
        `Cannot resolve a synthetic note path: ${path} is occupied by another note`,
      );
    }
    return { path, file: syntheticFile(path) };
  } finally {
    resolvingFallback.delete(item.indexedKey);
  }
}
