export const BUDGET_BYTES = 64 * 1024 * 1024;
export const HELD_LIMIT_BYTES = BUDGET_BYTES / 8;
export const SPILL_BYTES = BUDGET_BYTES / 4;
export const CACHE_BYTES = BUDGET_BYTES / 2;
export const SYNC_CACHE_BYTES = BUDGET_BYTES / 16;
export const REQUEST_LIMIT_MS = 30_000;

/** Durable Objects docs, Platform, Limits, "Wall time limits by invocation type": alarm handlers have 15 minutes of wall time. */
export const ALARM_WALL_MS = 15 * 60_000;
/** `limits.cpuMs` of the engine Worker of ZotLit Cloud (`apps/replica/cloudflare.config.ts`): the most that the Durable Objects docs allow ("CPU per request: 30 seconds (default) / configurable to 5 minutes"). Each alarm is an invocation with this limit. A Worker cannot read its own CPU time. */
export const INVOCATION_CPU_MS = 300_000;
/** CPU of a first sync on Cloudflare against local workerd, measured in December 2026: 3.4 to 6.5 times. */
export const CLOUDFLARE_CPU_FACTOR = 6.5;
/** Local CPU of a first sync for each request to Zotero at 226,000 items, the largest size measured: 486 s for 10,102 requests. */
export const LOCAL_CPU_MS_PER_REQUEST = 48;
/** Local CPU of a first sync for each row that the row store reads or writes: at most 65 µs in a slice of more than 100,000 rows, at 56,500 items. */
export const LOCAL_CPU_MS_PER_ROW = 0.065;

/** `getOutputGateTimeout` in `src/workerd/io/limit-enforcer.h` of workerd. A write holds the output gate of the object until a return to the event loop waits for its confirm; a gate that holds longer resets the object with "Durable Object storage operation exceeded timeout which caused object to be reset". On Cloudflare in December 2026, one run for each case: 40.3 s of work after a write reset the object, and the same work with no write did not; `await ctx.storage.sync()` after each 3.5 s of work kept 31.6 s of work with writes from a reset, and `setImmediate`, the yield of Effect, did not; 73.4 MB in one transaction confirmed in 0.7 s. */
export const OUTPUT_GATE_TIMEOUT_MS = 30_000;
/** The slowest Cloudflare host to plan for, against the local workerd of December 2026: a first sync took 3.4 to 6.5 times the local CPU, and one object up to 10 times. */
export const SLOW_HOST_FACTOR = 10;
/** Local CPU for each row that the row store reads or writes, in the longest stretches with no wait for the confirm, at 56,500 items: 58 µs in a tag sync, 64 µs in a first sync, 87 µs in a first sync under a load average of 14 to 18. */
export const LOCAL_CPU_MS_PER_CONFIRM_ROW = 0.087;

const CONFIRM_SHARE_OF_GATE = 1 / 3;

export const ROWS_PER_CONFIRM = Math.floor(
  (OUTPUT_GATE_TIMEOUT_MS * CONFIRM_SHARE_OF_GATE) /
    (SLOW_HOST_FACTOR * LOCAL_CPU_MS_PER_CONFIRM_ROW),
);

const SLICE_SHARE_OF_CPU = 1 / 4;
const SLICE_SHARE_OF_WALL = 1 / 3;

/** A slice admits no new work after a bound; the work in flight then ends. Measured locally at 56,500 items: up to 191,937 rows in a slice (8 % over `rows`), and a slice can end up to one `REQUEST_LIMIT_MS` after `wallMs`. */
export const SLICES = {
  requests: Math.floor(
    (INVOCATION_CPU_MS * SLICE_SHARE_OF_CPU) /
      (LOCAL_CPU_MS_PER_REQUEST * CLOUDFLARE_CPU_FACTOR),
  ),
  rows: Math.floor(
    (INVOCATION_CPU_MS * SLICE_SHARE_OF_CPU) /
      (LOCAL_CPU_MS_PER_ROW * CLOUDFLARE_CPU_FACTOR),
  ),
  wallMs: ALARM_WALL_MS * SLICE_SHARE_OF_WALL,
  slicesWithoutProgress: 3,
} as const;
