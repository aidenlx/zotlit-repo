import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it } from "vitest";

import { SplitHandle } from "./split-handle.tsx";

let changed: number[] = [];
let committed: number[] = [];
let keysOutside: string[] = [];
beforeEach(() => {
  changed = [];
  committed = [];
  keysOutside = [];
});
afterEach(cleanup);

function Panel() {
  const [value, setValue] = useState(200);
  return (
    <div onKeyDown={(event) => keysOutside.push(event.key)}>
      <SplitHandle
        aria-label="Resize"
        value={value}
        min={140}
        step={16}
        measure={() => ({ zeroX: 30, max: 380 })}
        onValueChange={(next) => {
          changed.push(next);
          setValue(next);
        }}
        onValueCommitted={(next) => {
          committed.push(next);
          setValue(next);
        }}
      />
    </div>
  );
}

function handle() {
  return screen.getByRole("separator", { name: "Resize" });
}

const range = () =>
  ["aria-valuemin", "aria-valuenow", "aria-valuemax"].map((name) =>
    handle().getAttribute(name),
  );

it("tells its range, with the maximum from the time that it has the focus", () => {
  render(<Panel />);
  expect(handle().getAttribute("aria-orientation")).toBe("vertical");
  expect(range()).toEqual(["140", "200", null]);
  act(() => handle().focus());
  expect(range()).toEqual(["140", "200", "380"]);
});

it("commits the value of its own key and lets no other listener have that key", () => {
  render(<Panel />);
  expect(fireEvent.keyDown(handle(), { key: "ArrowRight" })).toBe(false);
  fireEvent.keyDown(handle(), { key: "End" });
  expect(fireEvent.keyDown(handle(), { key: "Escape" })).toBe(true);
  expect(committed).toEqual([216, 380]);
  expect(range()).toEqual(["140", "380", "380"]);
  expect(keysOutside).toEqual(["Escape"]);
});

it.each(["pointerUp", "pointerCancel"] as const)(
  "follows the pointer from the press and commits the last value once on %s",
  (end) => {
    render(<Panel />);
    fireEvent.pointerMove(handle(), { clientX: 300 });
    fireEvent.pointerDown(handle(), { pointerId: 1, clientX: 230 });
    fireEvent.pointerMove(handle(), { clientX: 300 });
    fireEvent.pointerMove(handle(), { clientX: 900 });
    expect([changed, committed]).toEqual([[270, 380], []]);
    fireEvent[end](handle(), { clientX: 310 });
    fireEvent.pointerMove(handle(), { clientX: 310 });
    expect([changed, committed]).toEqual([[270, 380], [380]]);
  },
);

it("commits nothing for a press with no move", () => {
  render(<Panel />);
  fireEvent.pointerDown(handle(), { pointerId: 1, clientX: 230 });
  fireEvent.pointerUp(handle(), { clientX: 230 });
  expect(committed).toEqual([]);
});
