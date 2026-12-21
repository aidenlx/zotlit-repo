import { expect, it } from "vitest";

import { conflictPanel } from "./card-conflict.ts";

it("offers both conflict resolution actions for each editable field", () => {
  const labels = (write: "color" | "comment" | "text") =>
    conflictPanel({ write, attempted: "mine", fresh: "theirs" }).actions.map(
      ({ kind }) => kind,
    );

  expect(labels("comment")).toEqual(["apply-again", "discard"]);
  expect(labels("text")).toEqual(["apply-again", "discard"]);
  expect(labels("color")).toEqual(["apply-again", "discard"]);
});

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
