import { expect, it } from "vitest";

import { conflictPanel } from "./card-conflict.ts";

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
