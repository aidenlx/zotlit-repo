import { Context } from "effect";

import { HYDRATE_CHUNK_SIZE, SCAN_PAGE_SIZE } from "@zotlit/db/item-query";

import type { ValueLimits } from "./value-limits.ts";
import { VALUE_LIMITS } from "./value-limits.ts";

export interface Tuning {
  readonly valueLimits: ValueLimits;
  readonly capRatio: number;
  readonly candidateFirstLook: number;
  readonly textSweepSparseRatio: number;
  readonly relationPageBudget: number;
  readonly scanPageSize: number;
  readonly hydrateChunkSize: number;
  readonly mergeStepSize: number;
  readonly forceScan: boolean;
  readonly searchReadsBelow: number;
  readonly searchSetPapers: number;
  readonly newestPapersPerMatch: number;
  readonly newestPapersMax: number;
  readonly newestPapersFirstLook: number;
}

export const PRODUCTION_TUNING: Tuning = {
  valueLimits: VALUE_LIMITS,
  capRatio: 0.25,
  candidateFirstLook: 500,
  textSweepSparseRatio: 8,
  relationPageBudget: 8,
  scanPageSize: SCAN_PAGE_SIZE,
  hydrateChunkSize: HYDRATE_CHUNK_SIZE,
  mergeStepSize: 500,
  forceScan: false,
  searchReadsBelow: 25,
  searchSetPapers: 1000,
  newestPapersPerMatch: 32,
  newestPapersMax: 10_000,
  newestPapersFirstLook: 0.1,
};

export const ItemQueryTuning = Context.Reference<Tuning>(
  "@zotlit/item-query/ItemQueryTuning",
  { defaultValue: () => PRODUCTION_TUNING },
);
