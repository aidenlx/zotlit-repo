import type { WorldEvent } from "#__fixtures__/unsent-annotation/world.ts";
import { expect, it } from "vitest";

import {
  EVENTS,
  NEW_MARK,
  OPEN_EDITOR,
  shortestLoss,
  SYNCED_MARK,
} from "#__fixtures__/unsent-annotation/world.ts";

it("loses no change of a mark of Zotero in any order of six events", () => {
  expect(shortestLoss(SYNCED_MARK, EVENTS, 6)).toBeNull();
});

it("loses no change of a new mark in any order of six events", () => {
  expect(shortestLoss(NEW_MARK, EVENTS, 6)).toBeNull();
});

it("loses no change around an open editor in any order of five events", () => {
  expect(shortestLoss(OPEN_EDITOR, EVENTS, 5)).toBeNull();
});

it("sees the loss of a device that takes a lost answer for a refusal", () => {
  const loseAnswer: WorldEvent = ({ record, ...world }) =>
    world.answer && record?.wish.kind === "save"
      ? {
          ...world,
          answer: null,
          record: {
            ...record,
            wish: { ...record.wish, delivery: { kind: "ready" } },
          },
        }
      : null;
  expect(
    shortestLoss(SYNCED_MARK, { ...EVENTS, loseAnswer }, 4),
  ).not.toBeNull();
});
