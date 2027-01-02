import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { Swatches } from "./swatches.tsx";

import { HIGHLIGHTED } from "#/states.ts";

const COLORS = [
  { value: "#ffd400", name: "Yellow" },
  { value: "#ff6666", name: "Red" },
  { value: "#5fb236", name: "Green" },
];
const WIDTH = 40;

let picked: string[] = [];
beforeEach(() => {
  picked = [];
  // happy-dom has no layout.
  vi.spyOn(
    HTMLButtonElement.prototype,
    "getBoundingClientRect",
  ).mockImplementation(function (this: HTMLButtonElement) {
    const at = [...this.parentElement!.children].indexOf(this);
    return new DOMRect(at * WIDTH, 0, WIDTH, WIDTH);
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Row(props: { readonly dir?: "ltr" | "rtl" }) {
  const [value, setValue] = useState("#ff6666");
  return (
    <div dir={props.dir} style={{ direction: props.dir }}>
      <Swatches
        aria-label="Color"
        colors={COLORS}
        value={value}
        onPick={(next) => {
          picked.push(next);
          setValue(next);
        }}
      />
    </div>
  );
}

const row = () => screen.getByRole("radiogroup", { name: "Color" });
const swatch = (name: string) => screen.getByRole("radio", { name });
const pointed = () =>
  COLORS.filter(({ name }) => swatch(name).hasAttribute(HIGHLIGHTED)).map(
    ({ name }) => name,
  );
const at = (index: number, clientY = 10) => ({
  pointerId: 1,
  clientX: index * WIDTH + 10,
  clientY,
});

it("picks the color of a press once", () => {
  render(<Row />);
  fireEvent.pointerDown(swatch("Green"), at(2));
  fireEvent.pointerUp(swatch("Green"), at(2));
  expect(picked).toEqual([]);
  fireEvent.click(swatch("Green"), { detail: 1 });
  expect(picked).toEqual(["#5fb236"]);
  expect(swatch("Green").getAttribute("aria-checked")).toBe("true");
});

it("points at the color under a finger that slides, and the lift picks it", () => {
  render(<Row />);
  fireEvent.pointerDown(swatch("Yellow"), at(0));
  fireEvent.pointerMove(row(), at(1));
  fireEvent.pointerMove(row(), at(2));
  expect(pointed()).toEqual(["Green"]);
  fireEvent.pointerUp(row(), at(2));
  fireEvent.click(swatch("Green"), { detail: 1 });
  expect(picked).toEqual(["#5fb236"]);
  expect(pointed()).toEqual([]);
});

it.each([
  ["a lift outside", "pointerUp"],
  ["a cancelled press", "pointerCancel"],
] as const)("picks nothing after %s", (_, end) => {
  render(<Row />);
  fireEvent.pointerDown(swatch("Yellow"), at(0));
  fireEvent.pointerMove(row(), at(1, 90));
  fireEvent[end](row(), at(1, 90));
  expect(picked).toEqual([]);
});

it("moves the focus with the arrows, and a key picks", () => {
  render(<Row />);
  const stops = () =>
    COLORS.filter(({ name }) => swatch(name).tabIndex === 0).map(
      ({ name }) => name,
    );
  expect(stops()).toEqual(["Red"]);
  swatch("Red").focus();
  fireEvent.keyDown(swatch("Red"), { key: "ArrowRight" });
  fireEvent.keyDown(swatch("Green"), { key: "ArrowRight" });
  expect(document.activeElement).toBe(swatch("Yellow"));
  expect(picked).toEqual([]);
  fireEvent.click(swatch("Yellow"), { detail: 0 });
  expect(picked).toEqual(["#ffd400"]);
});

it("turns the arrows in a right-to-left layout", () => {
  render(<Row dir="rtl" />);
  swatch("Red").focus();
  fireEvent.keyDown(swatch("Red"), { key: "ArrowRight" });
  expect(document.activeElement).toBe(swatch("Yellow"));
});
