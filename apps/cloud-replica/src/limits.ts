export const BUDGET_BYTES = 64 * 1024 * 1024;
export const HELD_LIMIT_BYTES = BUDGET_BYTES / 8;
export const SPILL_BYTES = BUDGET_BYTES / 4;
export const CACHE_BYTES = BUDGET_BYTES / 2;
export const SYNC_CACHE_BYTES = BUDGET_BYTES / 16;
export const REQUEST_LIMIT_MS = 30_000;
