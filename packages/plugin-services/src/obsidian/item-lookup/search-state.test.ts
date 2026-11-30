import { describe, expect, it } from "vitest";

import type { SearchState } from "./search-state.ts";
import { searchRerunKey } from "./search-state.ts";

describe("the key that decides when a search runs again", () => {
  it.each<[string, SearchState, SearchState]>([
    [
      "the progress of a build",
      { _tag: "Building", done: 3, total: 7 },
      { _tag: "Building", done: 5, total: 7 },
    ],
    [
      "the reason that the index is not complete",
      { _tag: "Incomplete", problem: "disk I/O error" },
      { _tag: "Incomplete", problem: "the disk is full" },
    ],
    [
      "the detail of a search component that did not start",
      {
        _tag: "ComponentMissing",
        component: "search-tokenizer",
        cause: { kind: "failed", detail: "library load disallowed" },
      },
      {
        _tag: "ComponentMissing",
        component: "search-tokenizer",
        cause: { kind: "failed", detail: "out of memory" },
      },
    ],
  ])("keeps the key when only %s changes", (_, before, after) => {
    expect(searchRerunKey(after)).toBe(searchRerunKey(before));
  });

  it.each<[string, SearchState, SearchState]>([
    ["Idle", { _tag: "Idle" }, { _tag: "Building", done: 0, total: 7 }],
    [
      "a build and a ready index",
      { _tag: "Building", done: 7, total: 7 },
      { _tag: "Ready", updating: false },
    ],
    [
      "a background update and the end of it",
      { _tag: "Ready", updating: true },
      { _tag: "Ready", updating: false },
    ],
    [
      "an index that is not complete and one that is ready",
      { _tag: "Incomplete", problem: "disk I/O error" },
      { _tag: "Ready", updating: false },
    ],
    [
      "an online library that does not run and one that does",
      { _tag: "Unavailable", problem: "The online library is starting" },
      { _tag: "Ready", updating: false },
    ],
    [
      "a pack that is absent and one that is damaged",
      {
        _tag: "ComponentMissing",
        component: "search-tokenizer",
        cause: { kind: "pack-absent" },
      },
      {
        _tag: "ComponentMissing",
        component: "search-tokenizer",
        cause: { kind: "pack-damaged" },
      },
    ],
    [
      "a search component that is missing and an index that is ready",
      {
        _tag: "ComponentMissing",
        component: "search-tokenizer",
        cause: { kind: "pack-absent" },
      },
      { _tag: "Ready", updating: false },
    ],
  ])("changes the key between %s", (_, before, after) => {
    expect(searchRerunKey(after)).not.toBe(searchRerunKey(before));
  });
});
