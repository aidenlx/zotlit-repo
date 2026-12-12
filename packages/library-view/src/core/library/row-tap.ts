export type RowTap = "row" | "pdf-mark";

export type RowTapAnswer = "select" | "select-and-show-card" | "open-pdf";

export interface RowTapPlace {
  readonly touch: boolean;
  readonly cardClosed: boolean;
}

export function answerRowTap(
  tap: RowTap,
  { touch, cardClosed }: RowTapPlace,
): RowTapAnswer {
  if (!touch) return "select";
  if (tap === "pdf-mark") return "open-pdf";
  return cardClosed ? "select-and-show-card" : "select";
}
