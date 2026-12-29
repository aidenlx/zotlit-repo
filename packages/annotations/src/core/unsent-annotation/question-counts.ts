import type { SenderState } from "./delivery.ts";
import { asksForAccess, statusOf, wordOf } from "./delivery.ts";
import type { Target, UnsentAnnotation } from "./model.ts";
import { clashingUnits } from "./model.ts";

export interface QuestionCounts {
  readonly total: number;
  /** By annotation key, with no entry for an annotation that asks nothing. */
  readonly byAnnotation: ReadonlyMap<string, number>;
}

function ownQuestionsIn(record: UnsentAnnotation, sender: SenderState): number {
  const status = statusOf(record, wordOf(sender, record));
  if (!status || status.kind === "waiting" || asksForAccess(status)) return 0;
  const { wish } = record;
  return status.kind === "question" && wish.kind === "save"
    ? clashingUnits(wish.changes).length
    : 1;
}

export function questionCountsOf(
  pdf: { readonly target: Target | null; readonly attachmentKey: string },
  records: readonly UnsentAnnotation[],
  sender: SenderState,
): QuestionCounts {
  const byAnnotation = new Map<string, number>();
  let total = 0;
  for (const record of records) {
    if (record.target !== pdf.target) continue;
    if (record.attachmentKey !== pdf.attachmentKey) continue;
    const count = ownQuestionsIn(record, sender);
    if (count === 0) continue;
    byAnnotation.set(record.key, count);
    total += count;
  }
  return { total, byAnnotation };
}
