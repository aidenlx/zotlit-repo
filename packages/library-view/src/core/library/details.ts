import type { Detent } from "@zotlit/ui/sheet-drag.ts";

export type DetailsChange =
  | { readonly in: "sheet"; readonly detent: Detent }
  | { readonly in: "document"; readonly cardClosed: boolean };

export function detailsChange(
  card: "beside" | "sheet",
  open: boolean,
): DetailsChange {
  return card === "sheet"
    ? { in: "sheet", detent: open ? "half" : "closed" }
    : { in: "document", cardClosed: !open };
}
