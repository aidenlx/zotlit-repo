import { Effect } from "effect";

import {
  ItemQueryDatabase,
  readTextSweepWindow,
  TEXT_SWEEP_WINDOW_SIZE,
} from "@zotlit/db/item-query";
import type { TextSweepCandidateLeaf } from "@zotlit/db/item-query";
import { workerMemoryBudgetBytes } from "@zotlit/shared/worker-memory";

import type { CandidateFallback, CandidateSources } from "./candidate-plan.ts";
import { isStoredStringField } from "./fields.ts";
import type { FilterNode } from "./filter-plan.ts";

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
  return pattern === "%" || new TextEncoder().encode(pattern).length > 50_000
    ? null
    : pattern;
}

export function lowerTextSweep(
  node: FilterNode<never>,
  { vocabulary }: CandidateSources,
): TextSweepCandidateLeaf | null {
  if (
    !vocabulary ||
    node.kind !== "method" ||
    (node.name !== "contains" && node.name !== "icontains") ||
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
  return pattern === null
    ? null
    : {
        kind: "text-sweep",
        fieldIDs: vocabulary.fieldIDsOf(node.subject.name),
        pattern,
      };
}

export interface SweepScope {
  readonly maxItemID: number;
  readonly libraryRows: number;
  readonly sparseRatio: number;
}

interface SweepRequest extends SweepScope {
  readonly libraryID: number;
  readonly leaf: TextSweepCandidateLeaf;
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

export const readTextSweep = Effect.fnUntraced(function* (
  request: SweepRequest,
) {
  const { libraryRevision, budgetBytes } = yield* ItemQueryDatabase;
  if (!libraryRevision) return yield* scan(request);
  const revision = libraryRevision(request.libraryID);
  const { fieldIDs, pattern } = request.leaf;
  const key = JSON.stringify([
    fieldIDs,
    pattern,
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

const scan = Effect.fnUntraced(function* ({
  libraryID,
  leaf,
  limit,
  maxItemID,
  libraryRows,
  sparseRatio,
}: SweepRequest) {
  if (maxItemID > sparseRatio * libraryRows)
    return "sparse-library" satisfies CandidateFallback;
  const windows = Math.ceil(maxItemID / TEXT_SWEEP_WINDOW_SIZE);
  const candidates: number[] = [];
  for (let window = 0; window < windows; window++) {
    const ids = yield* readTextSweepWindow({
      libraryID,
      leaf,
      afterItemID: window * TEXT_SWEEP_WINDOW_SIZE,
      limit: limit - candidates.length,
    });
    candidates.push(...ids);
    if (
      candidates.length >= limit ||
      (window >= 4 && (candidates.length * windows) / (window + 1) > limit - 1)
    )
      return "candidate-cap-exceeded" satisfies CandidateFallback;
  }
  return candidates;
});
