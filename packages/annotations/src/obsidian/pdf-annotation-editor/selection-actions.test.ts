import type { EditingCapability } from "#obsidian/annotation-repository/capability.ts";
import { expect, it, vi } from "vitest";

import type { SelectedText } from "@zotlit/reader-api";

import { selectionActions } from "./selection-actions.ts";

import { toolColors } from "#__fixtures__/pdf-annotation-editor.ts";

const WORDS: SelectedText = {
  text: "this process",
  pages: [{ pageIndex: 0, text: "this process", rects: [[58, 601, 211, 610]] }],
};

function offered(capability: EditingCapability) {
  const marks = {
    mark: vi.fn(async () => null),
    comment: vi.fn(),
    allowEditing: vi.fn(),
  };
  const colors = { ...toolColors().current(), underline: "#2ea8e5" };
  return {
    ...marks,
    ...selectionActions(
      {
        colors,
        recentColors: ["#aaaaaa", "#ff6666"],
        capability,
        now: Temporal.Instant.from("2026-09-17T10:00:00Z"),
      },
      marks,
    ),
  };
}

it("offers eight colors, the recent ones first, and an underline in its own color", () => {
  const { marks, actions, mark } = offered({ kind: "writable" });
  if (marks.kind !== "ready") throw new Error("The marks are blocked");

  expect(marks.colors).toHaveLength(8);
  expect(marks.recent).toHaveLength(3);
  expect(
    marks.recent
      .slice(0, 2)
      .map(({ value }) => value)
      .sort(),
  ).toEqual(["#aaaaaa", "#ff6666"]);
  void actions[0]!.run(WORDS);
  expect(mark).toHaveBeenCalledExactlyOnceWith(WORDS, {
    type: "underline",
    color: "#2ea8e5",
  });
});

it.each<[string, EditingCapability, number]>([
  [
    "the way to allow it while ZotLit has no permission",
    { kind: "authorization-required" },
    1,
  ],
  [
    "no way in a read-only group",
    { kind: "read-only", reason: "group-read-only" },
    0,
  ],
])("says why no mark can be made, and offers %s", (_, capability, helps) => {
  const { marks, actions, allowEditing } = offered(capability);
  if (marks.kind !== "blocked") throw new Error("The marks are ready");

  void marks.action?.run();

  expect(marks.reason).not.toBe("");
  expect(allowEditing).toHaveBeenCalledTimes(helps);
  expect(actions).toEqual([]);
});

it("gives the same reason for a read-only group of this Mac and of the online library", () => {
  const [local, online] = (
    ["library-read-only", "group-read-only"] as const
  ).map((reason) => offered({ kind: "read-only", reason }).marks);
  expect(local).toEqual(online);
});
