import { Effect } from "effect";

import { ItemQueryDatabase, readLibraryRowCount } from "@zotlit/db/item-query";
import { withLogCategory } from "@zotlit/shared/logging";

import {
  countsFirst,
  everyLeafSweeps,
  hasSweep,
  planBound,
} from "./candidate-plan.ts";
import type { CandidateDataset } from "./dataset.ts";
import type { FilterNode } from "./filter-plan.ts";
import type { QuerySources } from "./query-sources.ts";
import type { DatasetCandidatePlan } from "./relation-candidates.ts";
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

const readWithinCap = Effect.fnUntraced(function* (
  plan: DatasetCandidatePlan,
  { dataset, library: { libraryID }, tuning }: CandidatePass,
) {
  const { budgetBytes } = yield* ItemQueryDatabase;
  const budgetCap =
    budgetBytes === undefined ? Infinity : Math.floor(budgetBytes / 512);
  const read = Effect.fnUntraced(function* (
    cap: number,
    libraryItems?: number,
  ) {
    const outcome = yield* readDatasetCandidates(plan, {
      libraryID,
      cap,
      libraryItems,
      sparseRatio: tuning.textSweepSparseRatio,
      capRatio: tuning.capRatio,
    });
    return { outcome, cap };
  });
  let readCap = -1;
  if (!hasSweep(plan)) {
    const bound = planBound(plan);
    if (Number.isFinite(bound) && bound <= budgetCap) return yield* read(bound);
    if (!countsFirst(plan)) {
      readCap = Math.min(tuning.candidateFirstLook, budgetCap);
      const first = yield* read(readCap);
      if (first.outcome !== "candidate-cap-exceeded") return first;
    }
  }
  const readRowCount = everyLeafSweeps(plan)
    ? readLibraryRowCount
    : dataset.readRowCount;
  const capRatio = readRowCount === dataset.readRowCount ? tuning.capRatio : 1;
  const rows = yield* readRowCount(libraryID);
  const cap = Math.min(Math.floor(rows * capRatio), budgetCap);
  return cap > readCap
    ? yield* read(cap, readRowCount === readLibraryRowCount ? rows : undefined)
    : { outcome: "candidate-cap-exceeded" as const, cap };
});

export const runCandidatePass = Effect.fnUntraced(function* (
  pass: CandidatePass,
) {
  const { dataset, filter, library, tuning } = pass;
  const plan = yield* planCandidatePass(pass);
  const { outcome, cap } = plan
    ? yield* readWithinCap(plan, pass)
    : { outcome: null, cap: null };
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
