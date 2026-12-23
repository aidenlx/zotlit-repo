import { Effect } from "effect";

import type {
  ItemQueryDatabase,
  ItemQueryReaderError,
  TextSweepCandidateLeaf,
} from "@zotlit/db/item-query";
import {
  readLibraryRowCount,
  readMaxItemID,
  SCAN_PAGE_SIZE,
} from "@zotlit/db/item-query";

import type {
  CandidateFallback,
  CandidatePlan,
  CandidateSources,
} from "./candidate-plan.ts";
import { planCandidates, readCandidatePlan } from "./candidate-plan.ts";
import type {
  CandidatePageReader,
  CandidateParentRelation,
  CandidateRelation,
  CandidateDataset,
} from "./dataset.ts";
import type { FilterNode } from "./filter-plan.ts";
import { creatorNames, namedLeaf } from "./paper-set.ts";
import type { QuerySources } from "./query-sources.ts";
import type { TargetLibrary } from "./request.ts";
import type { SweepScope } from "./text-sweep.ts";
import { readTextSweep } from "./text-sweep.ts";

type CandidateSetReader = (
  page: Parameters<CandidatePageReader>[0] & {
    sweep: Effect.Effect<SweepScope, ItemQueryReaderError, ItemQueryDatabase>;
  },
) => Effect.Effect<
  number[] | CandidateFallback,
  ItemQueryReaderError,
  ItemQueryDatabase
>;

type Node = FilterNode<never>;

export function planDatasetCandidates(
  node: Node,
  sources: Pick<QuerySources, "candidateContext">,
  {
    dataset,
    library,
    relationPageBudget,
    readsNames,
  }: {
    readonly dataset: CandidateDataset;
    readonly library: TargetLibrary;
    readonly relationPageBudget: number;
    readonly readsNames: boolean;
  },
) {
  return planRelatedCandidates(node, sources.candidateContext(library), {
    dataset,
    relationPageBudget,
    readsNames,
    root: true,
  });
}

function planRelatedCandidates(
  node: Node,
  sources: CandidateSources,
  {
    dataset,
    parents = [],
    root = false,
    relationPageBudget,
    readsNames = false,
  }: {
    readonly root?: boolean;
    readonly readsNames?: boolean;
    readonly relationPageBudget: number;
    readonly dataset: CandidateDataset;
    readonly parents?: readonly CandidateRelation["readParents"][];
  },
): CandidatePlan<CandidateSetReader> | null {
  const plan = planCandidates(
    node,
    sources,
    (node, sources): CandidatePlan<CandidateSetReader> | null => {
      const selection = relationSelection(node, dataset);
      if (selection) {
        const { relation, expression } = selection;
        const element = relation.dataset();
        return planRelatedCandidates(
          elementPredicate(expression, element),
          sources,
          {
            dataset: element,
            parents: [relation.readParents, ...parents],
            relationPageBudget,
          },
        );
      }
      for (const parent of dataset.candidateParents) {
        const expression = parent.candidateLeaf(node);
        const relation = dataset.candidateRelations[parent.name];
        if (expression && relation && "readChildren" in relation) {
          const target = relation.dataset();
          const leaf = target.lowerCandidate(expression, sources);
          if (leaf === null) {
            const sweep =
              root && relation.sweepsParents
                ? target.lowerSweep?.(expression, sources)
                : null;
            return sweep
              ? {
                  kind: "leaf",
                  sweep: true,
                  leaf: sweptPaperChildren(sweep, relation),
                }
              : null;
          }
          const budget = relationPageBudget * SCAN_PAGE_SIZE;
          return {
            kind: "leaf",
            ...(parents.length === 0 &&
              leaf.kind === "keys" && { maxCandidates: budget }),
            leaf: Effect.fnUntraced(function* ({ libraryID, limit }) {
              const result = yield* relation.readChildren({
                libraryID,
                leaf,
                budget,
                limit: parents.length > 0 ? budget + 1 : limit,
              });
              if (
                result.exhausted &&
                (parents.length > 0 || result.itemIDs.length < limit)
              )
                return "parent-page-budget-exhausted";
              if (parents.length === 0) return result.itemIDs;
              return yield* ancestorCandidates(result.itemIDs, parents, {
                libraryID,
                limit,
              });
            }),
          };
        }
      }
      const names = readsNames ? creatorNames(node) : null;
      if (names) return { kind: "leaf", leaf: namedLeaf(names) };
      const sweep = root ? dataset.lowerSweep?.(node, sources) : null;
      if (sweep)
        return {
          kind: "leaf",
          sweep: true,
          leaf: Effect.fnUntraced(function* ({
            libraryID,
            limit,
            sweep: scope,
          }) {
            return yield* readTextSweep({
              ...(yield* scope),
              libraryID,
              limit,
              leaf: sweep,
            });
          }),
        };
      const leaf = dataset.lowerCandidate(node, sources);
      if (leaf === null) return null;
      const read: CandidatePageReader = (page) =>
        dataset.readCandidate({ ...page, leaf });
      if (parents.length > 0)
        return {
          kind: "leaf",
          leaf: parentCandidates(read, parents, relationPageBudget),
        };
      return {
        kind: "leaf",
        leaf: read,
        ...(leaf.kind === "keys" && { maxCandidates: leaf.keys.length }),
      };
    },
  );
  return plan && flattenPlan(plan);
}

function flattenPlan(
  plan: CandidatePlan<CandidatePlan<CandidateSetReader>>,
): CandidatePlan<CandidateSetReader> {
  return plan.kind === "leaf"
    ? plan.leaf
    : { ...plan, plans: plan.plans.map(flattenPlan) };
}

