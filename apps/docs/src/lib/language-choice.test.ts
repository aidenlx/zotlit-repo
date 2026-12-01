import { describe, expect, it } from "vitest";

import {
  CHINESE_READER_ATTR,
  LANGUAGE_CHOICE_KEY,
  chineseReaderScript,
  rememberLanguageChoice,
} from "./language-choice.ts";

function pageRoot(...marks: string[]) {
  const attributes = new Set(marks);
  return {
    setAttribute: (name: string) => void attributes.add(name),
    removeAttribute: (name: string) => void attributes.delete(name),
    hasAttribute: (name: string) => attributes.has(name),
  };
}

const blocked = () => {
  throw new DOMException("Storage blocked", "SecurityError");
};

function runHeadScript(
  languages: string[],
  getItem: (key: string) => string | null = () => null,
) {
  const root = pageRoot();
  // oxlint-disable-next-line typescript/no-implied-eval -- the script ships as an inline <script> string; this runs that exact string.
  const headScript = new Function(
    "localStorage",
    "navigator",
    "document",
    chineseReaderScript,
  );
  Reflect.apply(headScript, undefined, [
    { getItem },
    { languages },
    { documentElement: root },
  ]);
  return root.hasAttribute(CHINESE_READER_ATTR);
}

describe("chineseReaderScript", () => {
  it.each([
    [["zh"], true],
    [["zh-TW", "en"], true],
    [["en-US", "zh-CN"], false],
    [["zhx"], false],
  ])("marks %j: %s", (languages, marked) => {
    expect(runHeadScript(languages)).toBe(marked);
  });

  it("respects a reader who chose English", () => {
    expect(
      runHeadScript(["zh-CN"], (key) =>
        key === LANGUAGE_CHOICE_KEY ? "en" : null,
      ),
    ).toBe(false);
  });

  it("marks a Chinese reader when the storage read is blocked", () => {
    expect(runHeadScript(["zh-TW"], blocked)).toBe(true);
  });
});

it("dismisses the suggestion for this page when saving English is blocked", () => {
  const root = pageRoot(CHINESE_READER_ATTR);

  rememberLanguageChoice("en", {
    localStorage: { setItem: blocked },
    document: { documentElement: root },
  });

  expect(root.hasAttribute(CHINESE_READER_ATTR)).toBe(false);
});
