import { Effect } from "effect";

import { ItemQueryDatabase } from "@zotlit/db/item-query";
import { withLogCategory } from "@zotlit/shared/logging";

import { hasSweep, planBound } from "./candidate-plan.ts";
import type { CandidateDataset } from "./dataset.ts";
import type { FilterNode } from "./filter-plan.ts";
import type { QuerySources } from "./query-sources.ts";
import {
  planDatasetCandidates,
  readDatasetCandidates,
} from "./relation-candidates.ts";
import type { TargetLibrary } from "./request.ts";
import type { Tuning } from "./tuning.ts";

export const runCandidatePass = Effect.fnUntraced(function* ({
  dataset,
  filter,
  maxItemID,
  sources,
  library,
  tuning,
}: {
  dataset: CandidateDataset;
  filter: FilterNode<never> | undefined;
  maxItemID?: number;
  sources: Pick<QuerySources, "candidateContext">;
  library: TargetLibrary;
  tuning: Tuning;
}) {
  const plan =
    filter && !tuning.forceScan
      ? planDatasetCandidates(filter, sources, {
          dataset,
          library,
          relationPageBudget: tuning.relationPageBudget,
        })
      : null;
  const budgetBytes = plan ? (yield* ItemQueryDatabase).budgetBytes : 0;
  const budgetCap =
    budgetBytes === undefined ? Infinity : Math.floor(budgetBytes / 512);
  const bound = plan && !hasSweep(plan) ? planBound(plan) : Infinity;
  const counted =
    plan !== null && (!Number.isFinite(bound) || bound > budgetCap);
  const libraryRows = counted
    ? yield* dataset.readRowCount(library.libraryID)
    : 0;
  const cap = !plan
    ? null
    : counted
      ? Math.min(Math.floor(libraryRows * tuning.capRatio), budgetCap)
      : bound;
  const outcome = plan
    ? yield* readDatasetCandidates(plan, {
        libraryID: library.libraryID,
        cap: cap!,
        libraryRows,
        maxItemID,
        sparseRatio: tuning.textSweepSparseRatio,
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
