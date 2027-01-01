interface Measure {
  readonly label: string;
  readonly unit: string;
  readonly better: "lower" | "higher";
  readonly floor: number;
  readonly target?: string;
  /** It must not happen at all, so one case counts and a median would hide it. */
  readonly event?: true;
}

export type Metric = Measure &
  (
    | { readonly shownOnly?: never; readonly hasTrialBand?: never }
    | { readonly shownOnly: true; readonly hasTrialBand?: true }
  );

type Direction = readonly [suffix: string, label: string];

const each = (
  directions: readonly Direction[],
  metrics: Record<string, Metric>,
): Record<string, Metric> =>
  Object.fromEntries(
    directions.flatMap(([suffix, direction]) =>
      Object.entries(metrics).map(([id, metric]) => [
        id + suffix,
        { ...metric, label: `${direction}: ${metric.label}` },
      ]),
    ),
  );

const ms = { unit: "ms", better: "lower" } as const;
const percent = { unit: "%", better: "lower", floor: 2 } as const;
const event = { unit: "", better: "lower", target: "0", event: true } as const;
const megabytes = { unit: "MB", better: "lower" } as const;

export const METRICS: Record<string, Metric> = {
  ...each(
    [
      ["Out", "pinch out"],
      ["In", "pinch in"],
    ],
    {
      frames: { label: "frames drawn", unit: "", better: "higher", floor: 1 },
      gapP95: { label: "95 % of frame gaps", ...ms, floor: 2 },
      gapP99: { label: "99 % of frame gaps", ...ms, floor: 2, shownOnly: true },
      gapMax: { label: "longest frame gap", ...ms, floor: 2, shownOnly: true },
      hitch: {
        label: "hitch ratio",
        unit: "ms/s",
        better: "lower",
        floor: 5,
        target: "under 5",
      },
      firstStep: { label: "frame of the first zoom step", ...ms, floor: 3 },
      drawn: { label: "last finger up to all pages drawn", ...ms, floor: 15 },
      afterMax: {
        label: "longest frame after the release",
        ...ms,
        floor: 5,
        shownOnly: true,
      },
      draws: { label: "canvases drawn in the pinches", ...event, floor: 0.2 },
      drawPinches: {
        label: "pinches with a canvas drawn",
        ...event,
        floor: 0.2,
      },
      layouts: {
        label: "forced layouts for each zoom step",
        unit: "",
        better: "lower",
        floor: 0.2,
        target: "0",
      },
      emptyFrames: {
        label: "frames with an empty area",
        ...event,
        floor: 0.2,
      },
      emptyPinches: {
        label: "pinches with an empty area",
        ...event,
        floor: 0.2,
      },
      drift: {
        label: "movement of the point between the fingers",
        unit: "px",
        better: "lower",
        floor: 0.5,
        target: "up to 1",
      },
      jump: {
        label: "movement of that point at the release",
        unit: "px",
        better: "lower",
        floor: 0.5,
        target: "up to 1",
      },
    },
  ),
  ...each(
    [
      ["Down", "scroll down"],
      ["Up", "scroll up"],
    ],
    {
      scrollGap: { label: "median frame gap", ...ms, floor: 2 },
      scrollOverVsync: {
        label: "frames over one vsync",
        ...percent,
        shownOnly: true,
        hasTrialBand: true,
      },
      vsync: {
        label: "one vsync, the median frame gap while the page is still",
        ...ms,
        floor: 1,
        shownOnly: true,
      },
      scrollGapP95: { label: "95 % of frame gaps", ...ms, floor: 5 },
      scrollGapMax: {
        label: "longest frame gap",
        ...ms,
        floor: 5,
        shownOnly: true,
      },
      emptyArea: { label: "empty share of the visible area", ...percent },
      softArea: { label: "share at a lower scale", ...percent },
      missingFrames: { label: "frames with a page not drawn", ...percent },
      blankFrames: { label: "blank frames", ...percent },
    },
  ),
  takeover: {
    label: "pinches that work 150 ms after a flick",
    unit: "%",
    better: "higher",
    floor: 20,
    shownOnly: true,
  },
  openMs: {
    label: "open at the last position, to all pages drawn",
    ...ms,
    floor: 25,
  },
  canvasOpen: { label: "canvases after open", ...megabytes, floor: 1 },
  canvasZoomed: {
    label: "canvases after the zoom cycles",
    ...megabytes,
    floor: 1,
  },
  pageOpen: { label: "page process after open", ...megabytes, floor: 25 },
  pageZoomed: {
    label: "page process after the zoom cycles",
    ...megabytes,
    floor: 40,
  },
  pageRested: {
    label: "page process after 60 s of rest",
    ...megabytes,
    floor: 25,
    target: "the value after open",
  },
  pagePeak: { label: "page process, highest sample", ...megabytes, floor: 60 },
  helperOpen: {
    label: "GPU process (Android: app) after open",
    ...megabytes,
    floor: 15,
  },
  helperZoomed: {
    label: "GPU process (Android: app) after the zoom cycles",
    ...megabytes,
    floor: 40,
  },
  helperRested: {
    label: "GPU process (Android: app) after 60 s of rest",
    ...megabytes,
    floor: 25,
  },
  helperPeak: {
    label: "GPU process (Android: app), highest sample",
    ...megabytes,
    floor: 60,
    shownOnly: true,
  },
  gpuRestarts: {
    label: "new GPU processes",
    ...event,
    floor: 0,
    shownOnly: true,
  },
};
