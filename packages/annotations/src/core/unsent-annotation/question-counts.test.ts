import { expect, it } from "vitest";

import { senderStart } from "./delivery.ts";
import { opened } from "./gestures.ts";
import type { UnsentAnnotation } from "./model.ts";
import { READY } from "./model.ts";
import { questionCountsOf } from "./question-counts.ts";

const GROUP_PDF = "RGRPDF24g7";
const IN_GROUP = { target: 1, attachmentKey: GROUP_PDF };

const recordOf = (
  key: string,
  part: Partial<UnsentAnnotation>,
): UnsentAnnotation => ({
  ...opened(
    { ...IN_GROUP, key, type: "note" },
    { version: 1, fields: { comment: "old" }, trashed: false },
  ),
  wish: { kind: "save", changes: { comment: { seen: "old", to: "mine" } } },
  delivery: READY,
  ...part,
});
const waiting = recordOf("waiting", {});
const deletedThere = recordOf("deletedThere", {
  wish: { kind: "deleted-there", changes: {} },
});
const deleteOfChanged = recordOf("deleteOfChanged", {
  wish: {
    kind: "delete",
    before: "save",
    saw: { comment: "old" },
    changes: {},
    theirs: { comment: "theirs", color: "red" },
  },
});
const tooLarge = recordOf("tooLarge", {
  delivery: { kind: "refused", refusal: { kind: "too-large" } },
});

const senderWith = (group: "edit" | "no-permission" | "group-read-only") =>
  senderStart({
    access: {
      kind: "known",
      access: { userID: 1, library: null, groups: { 7: group } },
    },
    serial: 0,
    era: 0,
  });

it("asks one question about a deletion, a delete and a refusal, and none about a change that waits", () => {
  const records = [waiting, deletedThere, deleteOfChanged, tooLarge];
  expect(questionCountsOf(IN_GROUP, records, senderWith("edit"))).toEqual({
    total: 3,
    byAnnotation: new Map([
      ["deletedThere", 1],
      ["deleteOfChanged", 1],
      ["tooLarge", 1],
    ]),
  });
});

it.each([
  ["no question when only its library needs a permission", "no-permission", 0],
  ["one question when its library is read-only", "group-read-only", 1],
] as const)("a change asks %s", (_name, group, total) => {
  const counts = questionCountsOf(IN_GROUP, [waiting], senderWith(group));
  expect(counts.total).toBe(total);
});

it("leaves out the questions of another PDF and of another Zotero database", () => {
  const records = [
    deletedThere,
    { ...deletedThere, key: "otherPDF", attachmentKey: "OTHERPDFg7" },
    { ...deletedThere, key: "otherDatabase", target: 2 },
  ];
  const counts = questionCountsOf(IN_GROUP, records, senderWith("edit"));
  expect([...counts.byAnnotation.keys()]).toEqual(["deletedThere"]);
});
