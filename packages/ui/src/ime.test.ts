import { describe, expect, it } from "vitest";

import { composing, unlessComposing } from "./ime.ts";

const key = (isComposing: boolean, keyCode: number) =>
  ({ isComposing, keyCode }) as KeyboardEvent;

describe("composing", () => {
  it("leaves a key to the input method while it composes", () => {
    expect(composing(key(true, 13))).toBe(true);
  });

  it("leaves the keystroke Chromium reports as 229 to the input method", () => {
    expect(composing(key(false, 229))).toBe(true);
  });

  it("hands a plain key to the field", () => {
    expect(composing(key(false, 13))).toBe(false);
  });

  it("reads a React event through its native one", () => {
    expect(composing({ nativeEvent: key(true, 27) })).toBe(true);
  });
});

describe("unlessComposing", () => {
  it("hands the handler only the keys the input method leaves", () => {
    const heard: number[] = [];
    const handler = unlessComposing((event: KeyboardEvent) =>
      heard.push(event.keyCode),
    );
    handler(key(true, 27));
    handler(key(false, 229));
    handler(key(false, 27));
    expect(heard).toEqual([27]);
  });
});
