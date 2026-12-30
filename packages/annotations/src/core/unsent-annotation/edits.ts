import { markOf } from "./mark.ts";
import type { UnitValue, UnsentAnnotation } from "./model.ts";
import { copyOf, inTrash, isTag, tagNameOf, unitsOf } from "./model.ts";

export type Edit =
  | { readonly kind: "deleted" | "restored" | "whole-annotation" | "position" }
  | { readonly kind: "comment" | "text" | "color"; readonly to: UnitValue }
  | {
      readonly kind: "tags-added" | "tags-removed";
      readonly names: readonly string[];
    };

export function editsOf(record: UnsentAnnotation): readonly Edit[] {
  const { wish } = record;
  if (wish.kind === "absent") return [];
  if (wish.kind === "delete") return [{ kind: "deleted" }];

  const { changes } = wish;
  const edits: Edit[] = [];
  const isWhole = copyOf(record) === null;
  if (isWhole) edits.push({ kind: "whole-annotation" });
  if (wish.kind === "save" && inTrash(record)) edits.push({ kind: "restored" });

  const { comment, color, mark } = changes;
  if (comment) edits.push({ kind: "comment", to: comment.to });
  const tags = Map.groupBy(unitsOf(changes).filter(isTag), (unit) =>
    changes[unit]!.to === null ? "tags-removed" : "tags-added",
  );
  for (const kind of ["tags-added", "tags-removed"] as const) {
    const names = tags.get(kind)?.map(tagNameOf);
    if (names) edits.push({ kind, names });
  }
  if (isWhole) return edits;

  if (color) edits.push({ kind: "color", to: color.to });
  if (mark) {
    const seen = markOf({ mark: mark.seen });
    const to = markOf({ mark: mark.to });
    if (to.text !== seen.text)
      edits.push({ kind: "text", to: to.text || null });
    if (to.position !== seen.position) edits.push({ kind: "position" });
  }
  return edits;
}
