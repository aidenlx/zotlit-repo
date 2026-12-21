import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { ComponentProps, FocusEvent as ReactFocusEvent } from "react";
import { useState } from "react";
import { afterEach, expect, it } from "vitest";

import { TagsInput } from "./tags-input.tsx";

let values: string[] = [];
afterEach(() => {
  cleanup();
  values = [];
});

function Tags({
  initial = [],
  commitKeys,
  onKeyDown,
  onBlur,
  onChange,
}: {
  initial?: string[];
  onChange: (next: string[]) => void;
  commitKeys?: readonly string[];
} & Pick<ComponentProps<typeof TagsInput.Input>, "onKeyDown" | "onBlur">) {
  const [names, setNames] = useState(initial);
  return (
    <>
      <TagsInput.Root
        value={names}
        onValueChange={(next) => {
          setNames(next);
          onChange(next);
        }}
        commitKeys={commitKeys}
        className="root"
      >
        {names.map((name, index) => (
          <TagsInput.Item
            key={index}
            value={name}
            index={index}
            className="item"
          >
            <TagsInput.ItemText className="text" />
            <TagsInput.ItemRemove
              className="remove"
              aria-label={`Remove ${name} ${index}`}
            />
          </TagsInput.Item>
        ))}
        <TagsInput.Input
          className="input"
          aria-label="Tag"
          onKeyDown={onKeyDown}
          onBlur={onBlur}
        />
      </TagsInput.Root>
    </>
  );
}

const input = () => screen.getByLabelText<HTMLInputElement>("Tag");
const names = () => values;

function renderTags(props: Omit<ComponentProps<typeof Tags>, "onChange"> = {}) {
  values = props.initial ?? [];
  return render(
    <Tags
      {...props}
      onChange={(next) => {
        values = next;
      }}
    />,
  );
}

function type(text: string, key?: string) {
  fireEvent.input(input(), { target: { value: text } });
  if (key) fireEvent.keyDown(input(), { key });
}

it("adds the trimmed text on Enter and clears the input", () => {
  renderTags({ initial: ["Read"] });
  type("  Methods ", "Enter");
  expect(names()).toEqual(["Read", "Methods"]);
  expect(input().value).toBe("");
});

it("keeps a comma as text unless it is a commit key", () => {
  renderTags();
  type("Smith, J.", ",");
  expect(names()).toEqual([]);
  fireEvent.keyDown(input(), { key: "Enter" });
  expect(names()).toEqual(["Smith, J."]);
});

it("adds on a configured comma", () => {
  renderTags({ commitKeys: ["Enter", ","] });
  type("Read", ",");
  type("Later", "Enter");
  expect(names()).toEqual(["Read", "Later"]);
});

it("ignores an exact duplicate and keeps names that differ only in case", () => {
  renderTags({ initial: ["Read"] });
  type("Read", "Enter");
  expect(names()).toEqual(["Read"]);
  expect(input().value).toBe("");
  type("read", "Enter");
  expect(names()).toEqual(["Read", "read"]);
});

it("removes the last value on Backspace in an empty input only", () => {
  renderTags({ initial: ["Read", "Later"] });
  type("x", "Backspace");
  expect(names()).toEqual(["Read", "Later"]);
  type("", "Backspace");
  expect(names()).toEqual(["Read"]);
});

it("adds pending text on blur", () => {
  renderTags({ initial: ["Read"] });
  act(() => input().focus());
  type("Later");
  act(() => input().blur());
  expect(names()).toEqual(["Read", "Later"]);
});

it("removes only its own chip when names repeat", () => {
  renderTags({ initial: ["Read", "Later", "Read"] });
  fireEvent.click(screen.getByRole("button", { name: "Remove Read 2" }));
  expect(names()).toEqual(["Read", "Later"]);
});

it("cancels the pointer press on a remove button, so the input keeps focus", () => {
  renderTags({ initial: ["Read", "Later"] });
  const later = screen.getByRole("button", { name: "Remove Later 1" });
  expect(fireEvent.mouseDown(later)).toBe(false);
  fireEvent.click(later);
  expect(names()).toEqual(["Read"]);
});

it("skips its key and blur rules when a consumer handler prevents the default", () => {
  renderTags({
    initial: ["Read"],
    onKeyDown: (event) => event.preventDefault(),
    onBlur: (event) => event.preventDefault(),
  });
  act(() => input().focus());
  type("Later", "Enter");
  type("", "Backspace");
  type("Later");
  fireEvent.focusOut(input());
  expect(names()).toEqual(["Read"]);
  expect(input().value).toBe("Later");
});

it("preserves the blur event's inherited preventDefault after dispatch", () => {
  const native = new FocusEvent("focusout", { bubbles: true });
  let delivered: ReactFocusEvent<HTMLInputElement> | undefined;
  renderTags({
    onBlur: (event) => {
      delivered = event;
      event.preventDefault();
    },
  });

  act(() => input().dispatchEvent(native));

  expect(delivered?.nativeEvent).toBe(native);
  expect(native.defaultPrevented).toBe(false);
  expect(Object.hasOwn(native, "preventDefault")).toBe(false);
  expect(Object.hasOwn(delivered!, "preventDefault")).toBe(false);
});

it("preserves an own native preventDefault when the blur handler throws", () => {
  const native = new FocusEvent("focusout", { bubbles: true });
  const original = native.preventDefault.bind(native);
  native.preventDefault = original;
  const failure = new Error("Blur handler failed");
  const errors: unknown[] = [];
  const onError = (event: ErrorEvent) => {
    errors.push(event.error);
    event.preventDefault();
  };
  let delivered: ReactFocusEvent<HTMLInputElement> | undefined;
  renderTags({
    onBlur: (event) => {
      delivered = event;
      throw failure;
    },
  });

  window.addEventListener("error", onError);
  try {
    act(() => input().dispatchEvent(native));
  } catch (error) {
    errors.push(error);
  } finally {
    window.removeEventListener("error", onError);
  }

  expect(errors).toEqual([failure]);
  expect(delivered?.nativeEvent).toBe(native);
  expect(Object.getOwnPropertyDescriptor(native, "preventDefault")?.value).toBe(
    original,
  );
  expect(Object.hasOwn(delivered!, "preventDefault")).toBe(
    Object.is(delivered, native),
  );
});
