import type { UnsentStatus } from "#obsidian/annotation-repository/core/model.ts";
import { expect, it } from "vitest";

import { conflictPanel, unsentDecision } from "./card-conflict.ts";

it("offers Discard alone where a lock refuses the conflict's verb", () => {
  const lock = {
    reason: "External lock",
    action: null,
    source: "lock",
  } as const;
  const kinds = (block: typeof lock | null) =>
    conflictPanel(
      { write: "delete", attempted: null, fresh: null },
      block,
    ).actions.map(({ kind }) => kind);

  expect(kinds(null)).toEqual(["delete-anyway", "discard"]);
  expect(kinds(lock)).toEqual(["discard"]);
});

const REFUSED: UnsentStatus = {
  kind: "refused",
  refusal: { kind: "no-write-access" },
  wish: "save",
  onlyCopy: true,
};
const CONFLICT = { write: "color", attempted: "red", fresh: "blue" } as const;

it("asks for a decision only where the unsent change cannot go on alone", () => {
  const conflict = { kind: "conflict", conflict: CONFLICT } as const;
  const idle = { kind: "idle" } as const;

  expect(unsentDecision(null, conflict)).toBeNull();
  expect(unsentDecision({ kind: "waiting", onlyCopy: true }, idle)).toBeNull();
  expect(unsentDecision(REFUSED, idle)).toBe(REFUSED);
  expect(unsentDecision({ kind: "question", onlyCopy: false }, conflict)).toBe(
    CONFLICT,
  );
  const deleted = { kind: "deleted-in-zotero", onlyCopy: true } as const;
  expect(unsentDecision(deleted, idle)).toBe(deleted);
});

it("offers the permission in place of a try that cannot succeed", () => {
  const block = {
    reason: "No permission",
    action: "allow-editing",
    source: "capability",
  } as const;
  const kinds = (blocked: typeof block | null) =>
    conflictPanel(REFUSED, blocked).actions.map(({ kind }) => kind);

  expect(kinds(null)).toEqual(["apply-again", "discard"]);
  expect(kinds(block)).toEqual(["allow-editing", "discard"]);
});
