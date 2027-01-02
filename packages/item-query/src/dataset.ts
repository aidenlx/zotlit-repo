import type { Effect } from "effect";
import { Context } from "effect";

import type { Attachment } from "@zotlit/db";
import type {
  ParentCandidates,
  ParentCandidateLeaf,
  ParentItemsLeaf,
  ItemQueryDatabase,
  ItemQueryReaderError,
  ScanRow,
} from "@zotlit/db/item-query";

import type { CandidateSources } from "./candidate-plan.ts";
import type { ItemQueryError } from "./error.ts";
import type { DatasetRun } from "./execution.ts";
import type { FaultedFormulaRead, Span } from "./fault.ts";
import type {
  FieldDefinition,
  FieldNeeds,
  FilterField,
  SortKey,
} from "./fields.ts";
import type {
  FilterNode,
  FilterPlan,
  FilterProblem,
  FormulaResolver,
  PlannedSubexpression,
} from "./filter-plan.ts";
import type { MatchUse } from "./match-condition.ts";
import type { ParentRecord } from "./parent-records.ts";
import type { PathSegment } from "./projection-path.ts";
import type { QueryClock } from "./query-clock.ts";
import type { QuerySources } from "./query-sources.ts";
import type {
  ItemQueryPlan,
  ItemQueryRequest,
  QueryContext,
  SortSpec,
} from "./request.ts";
import type { DatasetSearch, SearchKind } from "./search.ts";
import type { LibrarySweep } from "./text-sweep.ts";

export function fieldRoot(name: string): string {
  return name.split(".")[0]!.split("[")[0]!;
}

export interface SortableField<Item, Needs = FieldNeeds> {
  readonly needs: Needs;
  readonly key: (item: Item, clock: QueryClock) => SortKey;
}

export type ResolveAttachmentFile = (
  attachment: Pick<Attachment, "itemID" | "key" | "path" | "linkMode">,
) => Effect.Effect<{
  readonly path: string | null;
  readonly exists: boolean;
}>;

export const AttachmentFileResolver =
  Context.Reference<ResolveAttachmentFile | null>(
    "@zotlit/item-query/AttachmentFileResolver",
    { defaultValue: () => null },
  );

export type CandidatePageReader = (page: {
  libraryID: number;
  limit: number;
  afterItemID?: number;
}) => Effect.Effect<number[], ItemQueryReaderError, ItemQueryDatabase>;

export interface CandidateRelation {
  readonly dataset: () => CandidateDataset;
  readonly readParents: (chunk: {
    libraryID: number;
    itemIDs: readonly number[];
  }) => Effect.Effect<number[], ItemQueryReaderError, ItemQueryDatabase>;
}

export interface CandidateParentRelation {
  readonly dataset: () => CandidateDataset;
  readonly sweepsParents?: true;
  readonly readChildren: (page: {
    libraryID: number;
    limit: number;
    budget: number;
    leaf: ParentCandidateLeaf | ParentItemsLeaf;
  }) => Effect.Effect<
    ParentCandidates,
    ItemQueryReaderError,
    ItemQueryDatabase
  >;
}

export interface CandidateDataset<Leaf = ParentCandidateLeaf> {
  readonly id: "items" | "attachments" | "annotations";
  readonly readsRecentRows?: true;
  readonly lowerCandidate: (
    node: FilterNode<never>,
    sources: CandidateSources,
  ) => Leaf | null;
  readonly lowerSweep?: (
    node: FilterNode<never>,
    sources: CandidateSources,
  ) => LibrarySweep | null;
  readonly readCandidate: (
    page: Parameters<CandidatePageReader>[0] & { leaf: Leaf },
  ) => ReturnType<CandidatePageReader>;
  readonly countsFirst?: (leaf: Leaf) => boolean;
  readonly readRowCount: (
    libraryID: number,
  ) => Effect.Effect<number, ItemQueryReaderError, ItemQueryDatabase>;
  readonly candidateParents: readonly ParentRecord[];
  readonly candidateRelations: Readonly<
    Record<string, CandidateRelation | CandidateParentRelation>
  >;
  readonly filterField: (
    name: string,
  ) => FilterField<never, unknown> | undefined;
}

export interface QueryDataset {
  readonly id: CandidateDataset["id"];
  readonly noun: string;
  readonly family: string;
  readonly customPrefix: string;
  readonly defaultFields: readonly string[];
  readonly defaultSort: readonly SortSpec[];
  readonly tieBreakers: readonly SortSpec[];
  readonly searchKinds: readonly SearchKind[];
  readonly optInSearchKinds: readonly SearchKind[];
  readonly names: readonly string[];
  readonly sortableFields: readonly string[];
  readonly definition: (
    name: string,
  ) => FieldDefinition<never, unknown> | undefined;
  readonly filterField: (
    name: string,
  ) => FilterField<never, unknown> | undefined;
  readonly planFilter: (
    text: string,
    context?: QueryContext,
    options?: {
      readonly formula?: FormulaResolver<never, unknown> | undefined;
      readonly match?: MatchUse;
    },
  ) => FilterPlan<never, unknown> | FilterProblem | FaultedFormulaRead;
  readonly planSubexpression: (
    text: string,
    at: Span,
    options?: {
      readonly context?: QueryContext;
      readonly formula?: FormulaResolver<never, unknown>;
    },
  ) => PlannedSubexpression | undefined;
  readonly sortable: (
    name: string,
  ) => SortableField<never, unknown> | undefined;
  readonly resolvePath: (segments: readonly PathSegment[]) =>
    | {
        readonly field: FieldDefinition<never, unknown>;
        readonly rest: readonly PathSegment[];
      }
    | undefined;
  readonly rootName: (name: string) => string;
}

export interface QueryEngine<
  Item extends { scan: ScanRow } = never,
  Needs = unknown,
  Leaf = ParentCandidateLeaf,
> extends CandidateDataset<Leaf> {
  readonly search: DatasetSearch;
  readonly readScanPage: (page: {
    libraryID: number;
    afterItemID: number;
    size: number;
  }) => Effect.Effect<
    readonly Item["scan"][],
    ItemQueryReaderError,
    ItemQueryDatabase
  >;
  readonly readUniverseRows: (chunk: {
    libraryID: number;
    itemIDs: readonly number[];
  }) => Effect.Effect<
    readonly Item["scan"][],
    ItemQueryReaderError,
    ItemQueryDatabase
  >;
  open(
    plan: ItemQueryPlan<Item, Needs>,
    request: ItemQueryRequest,
    context: { readonly clock: QueryClock; readonly sources: QuerySources },
  ): Effect.Effect<
    DatasetRun<Item>,
    ItemQueryError | ItemQueryReaderError,
    ItemQueryDatabase
  >;
}
