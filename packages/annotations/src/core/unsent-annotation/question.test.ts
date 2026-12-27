import { expect, it } from "vitest";

import { markUnit } from "./mark.ts";
import type { UnsentAnnotation, Wish } from "./model.ts";
import { READY } from "./model.ts";
import { questionOf } from "./question.ts";

const mark = (position: string, text = "quote") =>
  markUnit({ position, text, sortIndex: "", pageLabel: "" });
const asking = (wish: Wish): UnsentAnnotation => ({
  key: "AAAAAAAA",
  target: 1,
  attachmentKey: "ATTACHMT",
  type: "highlight",
  server: { version: 6, fields: {}, trashed: false },
  wish,
  delivery: READY,
  libraryVersion: 6,
  unsentSince: 0,
});

it("names each field that changed on both sides, and no field that only the user changed", () => {
  const record = asking({
    kind: "save",
    changes: {
      mark: { seen: mark("p1"), to: mark("p2"), theirs: { value: mark("p3") } },
      color: { seen: "red", to: "blue" },
      comment: { seen: "old", to: "mine", theirs: { value: "theirs" } },
    },
  });
  expect(questionOf(record)).toEqual({
    kind: "change-vs-change",
    fields: ["comment", "position"],
  });
});

it("names what Zotero changed under a delete, and not the unsent change before it", () => {
  const record = asking({
    kind: "delete",
    before: "save",
    saw: { mark: mark("p1"), color: "red", comment: "mine" },
    changes: { comment: { seen: "old", to: "mine" } },
    theirs: { mark: mark("p1", "other"), color: "red", comment: "old" },
  });
  expect(questionOf(record)).toEqual({
    kind: "delete-vs-change",
    fields: ["text"],
  });
});
