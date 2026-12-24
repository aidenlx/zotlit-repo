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

const REFUSED = {
  kind: "refused",
  refusal: { kind: "no-write-access" },
  wish: "save",
  onlyCopy: true,
  mayHaveArrived: false,
} as const satisfies UnsentStatus;
const CONFLICT = { write: "color", attempted: "red", fresh: "blue" } as const;

it("asks for a decision only where the unsent change cannot go on alone", () => {
  const conflict = { kind: "conflict", conflict: CONFLICT } as const;
  const idle = { kind: "idle" } as const;

  expect(unsentDecision(null, conflict)).toBeNull();
  const about = { onlyCopy: false, mayHaveArrived: false };
  expect(unsentDecision({ ...about, kind: "waiting" }, idle)).toBeNull();
  expect(unsentDecision(REFUSED, idle)).toBe(REFUSED);
  expect(unsentDecision({ ...about, kind: "question" }, conflict)).toBe(
    CONFLICT,
  );
  const deleted = { ...about, kind: "deleted-in-zotero" } as const;
  expect(unsentDecision(deleted, idle)).toBe(deleted);
});

it("offers the permission in place of a try that cannot succeed", () => {
  const block = {
    reason: "Zotero did not accept this key",
    action: "allow-editing",
    source: "capability",
  } as const;
  const tooLarge = { ...REFUSED, refusal: { kind: "too-large" } } as const;
  const kinds = (...args: Parameters<typeof conflictPanel>) =>
    conflictPanel(...args).actions.map(({ kind }) => kind);

  expect(kinds(tooLarge)).toEqual(["apply-again", "discard"]);
  expect(kinds(tooLarge, block)).toEqual(["allow-editing", "discard"]);
  expect(kinds(REFUSED)).toEqual(["allow-editing", "discard"]);
});
