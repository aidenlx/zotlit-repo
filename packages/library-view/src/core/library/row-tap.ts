export type RowTap = "row" | "pdf-mark";

export type RowTapAnswer = "select" | "select-and-show-card" | "open-pdf";

export interface RowTapPlace {
  readonly touch: boolean;
  readonly card: "beside" | "sheet";
  readonly cardClosed: boolean;
}

export function answerRowTap(
  tap: RowTap,
  { touch, card, cardClosed }: RowTapPlace,
): RowTapAnswer {
  if (!touch) return "select";
  if (tap === "pdf-mark") return "open-pdf";
  return card === "sheet" && cardClosed ? "select-and-show-card" : "select";
}
