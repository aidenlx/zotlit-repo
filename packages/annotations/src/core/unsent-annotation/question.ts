import { markOf } from "./mark.ts";
import type {
  OpenQuestion,
  QuestionField,
  UnitFields,
  UnitValue,
  UnsentAnnotation,
} from "./model.ts";
import { mapChanges, unitsOf, valueOf, wantedFields } from "./model.ts";

const VALUE_OF: Record<QuestionField, (fields: UnitFields) => UnitValue> = {
  comment: (fields) => valueOf(fields, "comment"),
  color: (fields) => valueOf(fields, "color"),
  position: (fields) => markOf(fields).position,
  text: (fields) => markOf(fields).text,
};

export const QUESTION_FIELDS = Object.keys(VALUE_OF) as QuestionField[];

const differing = (ours: UnitFields, theirs: UnitFields): QuestionField[] =>
  QUESTION_FIELDS.filter(
    (field) => VALUE_OF[field](ours) !== VALUE_OF[field](theirs),
  );

/** A mark that Zotero deleted has its own status, so it gives `null`. */
export function questionOf({ wish }: UnsentAnnotation): OpenQuestion | null {
  if (wish.kind === "delete") {
    const { saw, theirs, changes } = wish;
    if (!theirs) return null;
    const fromUser = unitsOf(changes).filter(
      (unit) => valueOf(theirs, unit) === changes[unit]!.seen,
    );
    const before = Object.fromEntries(
      fromUser.map((unit) => [unit, valueOf(theirs, unit)]),
    );
    return {
      kind: "delete-vs-change",
      fields: differing({ ...saw, ...before }, theirs),
    };
  }
  if (wish.kind !== "save") return null;
  const asked = mapChanges(wish.changes, (_unit, change) =>
    change.theirs ? change : null,
  );
  const units = unitsOf(asked);
  if (units.length === 0) return null;
  const theirs = Object.fromEntries(
    units.map((unit) => [unit, asked[unit]!.theirs!.value]),
  );
  return {
    kind: "change-vs-change",
    fields: differing(wantedFields(asked), theirs),
  };
}
