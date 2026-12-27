import type { OpenQuestion, UnsentAnnotation } from "./model.ts";
import { hasQuestion } from "./model.ts";

export const questionOf = (record: UnsentAnnotation): OpenQuestion | null =>
  record.wish.kind !== "deleted-there" && hasQuestion(record)
    ? { kind: "change-vs-change", fields: [] }
    : null;
