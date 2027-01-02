import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { SliderRange } from "./model.ts";
import { progressOf } from "./model.ts";
import { Slider } from "./slider.tsx";

const RANGE: SliderRange = { min: 0, max: 100, step: 1 };
const TRACK_PX = 220;
const THUMB_PX = 20;

let changed: number[] = [];
let committed: number[] = [];
let keysOutside: string[] = [];
let value = 25;
let rtl = false;
beforeEach(() => {
  changed = [];
  committed = [];
  keysOutside = [];
  value = 25;
  rtl = false;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      if (this.dataset.testid !== "thumb")
        return new DOMRect(100, 0, TRACK_PX, 44);
      const start = progressOf(value, RANGE) * (TRACK_PX - THUMB_PX);
      const left = rtl ? TRACK_PX - start - THUMB_PX : start;
      return new DOMRect(100 + left, 10, THUMB_PX, 24);
    },
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Width() {
  const [shown, setShown] = useState(value);
  const thumb = useRef<HTMLSpanElement>(null);
  return (
    <div
      style={{ direction: rtl ? "rtl" : "ltr" }}
      onKeyDown={({ key }) => keysOutside.push(key)}
    >
      <Slider
        aria-label="Line width"
        value={shown}
        range={RANGE}
        valueText={`${shown} pt`}
        thumb={thumb}
        onValueChange={(next) => {
          changed.push(next);
          value = next;
          setShown(next);
        }}
        onValueCommitted={(next) => committed.push(next)}
      >
        <span ref={thumb} data-testid="thumb" />
      </Slider>
    </div>
  );
}

const slider = () => screen.getByRole("slider", { name: "Line width" });
const at = (clientX: number, pointerId = 1) => ({ clientX, pointerId });

it("tells its range and its value with the unit", () => {
  render(<Width />);
  const names = ["min", "now", "max", "text"].map(
    (name) => `aria-value${name}`,
  );
  expect(names.map((name) => slider().getAttribute(name))).toEqual([
    "0",
    "25",
    "100",
    "25 pt",
  ]);
});

it("follows the pointer from its place on the thumb, and commits once at the end", () => {
  render(<Width />);
  fireEvent.pointerDown(slider(), at(205));
  expect(changed).toEqual([]);
  expect(slider().hasAttribute("data-dragging")).toBe(true);
  fireEvent.pointerMove(slider(), at(225));
  fireEvent.pointerMove(slider(), at(900, 2));
  fireEvent.pointerMove(slider(), at(900));
  expect([changed, committed]).toEqual([[36, 100], []]);
  fireEvent.pointerUp(slider(), at(900));
  fireEvent.pointerMove(slider(), at(100));
  expect([changed, committed]).toEqual([[36, 100], [100]]);
  expect(slider().hasAttribute("data-dragging")).toBe(false);
});

it("goes to the place of a press beside the thumb", () => {
  render(<Width />);
  fireEvent.pointerDown(slider(), at(270));
  fireEvent.pointerUp(slider(), at(270));
  expect([changed, committed]).toEqual([[64], [64]]);
});

it("commits nothing for a press that moves nothing", () => {
  render(<Width />);
  fireEvent.pointerDown(slider(), at(205));
  fireEvent.pointerUp(slider(), at(205));
  expect([changed, committed]).toEqual([[], []]);
});

it("grows towards the left in a right-to-left text, by pointer and by key", () => {
  rtl = true;
  render(<Width />);
  fireEvent.pointerDown(slider(), at(150));
  fireEvent.pointerUp(slider(), at(150));
  fireEvent.keyDown(slider(), { key: "ArrowLeft" });
  expect(committed).toEqual([64, 65]);
});

it("steps with its own keys, and leaves the others and each key with a modifier to the outside", () => {
  render(<Width />);
  expect(fireEvent.keyDown(slider(), { key: "ArrowUp" })).toBe(false);
  fireEvent.keyDown(slider(), { key: "PageDown" });
  fireEvent.keyDown(slider(), { key: "Escape" });
  fireEvent.keyDown(slider(), { key: "ArrowLeft", altKey: true });
  expect(committed).toEqual([26, 21]);
  expect(keysOutside).toEqual(["Escape", "ArrowLeft"]);
});
