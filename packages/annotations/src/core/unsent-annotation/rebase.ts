import type {
  ServerCopy,
  UnitChange,
  UnitChanges,
  UnitFields,
} from "./model.ts";
import { isTag, mapChanges, valueOf } from "./model.ts";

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
    return ours || isTag(unit)
      ? { seen: now, to }
      : { seen, to, theirs: { value: now } };
  });
}
