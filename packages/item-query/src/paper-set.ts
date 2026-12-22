import { Effect } from "effect";

import type {
  ItemQueryDatabase,
  ItemQueryReaderError,
} from "@zotlit/db/item-query";
import {
  readCandidateSet,
  readTaggedPapers,
  SCAN_PAGE_SIZE,
} from "@zotlit/db/item-query";

import type {
  CandidateFallback,
  CandidatePlan,
  CandidateSources,
} from "./candidate-plan.ts";
import {
  allOf,
  lowerItemCandidate,
  planCandidates,
  readCandidatePlan,
  stringLiteral,
} from "./candidate-plan.ts";
import type { CandidateDataset } from "./dataset.ts";
import type { FilterNode } from "./filter-plan.ts";
import type { QuerySources } from "./query-sources.ts";
import type { TargetLibrary } from "./request.ts";
import type { HitCondition } from "./search.ts";
import { ItemQuerySearch } from "./search.ts";
import { ItemQueryTuning } from "./tuning.ts";

type Node = FilterNode<never>;

type PaperLeaf = (page: {
  readonly libraryID: number;
  readonly limit: number;
}) => Effect.Effect<
  number[] | CandidateFallback,
  ItemQueryReaderError,
  ItemQueryDatabase
>;

function creatorNames(node: Node): string[] | null {
  if (
    node.kind !== "method" ||
    node.name !== "named" ||
    node.subject.kind !== "field" ||
    node.subject.name !== "creators"
  )
    return null;
  const names = node.args.map(stringLiteral);
  return names.every((name) => name !== null) ? names : null;
}

const namedLeaf =
  (names: readonly string[]): PaperLeaf =>
  ({ libraryID }) =>
    Effect.gen(function* () {
      const port = yield* ItemQuerySearch;
      const papers = port && (yield* port.namedPapers({ libraryID, names }));
      return papers === null ? "names-not-found" : [...papers];
    });

const taggedLeaf =
  (name: string, budget: number): PaperLeaf =>
  ({ libraryID }) =>
    Effect.map(
      readTaggedPapers({ libraryID, name, budget }),
      (papers) => papers ?? "relation-page-budget-exhausted",
    );

function planPapers(
  sources: CandidateSources,
  {
    dataset,
    filter,
    hit,
    tagBudget,
  }: {
    readonly dataset: Pick<CandidateDataset, "paperCondition">;
    readonly filter: Node | undefined;
    readonly hit: HitCondition | null;
    readonly tagBudget: number;
  },
): CandidatePlan<PaperLeaf> | null {
  const lowerLeaf = (node: Node): PaperLeaf | null => {
    const paper = dataset.paperCondition(node);
    if (paper === null) return null;
    const names = creatorNames(paper);
    if (names) return namedLeaf(names);
    const leaf = lowerItemCandidate(paper, sources);
    return leaf && ((page) => readCandidateSet({ ...page, leaf }));
  };
  return allOf([
    filter ? planCandidates(filter, sources, lowerLeaf) : null,
    ...(hit?.tags ?? []).map((names): CandidatePlan<PaperLeaf> => ({
      kind: "any",
      plans: names.map((name) => ({
        kind: "leaf",
        leaf: taggedLeaf(name, tagBudget),
      })),
    })),
  ]);
}

/** The papers that a search can stay within, or null when its conditions name no set of at most searchSetPapers papers. The set can have papers without a row, because the filter and the hit condition still run on each hit. */
export const readPaperSet = Effect.fnUntraced(function* (
  dataset: Pick<CandidateDataset, "paperCondition">,
  {
    filter,
    hit,
    libraries,
    sources,
  }: {
    readonly filter: Node | undefined;
    readonly hit: HitCondition | null;
    readonly libraries: readonly TargetLibrary[];
    readonly sources: Pick<QuerySources, "candidateContext">;
  },
) {
  const { forceScan, relationPageBudget, searchSetPapers } =
    yield* ItemQueryTuning;
  if (forceScan) return null;
  const papers = new Set<number>();
  for (const library of libraries) {
    const plan = planPapers(sources.candidateContext(library), {
      dataset,
      filter,
      hit,
      tagBudget: relationPageBudget * SCAN_PAGE_SIZE,
    });
    if (plan === null) return null;
    const found = yield* readCandidatePlan(plan, {
      libraryID: library.libraryID,
      cap: searchSetPapers - papers.size,
      readLeaf: ({ leaf, ...page }) => leaf(page),
    });
    if (typeof found === "string") return null;
    for (const paper of found) papers.add(paper);
  }
  return [...papers];
});
