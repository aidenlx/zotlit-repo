import { expect, it } from "vitest";

import { historyStep } from "./history.ts";

it("records a jump even within one page and leaves restores and stationary presses alone", () => {
  for (const origin of [
    "contents",
    "page",
    "thumbnail",
    "result",
    "link",
    "extension",
  ] as const) {
    expect(historyStep(null, { origin, key: false, time: 0 }, 30)).toBe(
      "record",
    );
    expect(historyStep(null, { origin, key: false, time: 0 }, 0)).toBe("none");
  }
  expect(
    historyStep(null, { origin: "history", key: false, time: 0 }, 300),
  ).toBe("none");
});

it("merges quick keyboard choices in one list until a pause, pointer press or change of list", () => {
  const first = { origin: "contents", key: true, time: 100 } as const;
  expect(historyStep(null, first, 20)).toBe("record");
  expect(historyStep(first, { ...first, time: 350 }, 20)).toBe("merge");
  expect(historyStep(first, { ...first, time: 2100 }, 20)).toBe("record");
  expect(historyStep(first, { ...first, key: false }, 20)).toBe("record");
  expect(historyStep(first, { ...first, origin: "thumbnail" }, 20)).toBe(
    "record",
  );
});
