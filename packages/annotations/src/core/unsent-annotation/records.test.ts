import { expect, it } from "vitest";

import type { SendableAnnotation } from "./answers.ts";
import { answeredBy, departed, isSendable } from "./answers.ts";
import type { Edit } from "./edits.ts";
import { editsOf } from "./edits.ts";
import type { UnitEdit } from "./gestures.ts";
import { answered, edited, erased, opened, undeleted } from "./gestures.ts";
import { markUnit } from "./mark.ts";
import type {
  AnnotationIdentity,
  ServerCopy,
  UnitFields,
  UnsentAnnotation,
} from "./model.ts";
import { created, hasQuestion, nextStep } from "./model.ts";
import { newAnnotationKey } from "./new-key.ts";

const FIELDS: UnitFields = {
  mark: markUnit({ position: "", sortIndex: "", pageLabel: "1", text: "" }),
  color: "red",
  comment: "old",
};
const IDENTITY: AnnotationIdentity = {
  key: "AAAAAAAA",
  target: 1,
  attachmentKey: "ATTACHMT",
  type: "highlight",
};
const copy = (version: number, fields: UnitFields = {}): ServerCopy => ({
  version,
  fields: { ...FIELDS, ...fields },
  trashed: false,
});

function sendable(record: UnsentAnnotation | null): SendableAnnotation {
  if (!record || !isSendable(record)) throw new Error("Nothing to send");
  return record;
}
const inReplica = (row: ServerCopy | null) => ({ row, turnedDown: false });
const comment = (record: UnsentAnnotation, from: string, to: string) =>
  sendable(edited(record, { unit: "comment", from, to }, inReplica(null)));
const out = (record: UnsentAnnotation) => sendable(departed(sendable(record)));

const mark = opened(IDENTITY, copy(5));

it("needs no request to delete a new annotation before its first save, and one after it", () => {
  const fresh = created(
    { ...IDENTITY, key: newAnnotationKey(() => 0, null) },
    FIELDS,
  );
  expect(nextStep(erased(fresh, null))).toBeNull();
  expect(nextStep(erased(out(fresh), null))).toBe("read");
});

it("sends a delete that follows the undo of a delete", () => {
  const back = undeleted(IDENTITY, null, FIELDS);
  expect(nextStep(back)).toBe("save");
  expect(nextStep(erased(back, null))).toBe("read");
});

it("keeps a question about a unit that the saved request did not carry", () => {
  const sent = out(
    sendable(
      edited(mark, { unit: "color", from: "red", to: "blue" }, inReplica(null)),
    ),
  );
  const asked = sendable(
    edited(
      sent,
      { unit: "comment", from: "old", to: "mine" },
      inReplica(copy(6, { comment: "theirs" })),
    ),
  );
  const item = copy(7, { color: "blue" });
  const saved = answeredBy(asked, {
    step: "save",
    answer: { kind: "item", item },
  });
  expect(hasQuestion(saved)).toBe(true);
});

it("sends the newer value after Zotero refuses the older one", () => {
  const newer = comment(
    out(comment(mark, "old", "too long")),
    "too long",
    "short",
  );
  const refused = answeredBy(newer, {
    step: "save",
    answer: { kind: "refused", refusal: { kind: "too-large" } },
  });
  expect(nextStep(refused)).toBe("save");
});

it.each([
  ["Zotero rejected it, so the same text there is of a computer", true, true],
  ["its answer is lost, so the same text there is mine", false, false],
])("text that I typed on after the request: %s", (_name, isRejected, asks) => {
  const typedOn = comment(out(comment(mark, "old", "mine")), "mine", "more");
  const before = isRejected
    ? answeredBy(typedOn, { step: "save", answer: { kind: "other-version" } })
    : typedOn;
  const read = answeredBy(before, {
    step: "read",
    answer: { kind: "item", item: copy(6, { comment: "mine" }) },
  });
  expect(hasQuestion(read)).toBe(asks);
});

