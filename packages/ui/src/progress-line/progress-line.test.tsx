import {
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { Orientation } from "./model.ts";
import { ProgressLine } from "./progress-line.tsx";

let seen: (number | string)[] = [];
beforeEach(() => {
  seen = [];
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      return this.dataset.testid === "thumb"
        ? new DOMRect(0, 110, 12, 50)
        : new DOMRect(10, 10, 400, 450);
    },
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Line(props: { readonly orientation: Orientation }) {
  const thumb = useRef<HTMLSpanElement>(null);
  const vertical = props.orientation === "vertical";
  return (
    <div onKeyDown={({ key }) => seen.push(`outside ${key}`)}>
      <ProgressLine
        aria-label="Page"
        orientation={props.orientation}
        value={3}
        max={9}
        valueText="iii, Methods"
        {...(vertical && { thumb })}
        onSlide={(progress, gesture) => seen.push(gesture, progress)}
        onStep={(step) => seen.push(step)}
        onHeldChange={(held) => seen.push(held ? "held" : "let go")}
      >
        <span ref={thumb} data-testid="thumb" />
      </ProgressLine>
    </div>
  );
}

const line = () => screen.getByRole("slider", { name: "Page" });
const at = (clientX: number, clientY: number, pointerId = 1) => ({
  clientX,
  clientY,
  pointerId,
});

it("tells the page of the paper as its value", () => {
  render(<Line orientation="horizontal" />);
  const names = [
    "aria-orientation",
    "aria-valuemin",
    "aria-valuenow",
    "aria-valuemax",
    "aria-valuetext",
  ];
  expect(names.map((name) => line().getAttribute(name))).toEqual([
    "horizontal",
    "1",
    "3",
    "9",
    "iii, Methods",
  ]);
});

it("steps with its own keys, and leaves the others and each key with a modifier to the outside", () => {
  render(<Line orientation="vertical" />);
  expect(fireEvent.keyDown(line(), { key: "PageDown" })).toBe(false);
  fireEvent.keyDown(line(), { key: "Home" });
  fireEvent.keyDown(line(), { key: "Escape" });
  fireEvent.keyDown(line(), { key: "ArrowLeft", altKey: true });
  expect(seen).toEqual([
    "next",
    "first",
    "outside Escape",
    "outside ArrowLeft",
  ]);
});

it("slides an upright line from the press on, and keeps the pointer at its place on the thumb", () => {
  render(<Line orientation="vertical" />);
  fireEvent.pointerMove(line(), at(16, 300));
  fireEvent.pointerDown(line(), at(16, 120));
  expect(line().hasAttribute("data-dragging")).toBe(true);
  fireEvent.pointerMove(line(), at(16, 220));
  fireEvent.pointerMove(line(), at(16, 9000, 2));
  fireEvent.pointerUp(line(), at(16, 9000));
  fireEvent.pointerMove(line(), at(16, 300));
  expect(seen).toEqual(["held", "slide", 0.25, "slide", 0.5, "let go"]);
  expect(line().hasAttribute("data-dragging")).toBe(false);
});

it("pulls a flat line only after a few pixels along it, and takes a tap for the place under the finger", () => {
  render(<Line orientation="horizontal" />);
  fireEvent.pointerDown(line(), at(110, 20));
  fireEvent.pointerMove(line(), at(115, 20));
  fireEvent.pointerMove(line(), at(120, 90));
  expect(seen).toEqual([]);
  fireEvent.pointerMove(line(), at(210, 20));
  fireEvent.pointerUp(line(), at(210, 20));
  expect(seen).toEqual(["held", "slide", 0.5, "let go"]);

  seen = [];
  fireEvent.pointerDown(line(), at(310, 20));
  fireEvent.pointerUp(line(), at(310, 20));
  expect(seen).toEqual([]);
  fireEvent.click(line(), at(310, 20));
  expect(seen).toEqual(["tap", 0.75]);
});

it("goes nowhere for a press that the system takes", () => {
  render(<Line orientation="horizontal" />);
  fireEvent.pointerDown(line(), at(310, 20));
  fireEvent.pointerCancel(line(), at(310, 20));
  expect(seen).toEqual([]);
});

it("takes no swipe away from a flat line for a tap, also when the finger comes back", () => {
  render(<Line orientation="horizontal" />);
  fireEvent.pointerDown(line(), at(310, 20));
  fireEvent.pointerMove(line(), at(310, 12));
  fireEvent.pointerUp(line(), at(310, 12));
  fireEvent.click(line(), at(310, 12));
  expect(seen).toEqual(["tap", 0.75]);

  seen = [];
  for (const lift of [-280, 20]) {
    fireEvent.pointerDown(line(), at(310, 20));
    fireEvent.pointerMove(line(), at(312, -280));
    fireEvent.pointerMove(line(), at(310, lift));
    fireEvent.pointerUp(line(), at(310, lift));
    fireEvent.click(line(), at(310, lift));
  }
  expect(seen).toEqual([]);
});

it("leaves another button of the mouse alone", () => {
  render(<Line orientation="vertical" />);
  const press = createEvent.pointerDown(line(), { ...at(16, 120), button: 2 });
  fireEvent(line(), press);
  expect(press.defaultPrevented).toBe(false);
  expect(seen).toEqual([]);
});
