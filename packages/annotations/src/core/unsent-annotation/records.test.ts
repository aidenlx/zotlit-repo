import { expect, it } from "vitest";

import type { SendableAnnotation } from "./answers.ts";
import { departed, isSendable, refusedBy, saved } from "./answers.ts";
import { edited, erased, opened, undeleted } from "./gestures.ts";
import type {
  AnnotationIdentity,
  ServerCopy,
  UnitFields,
  UnsentAnnotation,
} from "./model.ts";
import { created, hasQuestion, nextStep } from "./model.ts";
import { newAnnotationKey } from "./new-key.ts";

const FIELDS: UnitFields = { mark: "p1", color: "red", comment: "old" };
const IDENTITY: AnnotationIdentity = {
  key: "AAAAAAAA",
  userID: 1,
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
const comment = (record: UnsentAnnotation, from: string, to: string) =>
  sendable(edited(record, { unit: "comment", from, to }, null));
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
    sendable(edited(mark, { unit: "color", from: "red", to: "blue" }, null)),
  );
  const asked = sendable(
    edited(
      sent,
      { unit: "comment", from: "old", to: "mine" },
      copy(6, { comment: "theirs" }),
    ),
  );
  expect(hasQuestion(saved(asked, copy(7, { color: "blue" })))).toBe(true);
});

it("sends the newer value after Zotero refuses the older one", () => {
  const newer = comment(
    out(comment(mark, "old", "too long")),
    "too long",
    "short",
  );
  expect(nextStep(refusedBy(newer, { kind: "too-large" }))).toBe("save");
});