it.each([
  ["Zotero rejected it, so a computer deleted the annotation", true, null],
  ["its answer is lost, so the annotation comes back", false, "save"],
])("the undo of a delete: %s", (_name, isRejected, step) => {
  const undone = undeleted(IDENTITY, out(erased(mark, null)), FIELDS);
  const before = isRejected
    ? answeredBy(undone, { step: "delete", answer: { kind: "other-version" } })
    : undone;
  const read = answeredBy(before, {
    step: "read",
    answer: { kind: "no-item", libraryVersion: 6 },
  });
  expect(nextStep(read)).toBe(step);
});

it("saves after the undo of a delete when a read found the annotation in Zotero again", () => {
  const read = (record: UnsentAnnotation, item: ServerCopy) =>
    answeredBy(record, { step: "read", answer: { kind: "item", item } });
  const mine = comment(mark, "old", "mine");
  const asked = read(mine, { ...copy(6), trashed: true });
  expect(hasQuestion(asked)).toBe(true);
  const undone = undeleted(
    IDENTITY,
    read(erased(asked, null), copy(7)),
    FIELDS,
  );
  expect(nextStep(undone)).toBe("save");
});

it.each(["failed", "forbidden"] as const)(
  "still asks about a lost answer after a read that ends with %s",
  (kind) => {
    const lost = out(comment(mark, "old", "mine"));
    expect(answeredBy(lost, { step: "read", answer: { kind } })).toBe(lost);
  },
);

const placed = (text: string, position: string) =>
  markUnit({ position, sortIndex: "", pageLabel: "1", text });
const onPage = opened(
  IDENTITY,
  copy(5, { mark: placed("quote", "here"), "tag:old": "0" }),
);
const withEdits = (...edits: readonly UnitEdit[]) =>
  edits.reduce(
    (record, edit) => edited(record, edit, inReplica(null))!,
    onPage,
  );

it.each<[string, UnsentAnnotation, readonly Edit[]]>([
  [
    "a new annotation as a whole, with what the user wrote",
    created(
      { ...IDENTITY, key: newAnnotationKey(() => 0, null) },
      { ...FIELDS, comment: "mine", "tag:new": "0" },
    ),
    [
      { kind: "whole-annotation" },
      { kind: "comment", to: "mine" },
      { kind: "tags-added", names: ["new"] },
    ],
  ],
  [
    "each changed field, and tags by what the user did",
    withEdits(
      { unit: "color", from: "red", to: "blue" },
      { unit: "tag:old", from: "0", to: null },
      { unit: "tag:new", from: null, to: "0" },
      { unit: "comment", from: "old", to: null },
    ),
    [
      { kind: "comment", to: null },
      { kind: "tags-added", names: ["new"] },
      { kind: "tags-removed", names: ["old"] },
      { kind: "color", to: "blue" },
    ],
  ],
  [
    "the text alone after an edit of the text",
    withEdits({
      unit: "mark",
      from: placed("quote", "here"),
      to: placed("quoted", "here"),
    }),
    [{ kind: "text", to: "quoted" }],
  ],
  [
    "the place alone after a move",
    withEdits({
      unit: "mark",
      from: placed("quote", "here"),
      to: placed("quote", "there"),
    }),
    [{ kind: "position" }],
  ],
  [
    "a delete, and not the edits before it",
    erased(comment(mark, "old", "mine"), null),
    [{ kind: "deleted" }],
  ],
  [
    "a restore from the trash",
    answered(
      answeredBy(comment(mark, "old", "mine"), {
        step: "read",
        answer: { kind: "item", item: { ...copy(6), trashed: true } },
      }),
      "mine",
    ),
    [{ kind: "restored" }, { kind: "comment", to: "mine" }],
  ],
])("names %s", (_name, record, edits) => {
  expect(editsOf(record)).toEqual(edits);
});