export const readDatasetCandidates = Effect.fnUntraced(function* (
  plan: CandidatePlan<CandidateSetReader>,
  {
    libraryID,
    cap,
    libraryItems,
    sparseRatio,
    capRatio,
  }: {
    libraryID: number;
    cap: number;
    libraryItems: number | undefined;
    sparseRatio: number;
    capRatio: number;
  },
) {
  let scope: SweepScope | undefined;
  const sweep = Effect.gen(function* () {
    if (scope) return scope;
    const libraryRows = libraryItems ?? (yield* readLibraryRowCount(libraryID));
    scope = {
      libraryRows,
      maxItemID: yield* readMaxItemID,
      sparseRatio,
      paperLimit: Math.floor(libraryRows * capRatio) + 1,
    };
    return scope;
  });
  return yield* readCandidatePlan(plan, {
    libraryID,
    cap,
    readLeaf: ({ leaf, ...options }) => leaf({ ...options, sweep }),
  });
});

function sweptPaperChildren(
  leaf: TextSweepCandidateLeaf,
  { readChildren }: CandidateParentRelation,
): CandidateSetReader {
  return Effect.fnUntraced(function* ({ libraryID, limit, sweep }) {
    const scope = yield* sweep;
    const papers = yield* readTextSweep({
      ...scope,
      libraryID,
      leaf,
      limit: Math.min(limit, scope.paperLimit),
    });
    if (typeof papers === "string") return papers;
    const { itemIDs } = yield* readChildren({
      libraryID,
      leaf: { kind: "items", itemIDs: papers },
      budget: Infinity,
      limit,
    });
    return itemIDs;
  });
}

function parentCandidates(
  read: CandidatePageReader,
  parents: readonly CandidateRelation["readParents"][],
  pageBudget: number,
): CandidateSetReader {
  return Effect.fnUntraced(function* ({ libraryID, limit }) {
    const candidates = new Set<number>();
    let afterItemID = 0;
    for (let page = 0; page < pageBudget; page++) {
      const elements = yield* read({
        libraryID,
        limit: SCAN_PAGE_SIZE + 1,
        afterItemID,
      });
      const ids = yield* ancestorCandidates(
        elements.slice(0, SCAN_PAGE_SIZE),
        parents,
        { libraryID, limit },
      );
      for (const id of ids) {
        candidates.add(id);
        if (candidates.size >= limit) return [...candidates];
      }
      if (elements.length <= SCAN_PAGE_SIZE) return [...candidates];
      afterItemID = elements[SCAN_PAGE_SIZE - 1]!;
    }
    return "relation-page-budget-exhausted";
  });
}

const ancestorCandidates = Effect.fnUntraced(function* (
  elements: readonly number[],
  parents: readonly CandidateRelation["readParents"][],
  { libraryID, limit }: { libraryID: number; limit: number },
) {
  const candidates = new Set<number>();
  for (let start = 0; start < elements.length; start += SCAN_PAGE_SIZE) {
    let ids = elements.slice(start, start + SCAN_PAGE_SIZE);
    for (const readParents of parents)
      ids = yield* readParents({ libraryID, itemIDs: ids });
    for (const id of ids) {
      candidates.add(id);
      if (candidates.size >= limit) return [...candidates];
    }
  }
  return [...candidates];
});

function relationSelection(node: Node, dataset: CandidateDataset) {
  let filtered: Node | null = null;
  if (
    node.kind === "binary" &&
    node.right.kind === "literal" &&
    ((node.operator === ">" && node.right.value === 0) ||
      (node.operator === ">=" && node.right.value === 1)) &&
    node.left.kind === "property" &&
    node.left.name === "length"
  )
    filtered = node.left.subject;
  if (
    node.kind === "unary" &&
    node.operator === "!" &&
    node.operand.kind === "method" &&
    node.operand.name === "isEmpty" &&
    node.operand.args.length === 0
  )
    filtered = node.operand.subject;
  if (
    filtered?.kind !== "element" ||
    filtered.name !== "filter" ||
    filtered.subject.kind !== "field"
  )
    return null;
  const relation = dataset.candidateRelations[filtered.subject.name];
  return relation && "readParents" in relation
    ? { relation, expression: filtered.expression }
    : null;
}

function elementPredicate(node: Node, dataset: CandidateDataset): Node {
  const path = valuePath(node);
  const field = path === null ? undefined : dataset.filterField(path);
  if (field?.filterable)
    return { ...node, kind: "field", name: path!, value: field.value };
  const visit = (node: Node) => elementPredicate(node, dataset);
  switch (node.kind) {
    case "field":
    case "custom-field":
    case "formula":
      return { ...node, kind: "binding", name: "outer" };
    case "binary":
      return { ...node, left: visit(node.left), right: visit(node.right) };
    case "unary":
      return { ...node, operand: visit(node.operand) };
    case "method":
      return {
        ...node,
        subject: visit(node.subject),
        args: node.args.map(visit),
      };
    case "element":
      return {
        ...node,
        subject: visit(node.subject),
        args: node.args.map(visit),
      };
    case "property":
      return { ...node, subject: visit(node.subject) };
    case "index":
      return {
        ...node,
        subject: visit(node.subject),
        index: visit(node.index),
      };
    case "list":
      return { ...node, elements: node.elements.map(visit) };
    default:
      return node;
  }
}

function valuePath(node: Node): string | null {
  if (node.kind === "binding" && node.name === "value") return "";
  if (node.kind !== "property") return null;
  const parent = valuePath(node.subject);
  return parent === null ? null : parent ? `${parent}.${node.name}` : node.name;
}
