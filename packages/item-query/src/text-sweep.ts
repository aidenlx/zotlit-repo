import { Effect } from "effect";

import {
  ITEM_ID_WINDOW_SIZE,
  ItemQueryDatabase,
  readTextSweepWindow,
} from "@zotlit/db/item-query";
import { workerMemoryBudgetBytes } from "@zotlit/shared/worker-memory";

import type { CandidateFallback, CandidateSources } from "./candidate-plan.ts";
import type { CandidatePageReader } from "./dataset.ts";
import { isStoredStringField } from "./fields.ts";
import type { FilterNode } from "./filter-plan.ts";

/** A read of the whole Library in windows of Item IDs. */
export interface LibrarySweep {
  readonly kind: "text" | "creators";
  /** Two sweeps of one kind with one key read the same items. */
  readonly key: readonly unknown[];
  readonly readWindow: (
    page: Required<Parameters<CandidatePageReader>[0]>,
  ) => ReturnType<CandidatePageReader>;
}

export function textSweepPattern(text: string): string | null {
  let pattern = "%";
  for (const c of text.toLowerCase()) {
    const keep =
      c <= "\u007f"
        ? c !== "i" && c !== "k" && c !== "%" && c !== "_"
        : c !== "\u0307" && c.toLowerCase() === c && c.toUpperCase() === c;
    if (keep) pattern += c;
    else if (!pattern.endsWith("%")) pattern += "%";
  }
  if (!pattern.endsWith("%")) pattern += "%";
  return pattern === "%" ? null : pattern;
}

export function lowerTextSweep(
  node: FilterNode<never>,
  { vocabulary }: CandidateSources,
): LibrarySweep | null {
  if (
    !vocabulary ||
    node.kind !== "method" ||
    node.name !== "contains" ||
    node.subject.kind !== "field" ||
    !isStoredStringField(node.subject.name) ||
    node.subject.name === "abstractNote" ||
    node.subject.name === "extra" ||
    node.args.length !== 1 ||
    node.args[0]?.kind !== "literal" ||
    typeof node.args[0].value !== "string"
  )
    return null;
  const pattern = textSweepPattern(node.args[0].value);
  if (pattern === null) return null;
  const fieldIDs = vocabulary.fieldIDsOf(node.subject.name);
  const leaf = { kind: "text-sweep", fieldIDs, pattern } as const;
  return {
    kind: "text",
    key: [fieldIDs, pattern],
    readWindow: (page) => readTextSweepWindow({ ...page, leaf }),
  };
}

export interface SweepScope {
  readonly maxItemID: number;
  readonly libraryRows: number;
  readonly sparseRatio: number;
  readonly paperLimit: number;
}

interface SweepRequest extends SweepScope {
  readonly libraryID: number;
  readonly sweep: LibrarySweep;
  readonly limit: number;
}

let cachedBytes = 0;
const lastSweep = new Map<
  object,
  {
    key: string;
    bytes: number;
    fallbackMaxItemID: number | undefined;
    answer: number[] | CandidateFallback;
  }
>();

export const readLibrarySweep = Effect.fnUntraced(function* (
  request: SweepRequest,
) {
  const { libraryRevision, budgetBytes } = yield* ItemQueryDatabase;
  if (!libraryRevision) return yield* scan(request);
  const revision = libraryRevision(request.libraryID);
  const key = JSON.stringify([
    request.sweep.kind,
    request.sweep.key,
    request.limit,
    request.libraryRows,
    request.sparseRatio,
  ]);
  const previous = lastSweep.get(revision);
  if (
    previous?.key === key &&
    (previous.fallbackMaxItemID === undefined ||
      previous.fallbackMaxItemID === request.maxItemID)
  )
    return previous.answer;
  const answer = yield* scan(request);
  const bytes =
    256 + key.length * 2 + (Array.isArray(answer) ? answer.length * 16 : 64);
  const limit = Math.floor((budgetBytes ?? workerMemoryBudgetBytes()) / 32);
  const replaced = lastSweep.get(revision);
  if (replaced) {
    lastSweep.delete(revision);
    cachedBytes -= replaced.bytes;
  }
  if (bytes <= limit) {
    for (const [old, entry] of lastSweep) {
      if (cachedBytes + bytes <= limit) break;
      lastSweep.delete(old);
      cachedBytes -= entry.bytes;
    }
    lastSweep.set(revision, {
      key,
      bytes,
      answer,
      fallbackMaxItemID:
        typeof answer === "string" ? request.maxItemID : undefined,
    });
    cachedBytes += bytes;
  }
  return answer;
});

const SAMPLE_WINDOWS = 5;

function sampleFirst(windows: number): number[] {
  const step = Math.ceil(windows / SAMPLE_WINDOWS);
  return Array.from({ length: windows }, (_, window) => window).toSorted(
    (a, b) => (a % step) - (b % step),
  );
}

const scan = Effect.fnUntraced(function* ({
  libraryID,
  sweep,
  limit,
  maxItemID,
  libraryRows,
  sparseRatio,
}: SweepRequest) {
  if (maxItemID > sparseRatio * libraryRows)
    return "sparse-library" satisfies CandidateFallback;
  const windows = Math.ceil(maxItemID / ITEM_ID_WINDOW_SIZE);
  const candidates: number[] = [];
  for (const [index, window] of sampleFirst(windows).entries()) {
    const ids = yield* sweep.readWindow({
      libraryID,
      afterItemID: window * ITEM_ID_WINDOW_SIZE,
      limit: limit - candidates.length,
    });
    candidates.push(...ids);
    if (
      candidates.length >= limit ||
      (index + 1 >= SAMPLE_WINDOWS &&
        (candidates.length * windows) / (index + 1) > limit - 1)
    )
      return "candidate-cap-exceeded" satisfies CandidateFallback;
  }
  return candidates;
});
