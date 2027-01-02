import { Effect } from "effect";

import {
  readActivitySignals,
  readHydrateChunk,
  readNonEmptyRelation,
  readPapersWithColors,
  topLevelIDOfAnnotation,
  topLevelIDOfAttachment,
} from "@zotlit/db/item-query";
import type {
  ActivitySignals,
  AnnotationColors,
  ChildRelation,
  CollectionPaths,
  HydratedItem,
  HydrateRelation,
  ScanRow,
} from "@zotlit/db/item-query";
import { formatIndexedKey } from "@zotlit/zotero-types/keys";

import type { QueryAnnotation } from "./annotation-fields.ts";
import { ANNOTATION_LOADING } from "./annotation-hydration.ts";
import type { QueryAttachment } from "./attachment-fields.ts";
import { ATTACHMENT_LOADING } from "./attachment-hydration.ts";
import type { FieldNeeds, QueryItem } from "./fields.ts";
import type { QueryNote } from "./note-fields.ts";
import { NOTE_LOADING } from "./note-hydration.ts";
import type { LoadingDescriptor } from "./record-loader.ts";
import { relationList } from "./record-loader.ts";
import {
  relatedAttachments,
  relatedItemAnnotations,
  relatedItemNotes,
} from "./relation-hydration.ts";

interface ItemOwn {
  readonly lastUse?: number;
  readonly citingPapers?: number;
  readonly hydrated: HydratedItem;
  readonly activity?: ActivitySignals;
  readonly nonEmpty: ReadonlyMap<ChildRelation, ReadonlySet<number>>;
  readonly withColors: ReadonlyMap<AnnotationColors, ReadonlySet<number>>;
  readonly customFieldNames: readonly string[];
}
interface ItemLinks {
  readonly attachments: readonly QueryAttachment[];
  readonly annotations: readonly QueryAnnotation[];
  readonly notes: readonly QueryNote[];
}

export const ITEM_LOADING: LoadingDescriptor<
  FieldNeeds,
  ScanRow,
  ItemOwn,
  ItemLinks,
  QueryItem
> = {
  own: Effect.fnUntraced(function* (
    needs,
    { sources, libraries, citingLibraries = libraries, uses },
  ) {
    const hydrates = needs.some(
      (need) =>
        (need.builtIn?.length ?? 0) > 0 ||
        (need.custom?.length ?? 0) > 0 ||
        (need.relations?.length ?? 0) > 0,
    );
    const activity = needs.some((need) => need.activity);
    const citingPaperCounts = needs.some((need) => need.citingPapers)
      ? yield* sources.citingPaperCounts(citingLibraries)
      : null;
    const vocabulary = hydrates ? yield* sources.vocabulary() : null;
    const fields = {
      builtIn: [...new Set(needs.flatMap((need) => need.builtIn ?? []))],
      custom: [
        ...new Set(
          needs.flatMap((need) =>
            need.custom === "all"
              ? vocabulary!.customFieldNames
              : (need.custom ?? []),
          ),
        ),
      ],
    };
    const relations: HydrateRelation[] = [
      ...new Set(needs.flatMap((need) => need.relations ?? [])),
    ];
    const testedWithoutLoading = new Set(
      needs
        .flatMap((need) => need.nonEmpty ?? [])
        .filter((relation) => !needs.some((need) => need[relation])),
    );
    const colorTests = needs.flatMap((need) => need.withColors ?? []);
    let collectionPaths: CollectionPaths | undefined;
    if (relations.includes("collections")) {
      const paths = new Map<number, readonly string[]>();
      for (const library of libraries) {
        for (const [id, path] of yield* sources.collectionPaths(library))
          paths.set(id, path);
      }
      collectionPaths = paths;
    }
    return {
      hydrates: hydrates || activity || citingPaperCounts !== null,
      load: Effect.fnUntraced(function* (chunk, libraryAt) {
        const loaded = vocabulary
          ? yield* readHydrateChunk({
              vocabulary,
              itemIDs: chunk.map((row) => row.itemID),
              fields,
              relations,
              collectionPaths,
            })
          : null;
        const signals = activity
          ? yield* readActivitySignals(chunk.map((row) => row.itemID))
          : null;
        const itemIDs = chunk.map((row) => row.itemID);
        const nonEmpty = new Map<ChildRelation, ReadonlySet<number>>();
        for (const relation of testedWithoutLoading) {
          const papers = yield* readNonEmptyRelation(relation, itemIDs);
          nonEmpty.set(relation, papers);
        }
        const withColors = new Map<AnnotationColors, ReadonlySet<number>>();
        for (const colors of colorTests) {
          const papers = yield* readPapersWithColors(colors, itemIDs);
          withColors.set(colors, papers);
        }
        const keys = chunk.map((row, index) =>
          formatIndexedKey(row.key, libraryAt(index).groupID),
        );
        const citing = citingPaperCounts && (yield* citingPaperCounts(keys));
        return chunk.map((row, index) => ({
          lastUse: uses?.[keys[index]!],
          ...(citing && { citingPapers: citing.get(keys[index]!) }),
          hydrated: loaded?.get(row.itemID) ?? NOTHING_HYDRATED,
          ...(signals && { activity: signals.get(row.itemID) }),
          nonEmpty,
          withColors,
          customFieldNames: vocabulary?.customFieldNames ?? [],
        }));
      }),
    };
  }),
  relations: {
    attachments: relationList({
      needs: (need: FieldNeeds) => need.attachments,
      descriptor: () => ATTACHMENT_LOADING,
      read: relatedAttachments,
      parentID: topLevelIDOfAttachment,
    }),
    annotations: relationList({
      needs: (need: FieldNeeds) => need.annotations,
      descriptor: () => ANNOTATION_LOADING,
      read: relatedItemAnnotations,
      parentID: topLevelIDOfAnnotation,
    }),
    notes: relationList({
      needs: (need: FieldNeeds) => need.notes,
      descriptor: () => NOTE_LOADING,
      read: relatedItemNotes,
      parentID: (row) => row.parent.itemID,
    }),
  },
  record: (own, { scan, library, related }) => ({
    scan,
    ...own,
    groupID: library.groupID,
    ...related,
  }),
};

const NOTHING_HYDRATED: HydratedItem = { fields: new Map(), custom: new Map() };
