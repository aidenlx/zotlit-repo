export function clampSplit(
  value: number,
  { min, max }: { readonly min: number; readonly max: number },
): number {
  return Math.round(Math.max(min, Math.min(max, value)));
}

export function unclampedSplitAfterKey(
  key: string,
  {
    value,
    step,
    direction,
  }: {
    readonly value: number;
    readonly step: number;
    readonly direction: "ltr" | "rtl";
  },
): number | null {
  const [grow, shrink] =
    direction === "rtl"
      ? ["ArrowLeft", "ArrowRight"]
      : ["ArrowRight", "ArrowLeft"];
  switch (key) {
    case grow:
      return value + step;
    case shrink:
      return value - step;
    case "Home":
      return Number.NEGATIVE_INFINITY;
    case "End":
      return Number.POSITIVE_INFINITY;
    default:
      return null;
  }
}
