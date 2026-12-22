// @vitest-environment happy-dom

import { beforeEach, expect, it, vi } from "vitest";

import { readTitleMaxChars } from "./render-hit.ts";

let style: HTMLStyleElement;
let title: HTMLSpanElement;

beforeEach(() => {
  style = document.head.appendChild(document.createElement("style"));
  const row = document.body.appendChild(document.createElement("div"));
  row.className = "suggestion-title";
  title = row.appendChild(document.createElement("span"));
  return () => {
    style.remove();
    row.remove();
  };
});

const budget = (value: string) => {
  style.textContent = `.suggestion-title > span { --zt-citation-title-max-chars: ${value}; }`;
};

it("reads the title budget one time for the rows of one answer, and again for the next answer after the CSS property changes", async () => {
  budget("30");
  const styles = vi.spyOn(window, "getComputedStyle");
  const first = [readTitleMaxChars(title), readTitleMaxChars(title)];
  budget("12");
  const sameAnswer = readTitleMaxChars(title);
  await Promise.resolve();
  const nextAnswer = readTitleMaxChars(title);
  expect({ first, sameAnswer, nextAnswer }).toEqual({
    first: [30, 30],
    sameAnswer: 30,
    nextAnswer: 12,
  });
  expect(styles).toHaveBeenCalledTimes(2);
  styles.mockRestore();
});

it("uses the last connected title budget for a detached row, and 60 characters for a value that is not a positive count", async () => {
  budget("12");
  readTitleMaxChars(title);
  const detached = readTitleMaxChars(document.createElement("span"));
  await Promise.resolve();
  budget("0");
  const zero = readTitleMaxChars(title);
  expect({ detached, zero }).toEqual({ detached: 12, zero: 60 });
});
