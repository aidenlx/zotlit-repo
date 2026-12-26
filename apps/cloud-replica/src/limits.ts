import { workLimitFor } from "@zotlit/item-query";

export const BUDGET_BYTES = 64 * 1024 * 1024;
export const HELD_LIMIT_BYTES = BUDGET_BYTES / 8;
export const WIPE_STEP_BYTES = BUDGET_BYTES / 8;
export const SPILL_BYTES = BUDGET_BYTES / 4;
export const CACHE_BYTES = BUDGET_BYTES / 2;
export const SYNC_CACHE_BYTES = BUDGET_BYTES / 16;
export const REQUEST_LIMIT_MS = 30_000;
/** The most bytes of one part of a PDF record after its inflate. A part has 32 pages: at most 196 KB in the 30 records of papers and books of December 2026. */
export const PDF_PART_BYTES = BUDGET_BYTES / 16;
/** The most bytes of all parts of one PDF record as it is stored: 289 KB for the longest of those 30, a book of 398 pages. */
export const PDF_TEXT_BYTES = BUDGET_BYTES / 4;

/** Durable Objects docs, Platform, Limits, "Wall time limits by invocation type": alarm handlers have 15 minutes of wall time. */
export const ALARM_WALL_MS = 15 * 60_000;
/** `limits.cpuMs` of the engine Worker of ZotLit Cloud (`apps/replica/cloudflare.config.ts`): the most that the Durable Objects docs allow ("CPU per request: 30 seconds (default) / configurable to 5 minutes"). Each alarm and each call is an invocation with this limit. A Worker cannot read its own CPU time. On Cloudflare in December 2026, a call past it failed with "Durable Object exceeded its CPU time limit and was reset": the object lost its memory, so a running sync ends `failed`, and kept its storage and its alarm. */
export const INVOCATION_CPU_MS = 300_000;
/** CPU of a first sync on Cloudflare against local workerd, measured in December 2026: 3.4 to 6.5 times. A later sync took up to 9.2 times, and the last commit of a sync of a tag 5.5 to 7.9 times. */
export const CLOUDFLARE_CPU_FACTOR = 6.5;
/** `ENGINE_TIME_LIMITS.query` of `packages/cloud-copy/src/engine.ts` of ZotLit Cloud: the wall time that the MCP server and the api wait for the answer of a query. */
export const ENGINE_QUERY_LIMIT_MS = 30_000;
/**
 * The wall time after which ZotLit Cloud calls `cancel` for a query, and the time that the refusal of a stopped query names. The object reads no clock for it: on Cloudflare in December 2026 the clock of the object moved only by the length of each wait for a timer, 390 ms in a query of 1.0 to 1.5 s, and a timer set at the start of a query did not fire during it. The rest of `ENGINE_QUERY_LIMIT_MS` is for the statements before the next pause and the answer: one statement took 0.76 to 1.45 s in local workerd at 113,000 Items, so up to 9.4 s on Cloudflare at `CLOUDFLARE_CPU_FACTOR`.
 */
export const QUERY_TIME_LIMIT_MS = 20_000;
export const QUERY_PAUSE_STATEMENTS = 8;
export const QUERY_READ_SHARE = 1 / 4;
export const QUERY_CANCEL_MS = 500;
export const QUERY_WORK_LIMIT = workLimitFor(
  QUERY_CANCEL_MS / CLOUDFLARE_CPU_FACTOR,
);
export const INVOCATION_WORK_LIMIT = workLimitFor(
  (INVOCATION_CPU_MS * (1 - QUERY_READ_SHARE)) / CLOUDFLARE_CPU_FACTOR,
);
/** Local CPU of a first sync for each request to Zotero at 226,000 items, the largest size measured: 486 s for 10,102 requests. */
export const LOCAL_CPU_MS_PER_REQUEST = 48;
/** Local CPU of a first sync for each row that the row store reads or writes: at most 65 µs in a slice of more than 100,000 rows, at 56,500 items. */
export const LOCAL_CPU_MS_PER_ROW = 0.065;

/** `getOutputGateTimeout` in `src/workerd/io/limit-enforcer.h` of workerd: the wall time that a write can hold the output gate of the object. The gate holds until a return to the event loop waits for the confirm of the write; when it holds longer, Cloudflare resets the object with "Durable Object storage operation exceeded timeout which caused object to be reset". On Cloudflare in December 2026, one run for each case: 40.3 s of wall time after a write reset the object, and 36.1 s with no write did not; `await ctx.storage.sync()` after each 3.5 s of work kept 31.6 s of work with writes from a reset, and `setImmediate`, the yield of Effect, did not. The wall time of a sync there was 1.15 to 1.55 times its CPU. */
export const OUTPUT_GATE_TIMEOUT_MS = 30_000;

export const ALARM_LOST_AFTER_MS = 60_000;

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

/** The bound of one slice of the index of PDF pages, in rows of the storage. `SLICES.rows` would give the first slice about 260 s on Cloudflare, because the index is small then and more pages fit in its rows. In December 2026 a slice of 40,000 rows took at most 61.8 s there, with a page cache of 4 MiB. With `CACHE_BYTES` a page costs fewer rows: in local workerd the largest slice then took 1.49 times the CPU at 40,000 rows, and 1.13 times at this bound, which is about 70 s on Cloudflare. */
export const INDEX_SLICE_ROWS = 30_000;

/** The most pages of one PDF record. The index holds all pages of one PDF in memory. In local workerd in December 2026, beside 5,000 indexed PDFs, the object had at most 105.5 MiB live at this bound with page searches and library queries one after the other, and 119 MiB with both without a pause, which alone gave 103.5 MiB. Cloudflare resets an object near 128 MB: a run on staging there sets the final number. */
export const MAX_INDEXED_PAGES = 1000;
