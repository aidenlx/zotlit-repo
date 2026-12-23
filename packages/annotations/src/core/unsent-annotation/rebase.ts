import type {
  ServerCopy,
  UnitChange,
  UnitChanges,
  UnitFields,
} from "./model.ts";
import { mapChanges, unitsOf, valueOf } from "./model.ts";

export function wholeAnnotation(fields: UnitFields): UnitChanges {
  return Object.fromEntries(
    unitsOf(fields).flatMap((unit) => {
      const to = valueOf(fields, unit);
      return to === null ? [] : [[unit, { seen: null, to }]];
    }),
  );
}

export function rebased(
  changes: UnitChanges,
  item: ServerCopy,
  unanswered: UnitFields,
): UnitChanges {
  return mapChanges(changes, (unit, { seen, to }): UnitChange | null => {
    const now = valueOf(item.fields, unit);
    if (now === to) return null;
    const ours =
      now === seen || (unit in unanswered && now === valueOf(unanswered, unit));
    return ours ? { seen: now, to } : { seen, to, theirs: { value: now } };
  });
}
