export interface SliderRange {
  readonly min: number;
  readonly max: number;
  readonly step: number;
}

export function nearestIn(
  value: number,
  { min, max, step }: SliderRange,
): number {
  return Math.min(max, Math.max(min, Math.round(value / step) * step));
}

const fineAtStart = (progress: number) => progress ** 2;
const undoFineAtStart = (share: number) => Math.sqrt(share);

export const valueAt = (progress: number, range: SliderRange): number =>
  nearestIn(range.min + fineAtStart(progress) * (range.max - range.min), range);

export const progressOf = (value: number, { min, max }: SliderRange): number =>
  undoFineAtStart((value - min) / (max - min));

const PAGE_STEPS = 5;

const STEPS: Partial<Record<string, number>> = {
  ArrowRight: 1,
  ArrowUp: 1,
  ArrowLeft: -1,
  ArrowDown: -1,
  PageUp: PAGE_STEPS,
  PageDown: -PAGE_STEPS,
  Home: -Infinity,
  End: Infinity,
};

export function valueAfterKey(
  key: string,
  at: {
    readonly value: number;
    readonly range: SliderRange;
    readonly direction: "ltr" | "rtl";
  },
): number | null {
  const steps = STEPS[key];
  if (steps === undefined) return null;
  const isTurned =
    at.direction === "rtl" && (key === "ArrowLeft" || key === "ArrowRight");
  const { value, range } = at;
  return nearestIn(value + (isTurned ? -steps : steps) * range.step, range);
}
