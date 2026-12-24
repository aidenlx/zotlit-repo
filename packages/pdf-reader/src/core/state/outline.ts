import type { OutlineNode } from "#/core/chrome/model.ts";
import type { OfferedOutlineItem } from "#/core/types.ts";

export interface OutlineSources {
  readonly file: "loading" | readonly OutlineNode[] | null;
  readonly offered: readonly OutlineNode[] | null;
}

export type ShownOutline =
  | { readonly kind: "loading" | "none" }
  | {
      readonly kind: "file" | "offered";
      readonly items: readonly OutlineNode[];
    };

export const unreadOutline: OutlineSources = { file: "loading", offered: null };

export function shownOutline({ file, offered }: OutlineSources): ShownOutline {
  if (file === "loading") return { kind: "loading" };
  if (file !== null && file.length > 0) return { kind: "file", items: file };
  if (offered !== null && offered.length > 0)
    return { kind: "offered", items: offered };
  return { kind: "none" };
}

export function offeredNodes(
  items: readonly OfferedOutlineItem[],
): OutlineNode[] {
  return items.map(({ title, pageIndex, top, items: children }) => ({
    title,
    bold: false,
    italic: false,
    // A link keeps whole numbers and drops the fraction, so round up to keep the line in view.
    dest:
      top === null
        ? [pageIndex, { name: "XYZ" }, null, null, null]
        : [pageIndex, { name: "XYZ" }, 0, Math.ceil(top), null],
    url: null,
    action: null,
    items: offeredNodes(children),
  }));
}
