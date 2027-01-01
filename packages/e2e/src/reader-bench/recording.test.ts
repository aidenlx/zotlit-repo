import { describe, expect, it } from "vitest";

import { ipad, iphone } from "./__fixtures__/pinches.ts";
import type { ScrollRecording } from "./recording.ts";
import {
  auditSamples,
  hitchRatio,
  pinchSamples,
  scrollSamples,
} from "./recording.ts";

describe("pinchSamples", () => {
  it.each([
    [
      "the iPhone",
      iphone,
      { frames: 37, gapP95: 21, gapMax: 74, firstStep: 74, drawn: 564 },
    ],
    [
      "the iPad",
      ipad,
      { frames: 9, gapP95: 121, gapMax: 121, firstStep: 50, drawn: 621 },
    ],
  ])("gives the numbers of a recorded pinch on %s", (_, recording, numbers) => {
    const samples = Object.entries(pinchSamples(recording, 60)!);
    expect(
      Object.fromEntries(
        samples.map(([metric, value]) => [metric, Math.round(value)]),
      ),
    ).toMatchObject(numbers);
  });

  it("gives nothing for a pinch that did not zoom the page", () => {
    expect(pinchSamples({ ...iphone, steps: [] }, 60)).toBeNull();
  });

  it("counts only the canvases of the time between the fingers down and up", () => {
    const released = iphone.released!;
    expect(
      pinchSamples(
        { ...iphone, canvases: [released - 100, released + 100] },
        60,
      ),
    ).toMatchObject({ draws: 1 });
  });
});

describe("auditSamples", () => {
  it("measures the point between the fingers up to the release, then its jump", () => {
    expect(
      auditSamples({
        steps: 3,
        layouts: 6,
        emptyFrames: 0,
        released: 40,
        offsets: [
          [16, 3, 4],
          [32, 0, 1],
          [48, 0, 21],
        ],
      }),
    ).toMatchObject({ layouts: 2, drift: 5, jump: 20 });
  });
});

describe("hitchRatio", () => {
  it("counts the late part of a frame for each second of the gesture", () => {
    expect(hitchRatio([20, 20, 60], 50)).toBeCloseTo(390, 9);
    expect(hitchRatio([16, 17, 17], 60)).toBe(0);
  });
});

describe("scrollSamples", () => {
  const scroll: ScrollRecording = {
    frames: [0, 16, 32, 48, 64, 80, 96],
    firstTouch: 10,
    tops: [0, 0, 1000, 2000, 3000, 3000, 3000],
    seen: [1, 0.8, 0.8, 0.8, 0.8, 1, 1],
    empty: [0, 0, 0.8, 0.4, 0, 1, 1],
    soft: [0, 0, 0, 0.4, 0, 0, 0],
    height: 500,
  };

  it("measures from the first touch to the last movement", () => {
    expect(scrollSamples(scroll)).toEqual({
      scrollGap: 16,
      scrollOverVsync: 0,
      vsync: 16,
      scrollGapP95: 16,
      scrollGapMax: 16,
      emptyArea: expect.closeTo(37.5, 9) as number,
      softArea: expect.closeTo(12.5, 9) as number,
      missingFrames: 50,
      blankFrames: 25,
    });
  });

  it.each([
    ["at 60 Hz", 17, 40],
    ["at 90 Hz", 11, 80],
  ])(
    "counts the frames over one vsync of the display %s",
    (_, vsync, scrollOverVsync) => {
      const gaps = [
        [vsync, 200, vsync, vsync],
        [17, 24, 33, 100, 16],
        [vsync, 90, vsync, vsync],
      ].flat();
      const frames = gaps.reduce(
        (all, gap) => [...all, all.at(-1)! + gap],
        [0],
      );
      const none = frames.map(() => 0);
      const recording: ScrollRecording = {
        frames,
        firstTouch: frames[4]!,
        tops: frames.map(
          (_at, index) => 1000 * Math.min(5, Math.max(0, index - 4)),
        ),
        seen: frames.map(() => 1),
        empty: none,
        soft: none,
        height: 500,
      };
      expect(scrollSamples(recording)).toMatchObject({
        vsync,
        scrollOverVsync,
      });
    },
  );

  it("gives nothing for strokes that moved the page less than four screens", () => {
    expect(scrollSamples({ ...scroll, height: 1000 })).toBeNull();
  });
});
