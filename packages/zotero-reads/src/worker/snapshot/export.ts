import type {
  ExportItemSnapshotOptions,
  ItemSnapshot,
  SnapshotLibrarySelector,
  SnapshotSelection,
} from "#contract/snapshot/types.ts";
import { Effect } from "effect";

import {
  annotationPlainTextByKey,
  buildAnnotationsTemplateData,
  buildFilenameContext,
  buildNoteContextFromSource,
  CONTRACT_VERSION,
  fetchNoteSource,
  getLibraries,
  getItemsByKey,
  getZoteroIdentity,
  toTemplateCollection,
  USER_LIBRARY_ID,
  withAnnotationCitation,
} from "@zotlit/db";
import type { ZoteroDatabase } from "@zotlit/db";
import { ItemQueryDatabase } from "@zotlit/db/item-query";
import { serializeTemplateData } from "@zotlit/db/template-data";
import { readQueryItemSeed } from "@zotlit/item-query";

import { applyFieldAllowList } from "./allowlist.ts";
import {
  authorsShort,
  normalizeTargets,
  snapshotResolvers,
  validateProvenance,
} from "./resolvers.ts";
import { collectUnavailable } from "./unavailable.ts";

import { collectRootDescriptors } from "#contract/snapshot/descriptors.ts";
import { SnapshotSelectionError } from "#contract/snapshot/types.ts";

export type SnapshotRevision = (body: string) => string;

export function exportItemSnapshot(
  client: ZoteroDatabase,
  selection: SnapshotSelection,
  options: ExportItemSnapshotOptions & { readonly revision: SnapshotRevision },
): ItemSnapshot {
  const libraryID = resolveLibraryID(client, selection.library);
  const provenance = validateProvenance(options.provenance);
  const item = getItemsByKey(client, [selection.key], { libraryID })[0];
  if (!item) {
    throw new SnapshotSelectionError(
      `Item '${selection.key}' is not in the selected Library.`,
    );
  }

  const targets = normalizeTargets(options.vaultTargets);
  const resolvers = snapshotResolvers(targets);
  const { username } = getZoteroIdentity(client);
  const source = fetchNoteSource(client, item, { username });
  const note = buildNoteContextFromSource(source, resolvers);
  const filename = buildFilenameContext({
    item,
    tags: source.tagsByItemID.get(item.itemID) ?? [],
    collections: (source.collectionsByItemID.get(item.itemID) ?? []).map(
      toTemplateCollection,
    ),
    authorsShort,
  });
  const annotations = [
    ...buildAnnotationsTemplateData(
      {
        annotations: [...source.annotationsByAttachment.values()].flat(),
        attachments: source.attachments,
        parentItems: [item],
        tagsByItemID: source.tagsByItemID,
        username,
      },
      resolvers.annotation,
    ).values(),
  ].map((annotation) => withAnnotationCitation(annotation, () => null));

  const customFields = new Set(
    [item, ...source.relatedItems].flatMap((entry) => [
      ...entry.customFields.keys(),
    ]),
  );
  const roots = {
    note: applyFieldAllowList(
      asRecord(serializeTemplateData(note, "note")),
      "note",
      customFields,
    ),
    filename: applyFieldAllowList(
      asRecord(serializeTemplateData(filename, "filename")),
      "filename",
      customFields,
    ),
    annotations: annotations.map((annotation) =>
      applyFieldAllowList(
        asRecord(serializeTemplateData(annotation, "annotation")),
        "annotation",
        customFields,
      ),
    ),
  };
  const seed = Effect.runSync(
    readQueryItemSeed(item).pipe(
      Effect.provideService(ItemQueryDatabase, { client }),
    ),
  );
  const body = {
    contractVersion: CONTRACT_VERSION,
    item: {
      key: item.key,
      indexedKey: item.indexedKey,
      itemType: item.fields.itemType,
      title: typeof note.title === "string" ? note.title : null,
      library: selection.library,
    },
    provenance,
    roots,
    descriptors: {
      note: collectRootDescriptors(note),
      filename: collectRootDescriptors(filename),
      annotations: annotations.map(collectRootDescriptors),
    },
    annotationTexts: annotationPlainTextByKey(source),
    unavailable: [
      ...collectUnavailable(roots.note, "zt"),
      ...collectUnavailable(roots.filename, "filename.zt"),
      ...roots.annotations.flatMap((annotation, index) =>
        collectUnavailable(annotation, `annotations[${index}].zt`),
      ),
    ],
    ...(seed ? { seed } : {}),
  };

  return {
    ...body,
    revision: options.revision(JSON.stringify(body)),
  };
}

function resolveLibraryID(
  client: ZoteroDatabase,
  selector: SnapshotLibrarySelector,
): number {
  if (selector.type === "personal") return USER_LIBRARY_ID;
  const library = getLibraries(client).find(
    ({ groupID }) => groupID === selector.groupID,
  );
  if (!library) {
    throw new SnapshotSelectionError(
      `Group Library '${selector.groupID}' is not available.`,
    );
  }
  return library.libraryID;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value as Record<string, unknown>;
}
