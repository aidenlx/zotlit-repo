import type {
  ServerCopy,
  Unit,
  UnitChange,
  UnitChanges,
  UnitFields,
  UnitValue,
} from "./model.ts";
import { isTag, mapChanges, valueOf } from "./model.ts";

export function rebased(
  changes: UnitChanges,
  item: ServerCopy,
  unanswered: UnitFields,
): UnitChanges {
  return mapChanges(changes, (unit, change) => {
    const now = valueOf(item.fields, unit);
    const ours = unit in unanswered && now === valueOf(unanswered, unit);
    return rebasedChange(unit, ours ? { ...change, seen: now } : change, now);
  });
}

/** `null`: Zotero already has the value. */
export function rebasedChange(
  unit: Unit,
  { seen, to }: Pick<UnitChange, "seen" | "to">,
  now: UnitValue,
): UnitChange | null {
  if (now === to) return null;
  return now === seen || isTag(unit)
    ? { seen: now, to }
    : { seen, to, theirs: { value: now } };
}
