import type { UnsentStatus } from "#obsidian/annotation-repository/core/model.ts";
import { expect, it } from "vitest";

import { conflictPanel, decisionOf } from "./card-conflict.ts";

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
  const about = { onlyCopy: false, mayHaveArrived: false };
  const deleted = { ...about, kind: "deleted-in-zotero" } as const;

  expect(
    decisionOf({ ...about, kind: "waiting", since: null }, idle),
  ).toBeNull();
  expect(
    decisionOf(
      {
        ...about,
        kind: "question",
        question: { kind: "change-vs-change", fields: ["comment"] },
      },
      conflict,
    ),
  ).toBe(CONFLICT);
  expect(decisionOf(REFUSED, idle)).toBe(REFUSED);
  expect(decisionOf(deleted, idle)).toBe(deleted);
});

it("offers the permission in place of a try that cannot succeed", () => {
  const block = {
    reason: "Zotero does not allow edits",
    action: "allow-editing",
    source: "capability",
  } as const;
  const tooLarge = { ...REFUSED, refusal: { kind: "too-large" } } as const;
  const kinds = (...args: Parameters<typeof conflictPanel>) =>
    conflictPanel(...args).actions.map(({ kind }) => kind);

  expect(kinds(tooLarge)).toEqual(["apply-again", "discard"]);
  expect(kinds(tooLarge, block)).toEqual(["allow-editing", "discard"]);
  const deleted = { ...REFUSED, kind: "deleted-in-zotero" } as const;
  expect(kinds(deleted, block)).toEqual(["allow-editing", "discard"]);
  expect(kinds(REFUSED)).toEqual(["allow-editing", "discard"]);
  const refusal = { kind: "too-long", field: "text" } as const;
  expect(kinds({ ...REFUSED, refusal })).toEqual(["discard"]);
  const lost = { ...REFUSED, refusal: { kind: "my-library-lost" } } as const;
  expect(kinds(lost)).toEqual(["allow-editing", "discard"]);
});

it("lets the user try a refused change again where the group is read-only", () => {
  const block = {
    reason: "The group is read-only",
    action: null,
    source: "capability",
  } as const;
  const refusal = { kind: "library-read-only" } as const;

  expect(conflictPanel({ ...REFUSED, refusal }, block).actions).toMatchObject([
    { kind: "apply-again", enabled: true },
    { kind: "discard", enabled: true },
  ]);
  expect(conflictPanel(CONFLICT, block).actions).toMatchObject([
    { kind: "apply-again", enabled: false },
    { kind: "discard", enabled: true },
  ]);
});

it("offers to keep both only for a comment", () => {
  const offers = (write: "comment" | "text" | "color") =>
    conflictPanel({ write, attempted: "red", fresh: "blue" }).actions.map(
      ({ kind }) => kind,
    );

  expect(offers("comment")).toEqual(["apply-again", "keep-both", "discard"]);
  expect(offers("text")).toEqual(["apply-again", "discard"]);
  expect(offers("color")).toEqual(["apply-again", "discard"]);
});
