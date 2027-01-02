import { Effect } from "effect";

import type {
  AnnotationCandidateLeaf,
  AttachmentCandidateLeaf,
  ScanRow,
  SeekCandidateLeaf,
} from "@zotlit/db/item-query";
import {
  readAnnotationCandidateSet,
  readAllAnnotationsRowCount,
  readAnnotationScanPage,
  readAnnotationUniverseRows,
  readAttachmentCandidateSet,
  readAttachmentRowCount,
  readAttachmentScanPage,
  readAttachmentUniverseRows,
  readCandidateSet,
  readLibraryRowCount,
  readParentCandidateSet,
  readRelationCandidateSet,
  readScanPage,
  readStandaloneAnnotations,
  readUniverseRows,
} from "@zotlit/db/item-query";
import { formatIndexedKey, parseIndexedKey } from "@zotlit/zotero-types/keys";

import { lowerAnnotationCandidate } from "./annotation-candidates.ts";
import type { QueryAnnotation } from "./annotation-fields.ts";
import {
  ANNOTATION_ITEM,
  ANNOTATION_PARENTS,
  annotationFilterRegistry,
} from "./annotation-fields.ts";
import type { AnnotationNeeds } from "./annotation-hydration.ts";
import { ANNOTATION_LOADING } from "./annotation-hydration.ts";
import { lowerAttachmentCandidate } from "./attachment-candidates.ts";
import type { QueryAttachment } from "./attachment-fields.ts";
import {
  ATTACHMENT_ITEM,
  ATTACHMENT_PARENTS,
  attachmentFilterRegistry,
} from "./attachment-fields.ts";
import type { AttachmentNeeds } from "./attachment-hydration.ts";
import { ATTACHMENT_LOADING } from "./attachment-hydration.ts";
import { lowerItemCandidate } from "./candidate-plan.ts";
import { lowerCreatorSweep } from "./creator-sweep.ts";
import type { QueryDataset, QueryEngine } from "./dataset.ts";
import type { DatasetRun } from "./execution.ts";
import type { FieldNeeds, QueryItem } from "./fields.ts";
import { filterField } from "./fields.ts";
import { matches as isMatch } from "./filter-evaluate.ts";
import { projectColumns } from "./formulas.ts";
import { ITEM_LOADING } from "./hydration.ts";
import { openRecordLoader } from "./record-loader.ts";
import { lowerTextSweep } from "./text-sweep.ts";

function queryEngine<Item extends { scan: ScanRow }, Needs, Leaf>(
  engine: QueryEngine<Item, Needs, Leaf>,
): QueryEngine;
function queryEngine(engine: object): object {
  return engine;
}

export const ITEM_ENGINE: QueryEngine = queryEngine<
  QueryItem,
  FieldNeeds,
  SeekCandidateLeaf
>({
  id: "items",
  readsRecentRows: true,
  filterField,
  lowerCandidate: lowerItemCandidate,
  lowerSweep: (node, sources) =>
    lowerTextSweep(node, sources) ?? lowerCreatorSweep(node),
  readCandidate: readCandidateSet,
  readRowCount: readLibraryRowCount,
  candidateParents: [],
  search: { row: (hit) => hit.parentItemID, paperCondition: (node) => node },
  candidateRelations: {
    attachments: {
      dataset: () => ATTACHMENT_ENGINE,
      readParents: (chunk) =>
        readRelationCandidateSet({ ...chunk, relation: "item-attachments" }),
    },
    annotations: {
      dataset: () => ANNOTATION_ENGINE,
      readParents: (chunk) =>
        readRelationCandidateSet({ ...chunk, relation: "item-annotations" }),
    },
  },
  readScanPage,
  readUniverseRows,
  open: (plan, { libraries, citingLibraries, uses }, { clock, sources }) =>
    Effect.gen(function* () {
      const { filter, columns } = plan;
      const hydration = yield* openRecordLoader(ITEM_LOADING, plan, {
        libraries,
        citingLibraries,
        sources,
        uses,
      });
      const run: DatasetRun<QueryItem> = {
        scan: hydration.scan,
        projection: hydration.projection,
        matches: (item) => !filter || isMatch(filter.root, item, clock),
        project: (item, { library, scan, search }) => ({
          indexedKey: formatIndexedKey(scan.key, library.groupID),
          values: projectColumns(columns, item, { clock, search }),
        }),
      };
      return run;
    }),
});

export const ATTACHMENT_ENGINE: QueryEngine = queryEngine<
  QueryAttachment,
  AttachmentNeeds,
  AttachmentCandidateLeaf
