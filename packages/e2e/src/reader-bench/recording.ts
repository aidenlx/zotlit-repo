export type Samples = Record<string, readonly number[]>;

export interface PinchRecording {
  readonly frames: readonly number[];
  readonly fingers: readonly (readonly [at: number, count: number])[];
  readonly released: number | null;
  readonly steps: readonly (readonly [at: number, scale: number])[];
  readonly canvases: readonly number[];
  readonly drawnAt: number | null;
}

export interface AuditRecording {
  readonly steps: number;
  readonly layouts: number;
  readonly emptyFrames: number;
  readonly released: number | null;
  /** From the middle of the fingers to the point of the paper that was there at first. */
  readonly offsets: readonly (readonly [at: number, x: number, y: number])[];
}

export interface ScrollRecording {
  readonly frames: readonly number[];
  readonly firstTouch: number | null;
  readonly tops: readonly number[];
  readonly seen: readonly number[];
  readonly empty: readonly number[];
  readonly soft: readonly number[];
  readonly height: number;
}

/** WebKit rounds its clock to 1 ms, so an even frame reads up to 1 ms long. */
const CLOCK_STEP_MS = 1;
const LATE_FRAME_VSYNCS = 1.5;
const LEAST_SCROLL_HEIGHTS = 4;
const VISIBLE_SHARE = 0.01;
const WHOLE_SHARE = 0.95;

export function percentile(values: readonly number[], share: number): number {
  if (values.length === 0) throw new Error("no value to take a percentile of");
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(share * sorted.length) - 1)]!;
}

export function median(values: readonly number[]): number {
  if (values.length === 0) throw new Error("no value to take a median of");
  const sorted = values.toSorted((a, b) => a - b);
  const middle = sorted.length / 2;
  return sorted.length % 2 === 0
    ? (sorted[middle - 1]! + sorted[middle]!) / 2
    : sorted[Math.floor(middle)]!;
}

export const gapsOf = (frames: readonly number[]): number[] =>
  frames.slice(1).map((at, index) => at - frames[index]!);

export function hitchRatio(gaps: readonly number[], hz: number): number {
  const frame = 1000 / hz + CLOCK_STEP_MS;
  const late = gaps.reduce((sum, gap) => sum + Math.max(0, gap - frame), 0);
  return (1000 * late) / gaps.reduce((sum, gap) => sum + gap, 0);
}

export function pinchSamples(
  recording: PinchRecording,
  hz: number,
): Record<string, number> | null {
  const { frames, fingers, released, steps, canvases, drawnAt } = recording;
  const start = fingers.find(([, count]) => count >= 2)?.[0];
  const firstStep = steps[0]?.[0];
  if (start === undefined || released === null || firstStep === undefined)
    return null;
  const during = frames.filter((at) => at >= start && at <= released);
  const gaps = gapsOf(during);
  if (gaps.length === 0) return null;
  const after = gapsOf(
    frames.filter((at) => at >= released && at <= (drawnAt ?? Infinity)),
  );
  const stepFrame = frames.findIndex((at) => at >= firstStep);
  const draws = canvases.filter((at) => at >= start && at <= released).length;
  return {
    frames: gaps.length,
    gapP95: percentile(gaps, 0.95),
    gapP99: percentile(gaps, 0.99),
    gapMax: Math.max(...gaps),
    hitch: hitchRatio(gaps, hz),
    ...(stepFrame > 0 && {
      firstStep: frames[stepFrame]! - frames[stepFrame - 1]!,
    }),
    ...(drawnAt !== null && { drawn: drawnAt - released }),
    ...(after.length > 0 && { afterMax: Math.max(...after) }),
    draws,
    drawPinches: Math.min(1, draws),
  };
}

export function auditSamples(
  recording: AuditRecording,
): Record<string, number> | null {
  const { steps, emptyFrames, released, offsets } = recording;
  if (steps === 0 || released === null) return null;
  // A busy device merges touches, so the number of steps changes from pinch to pinch.
  const layouts = recording.layouts / steps;
  const held = offsets.filter(([at]) => at <= released);
  const [atRelease, last] = [held.at(-1), offsets.at(-1)];
  const counts = {
    layouts,
    emptyFrames,
    emptyPinches: Math.min(1, emptyFrames),
  };
  if (!atRelease || !last) return counts;
  return {
    ...counts,
    drift: Math.max(...held.map(([, x, y]) => Math.hypot(x, y))),
    jump: Math.hypot(last[1] - atRelease[1], last[2] - atRelease[2]),
  };
}

export function scrollSamples(
  recording: ScrollRecording,
): Record<string, number> | null {
  const { frames, firstTouch, tops, seen, empty, soft, height } = recording;
  if (firstTouch === null) return null;
  const from = frames.findIndex((at) => at >= firstTouch);
  const to = tops.findLastIndex(
    (top, index) => index > 0 && top !== tops[index - 1],
  );
  if (from < 0 || to <= from) return null;
  if (Math.abs(tops[to]! - tops[from]!) < LEAST_SCROLL_HEIGHTS * height)
    return null;
  const gaps = gapsOf(frames.slice(from, to + 1));
  const still = [...gapsOf(frames.slice(0, from)), ...gapsOf(frames.slice(to))];
  const vsync = still.length > 0 ? median(still) : undefined;
  const moving = <T>(values: readonly T[]) => values.slice(from, to + 1);
  const sum = (values: readonly number[]) =>
    values.reduce((total, value) => total + value, 0);
  const count = to - from + 1;
  const visible = moving(seen);
  const share = (matches: (value: number, index: number) => boolean) =>
    (100 * moving(empty).filter(matches).length) / count;
  return {
    scrollGap: median(gaps),
    ...(vsync !== undefined && {
      scrollOverVsync:
        (100 * gaps.filter((gap) => gap > LATE_FRAME_VSYNCS * vsync).length) /
        gaps.length,
      vsync,
    }),
    scrollGapP95: percentile(gaps, 0.95),
    scrollGapMax: Math.max(...gaps),
    emptyArea: (100 * sum(moving(empty))) / sum(visible),
    softArea: (100 * sum(moving(soft))) / sum(visible),
    missingFrames: share((value) => value > VISIBLE_SHARE),
    blankFrames: share((value, index) => value > WHOLE_SHARE * visible[index]!),
  };
}

export function collect(
  gestures: readonly (readonly [suffix: string, Record<string, number>])[],
): Samples {
  const grouped: Record<string, number[]> = {};
  for (const [suffix, values] of gestures)
    for (const [metric, value] of Object.entries(values))
      (grouped[metric + suffix] ??= []).push(value);
  return grouped;
}
