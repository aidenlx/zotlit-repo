import type { Unit, UnsentAnnotation } from "#core/unsent-annotation/model.ts";
import type {
  UnsentKind,
  UnsentStatus,
} from "#obsidian/annotation-repository/core/model.ts";
import type { WriteConflict } from "#obsidian/annotation-repository/write.ts";

import { markOf, positionOf } from "./units.ts";
import { refusalOf } from "./unsent-annotations.ts";

import {
  copyOf,
  hasQuestion,
  nextStep,
  unitsOf,
} from "#core/unsent-annotation/model.ts";
import { writablePosition } from "#obsidian/annotation-repository/write.ts";

export interface Question {
  /** `null`: the question is about the whole annotation. */
  readonly unit: Unit | null;
  readonly conflict: WriteConflict;
}

export function nextQuestionOf(
  { wish }: UnsentAnnotation,
  contentType: string,
): Question | null {
  if (wish.kind === "delete")
    return wish.theirs
      ? {
          unit: null,
          conflict: { write: "delete", attempted: null, fresh: null },
        }
      : null;
  if (wish.kind !== "save") return null;
  for (const unit of unitsOf(wish.changes)) {
    const { to, theirs } = wish.changes[unit]!;
    if (!theirs) continue;
    if (unit === "color" || unit === "comment")
      return {
        unit,
        conflict: { write: unit, attempted: to, fresh: theirs.value },
      };
    if (unit === "mark")
      return {
        unit,
        conflict: markConflict(
          { mark: to },
          { mark: theirs.value },
          contentType,
        ),
      };
  }
  return null;
}

function markConflict(
  attempted: Parameters<typeof markOf>[0],
  now: Parameters<typeof markOf>[0],
  contentType: string,
): WriteConflict {
  const mine = markOf(attempted);
  const fresh = markOf(now);
  const position = writablePosition(positionOf(mine, contentType));
  if (mine.position === fresh.position || !position)
    return {
      write: "text",
      attempted: mine.text || null,
      fresh: fresh.text || null,
    };
  return {
    write: "geometry",
    attempted: { position, sortIndex: mine.sortIndex, text: mine.text },
    input: "pointer",
    fresh: {
      position: positionOf(fresh, contentType),
      text: fresh.text || null,
    },
  };
}

export function unsentStatus(record: UnsentAnnotation): UnsentStatus | null {
  const status = unsentKind(record);
  return status && { ...status, onlyCopy: copyOf(record) === null };
}

function unsentKind(record: UnsentAnnotation): UnsentKind | null {
  const { wish } = record;
  if (wish.kind === "deleted-there") return { kind: "deleted-in-zotero" };
  if (hasQuestion(record)) return { kind: "question" };
  const refusal = refusalOf(record);
  if (refusal)
    return {
      kind: "refused",
      refusal,
      wish: wish.kind === "delete" ? "delete" : "save",
    };
  return nextStep(record) === null ? null : { kind: "waiting" };
}