>({
  id: "attachments",
  filterField: (name) => attachmentFilterRegistry.field(name),
  lowerCandidate: lowerAttachmentCandidate,
  readCandidate: readAttachmentCandidateSet,
  readRowCount: readAttachmentRowCount,
  candidateParents: ATTACHMENT_PARENTS,
  search: {
    row: (hit) => hit.attachmentID,
    paperCondition: (node) => ATTACHMENT_ITEM.candidateLeaf(node),
  },
  candidateRelations: {
    item: {
      dataset: () => ITEM_ENGINE,
      readChildren: ({ leaf, ...page }) =>
        readParentCandidateSet({ ...page, leaf, relation: "attachment-item" }),
    },
    annotations: {
      dataset: () => ANNOTATION_ENGINE,
      readParents: (chunk) =>
        readRelationCandidateSet({
          ...chunk,
          relation: "attachment-annotations",
        }),
    },
  },
  readScanPage: readAttachmentScanPage,
  readUniverseRows: readAttachmentUniverseRows,
  open: (plan, request, { clock, sources }) =>
    Effect.gen(function* () {
      const { filter, columns } = plan;
      const hydration = yield* openRecordLoader(ATTACHMENT_LOADING, plan, {
        libraries: request.libraries,
        citingLibraries: request.citingLibraries,
        sources,
      });
      const run: DatasetRun<QueryAttachment> = {
        scan: hydration.scan,
        projection: hydration.projection,
        matches: (item) => !filter || isMatch(filter.root, item, clock),
        project: (item, { library, search }) => ({
          indexedKey: formatIndexedKey(item.scan.key, library.groupID),
          ...(item.scan.parent && {
            itemIndexedKey: formatIndexedKey(
              item.scan.parent.key,
              library.groupID,
            ),
          }),
          values: projectColumns(columns, item, { clock, search }),
        }),
      };
      return run;
    }),
});

export const ANNOTATION_ENGINE: QueryEngine = queryEngine<
  QueryAnnotation,
  AnnotationNeeds,
  AnnotationCandidateLeaf
>({
  id: "annotations",
  filterField: (name) => annotationFilterRegistry.field(name),
  lowerCandidate: lowerAnnotationCandidate,
  readCandidate: readAnnotationCandidateSet,
  countsFirst: ({ kind }) => kind === "type" || kind === "color",
  readRowCount: () => readAllAnnotationsRowCount,
  candidateParents: ANNOTATION_PARENTS,
  search: {
    row: (hit) => hit.itemID,
    paperCondition: (node) => ANNOTATION_ITEM.candidateLeaf(node),
  },
  candidateRelations: {
    item: {
      dataset: () => ITEM_ENGINE,
      sweepsParents: true,
      readChildren: ({ leaf, ...page }) =>
        readParentCandidateSet({ ...page, leaf, relation: "annotation-item" }),
    },
    attachment: {
      dataset: () => ATTACHMENT_ENGINE,
      readChildren: ({ leaf, ...page }) =>
        readParentCandidateSet({
          ...page,
          leaf,
          relation: "annotation-attachment",
        }),
    },
  },
  readScanPage: readAnnotationScanPage,
  readUniverseRows: readAnnotationUniverseRows,
  open: (plan, request, { clock, sources }) =>
    Effect.gen(function* () {
      const { filter, columns } = plan;
      const hydration = yield* openRecordLoader(ANNOTATION_LOADING, plan, {
        libraries: request.libraries,
        citingLibraries: request.citingLibraries,
        sources,
      });
      const standalone =
        request.annotationSource === "standalone" &&
        plan.query.context?.attachment
          ? parseIndexedKey(plan.query.context.attachment)
          : null;
      const run: DatasetRun<QueryAnnotation> = {
        readBoundPage: standalone
          ? (library, afterItemID, limit) =>
              library.groupID === standalone.groupID
                ? readStandaloneAnnotations({
                    libraryID: library.libraryID,
                    key: standalone.key,
                    afterItemID,
                    limit,
                  })
                : Effect.succeed([])
          : undefined,
        scan: hydration.scan,
        projection: hydration.projection,
        matches: (item) => !filter || isMatch(filter.root, item, clock),
        project: (item, { library, search }) => ({
          indexedKey: formatIndexedKey(item.scan.key, library.groupID),
          attachmentIndexedKey: formatIndexedKey(
            item.scan.attachmentKey,
            library.groupID,
          ),
          ...(item.scan.parent && {
            itemIndexedKey: formatIndexedKey(
              item.scan.parent.key,
              library.groupID,
            ),
          }),
          values: projectColumns(columns, item, { clock, search }),
        }),
      };
      return run;
    }),
});

const ENGINES = {
  items: ITEM_ENGINE,
  attachments: ATTACHMENT_ENGINE,
  annotations: ANNOTATION_ENGINE,
} as const;

export function datasetEngine(dataset: QueryDataset): QueryEngine {
  return ENGINES[dataset.id];
}
