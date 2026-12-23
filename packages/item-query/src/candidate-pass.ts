import { Effect } from "effect";

import { ItemQueryDatabase, readLibraryRowCount } from "@zotlit/db/item-query";
import { withLogCategory } from "@zotlit/shared/logging";

import { everyLeafSweeps, hasSweep, planBound } from "./candidate-plan.ts";
import type { CandidateDataset } from "./dataset.ts";
import type { FilterNode } from "./filter-plan.ts";
import type { QuerySources } from "./query-sources.ts";
import {
  planDatasetCandidates,
  readDatasetCandidates,
} from "./relation-candidates.ts";
import type { TargetLibrary } from "./request.ts";
import { ItemQuerySearch } from "./search.ts";
import type { Tuning } from "./tuning.ts";

interface CandidatePass {
  readonly dataset: CandidateDataset;
  readonly filter: FilterNode<never> | undefined;
  readonly sources: Pick<QuerySources, "candidateContext">;
  readonly library: TargetLibrary;
  readonly tuning: Tuning;
}

export const planCandidatePass = Effect.fnUntraced(function* ({
  dataset,
  filter,
  sources,
  library,
  tuning,
}: CandidatePass) {
  return filter && !tuning.forceScan
    ? planDatasetCandidates(filter, sources, {
        dataset,
        library,
        relationPageBudget: tuning.relationPageBudget,
        readsNames: (yield* ItemQuerySearch) !== null,
      })
    : null;
});

export const runCandidatePass = Effect.fnUntraced(function* (
  pass: CandidatePass,
) {
  const { dataset, filter, library, tuning } = pass;
  const plan = yield* planCandidatePass(pass);
  const budgetBytes = plan ? (yield* ItemQueryDatabase).budgetBytes : 0;
  const budgetCap =
    budgetBytes === undefined ? Infinity : Math.floor(budgetBytes / 512);
  const bound = plan && !hasSweep(plan) ? planBound(plan) : Infinity;
  const counted =
    plan !== null && (!Number.isFinite(bound) || bound > budgetCap);
  const readRowCount =
    plan && everyLeafSweeps(plan) ? readLibraryRowCount : dataset.readRowCount;
  const capRatio = readRowCount === dataset.readRowCount ? tuning.capRatio : 1;
  const libraryRows = counted ? yield* readRowCount(library.libraryID) : 0;
  const cap = !plan
    ? null
    : counted
      ? Math.min(Math.floor(libraryRows * capRatio), budgetCap)
      : bound;
  const outcome = plan
    ? yield* readDatasetCandidates(plan, {
        libraryID: library.libraryID,
        cap: cap!,
        libraryItems:
          readRowCount === readLibraryRowCount ? libraryRows : undefined,
        sparseRatio: tuning.textSweepSparseRatio,
        capRatio: tuning.capRatio,
      })
    : null;
  const candidates = typeof outcome === "string" ? null : outcome;
  yield* Effect.logDebug(
    "ZotLit Query uses {plan} for {dataset} in Library {libraryID}",
  ).pipe(
    Effect.annotateLogs({
      dataset: dataset.id,
      libraryID: library.libraryID,
      groupID: library.groupID,
      plan: candidates === null ? "scan" : "candidates",
      candidateCount: candidates?.size ?? null,
      candidateCap: cap,
      reason:
        candidates !== null
          ? null
          : !filter
            ? "no-filter"
            : tuning.forceScan
              ? "forced-scan"
              : plan
                ? outcome
                : "unsupported-filter",
    }),
    withLogCategory("zotlit", "item-query"),
  );
  return candidates;
});
