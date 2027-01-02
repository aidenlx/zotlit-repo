import { ChangeSet } from "@codemirror/state";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { citationRanges } from "./decorate.ts";
import { citationPreview } from "./preview.ts";

import { scanNote } from "#worker/citation-index/scan-note.ts";

const text = "See [@doe2024, p. 4].";
const groups = citationRanges(text, scanNote(text).citations);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it("waits for 500 ms of quiet after the last edit", () => {
  const render = vi.fn();
  const first = citationPreview({ cursor: 12, win: globalThis }, vi.fn());
  first.parsed(groups, render);
  vi.advanceTimersByTime(220);
  first[Symbol.dispose]();
  using next = citationPreview({ cursor: 13, win: globalThis }, vi.fn());
  next.parsed(groups, render);
  vi.advanceTimersByTime(499);
  expect(render).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(render).toHaveBeenCalledTimes(1);
});

it("formats once on exit even when the scan arrives after the cursor leaves", () => {
  const render = vi.fn();
  using preview = citationPreview({ cursor: 12, win: globalThis }, vi.fn());
  preview.move(0);
  preview.parsed(groups, render);
  expect(render).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(500);
  expect(render).toHaveBeenCalledTimes(1);
});

it("formats a pasted group immediately but waits for a paste inside an existing group", () => {
  const render = vi.fn();
  using part = citationPreview(
    {
      cursor: 19,
      win: globalThis,
      paste: ChangeSet.of({ from: 18, insert: "4" }, text.length - 1),
    },
    vi.fn(),
  );
  part.parsed(groups, render);
  expect(render).not.toHaveBeenCalled();
  using whole = citationPreview(
    {
      cursor: 0,
      win: globalThis,
      paste: ChangeSet.of({ from: 0, insert: text }, 0),
    },
    vi.fn(),
  );
  whole.parsed(groups, render);
  expect(render).toHaveBeenCalledTimes(1);
});
