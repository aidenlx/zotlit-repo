import { describe, expect, it } from "vitest";

import type { SendableAnnotation } from "./answers.ts";
import {
  departed,
  found,
  isSendable,
  missing,
  refusedBy,
  saved,
  saveRequest,
} from "./answers.ts";
import {
  answered,
  answeredForUnit,
  created,
  dropped,
  edited,
  erased,
  opened,
  undeleted,
} from "./gestures.ts";
import type {
  AnnotationIdentity,
  ServerCopy,
  UnitFields,
  UnsentAnnotation,
} from "./model.ts";
import { hasQuestion, nextStep, shownFields } from "./model.ts";
import { newAnnotationKey } from "./new-key.ts";

const FIELDS: UnitFields = { mark: "p1", color: "red", comment: "old" };
const IDENTITY: AnnotationIdentity = {
  key: "AAAAAAAA",
  userID: 1,
  attachmentKey: "ATTACHMT",
  type: "highlight",
};
const copy = (
  version: number,
  fields: UnitFields = {},
  trashed = false,
): ServerCopy => ({ version, fields: { ...FIELDS, ...fields }, trashed });

function sendable(record: UnsentAnnotation | null): SendableAnnotation {
  if (!record || !isSendable(record)) throw new Error("Nothing to send");
  return record;
}
const comment = (record: UnsentAnnotation, from: string, to: string) =>
  sendable(edited(record, { unit: "comment", from, to }, null));
const out = (record: UnsentAnnotation) => sendable(departed(sendable(record)));

const mark = opened(IDENTITY, copy(5));
const noAccess = { kind: "no-write-access" } as const;

describe("a delete", () => {
  it("of a new annotation needs no request before the first save, and one after it", () => {
    const fresh = created(
      { ...IDENTITY, key: newAnnotationKey(() => 0, null) },
      FIELDS,
    );
    expect(nextStep(erased(fresh, null))).toBeNull();
    expect(nextStep(erased(out(fresh), null))).toBe("read");
  });

  it("after the undo of a delete still goes to Zotero", () => {
    const back = undeleted(IDENTITY, null, FIELDS);
    expect(nextStep(back)).toBe("save");
    expect(nextStep(erased(back, null))).toBe("read");
  });

  it("of a mark that was deleted in Zotero still goes out, because Zotero can have it again", () => {
    const question = missing(out(comment(mark, "old", "new")), 6);
    expect(hasQuestion(question)).toBe(true);
    expect(nextStep(erased(question, null))).toBe("read");
  });

  it("that Zotero refuses shows the mark again", () => {
    const refused = refusedBy(out(erased(mark, null)), noAccess);
    expect(shownFields(refused, null)).toEqual(FIELDS);
    expect(shownFields(dropped(refused), null)).toEqual(FIELDS);
  });
});

describe("an edit", () => {
  it("in an editor that is behind Zotero asks", () => {
    const behind = opened(IDENTITY, copy(5, { comment: "theirs" }));
    expect(hasQuestion(comment(behind, "old", "mine"))).toBe(true);
  });

  it("does not answer an open question", () => {
    const question = found(
      out(comment(mark, "old", "mine")),
      copy(6, { comment: "theirs" }),
    );
    const more = comment(question, "mine", "mine, longer");
    expect(hasQuestion(more)).toBe(true);
    expect(
      saveRequest({
        ...more,
        ...wishOf(answeredForUnit(more, "comment", "mine")),
      }),
    ).toEqual({
      version: 6,
      fromTrash: false,
      fields: { comment: "mine, longer" },
    });
  });

  it("of a mark that is gone is reported", () => {
    const gone = missing(out(erased(mark, null)), 6);
    expect(
      edited(gone, { unit: "comment", from: "old", to: "new" }, null),
    ).toBeNull();
  });
});

describe("an answer", () => {
  it("keeps a question about a unit that it did not carry", () => {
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

  it("that refuses an old value lets the newer one go out", () => {
    const newer = comment(
      out(comment(mark, "old", "too long")),
      "too long",
      "short",
    );
    expect(nextStep(refusedBy(newer, { kind: "too-large" }))).toBe("save");
  });

  it("from the trash asks, and the annotation comes back with the other user's value in question", () => {
    const question = found(
      out(comment(mark, "old", "mine")),
      copy(6, { comment: "theirs" }, true),
    );
    const back = answered(question, "mine");
    expect(hasQuestion(back)).toBe(true);
    const agreed = answeredForUnit(back, "comment", "mine");
    expect(saveRequest({ ...agreed, ...wishOf(agreed) })).toEqual({
      version: 6,
      fromTrash: true,
      fields: { comment: "mine" },
    });
  });
});

function wishOf({ wish }: UnsentAnnotation) {
  if (wish.kind !== "save") throw new Error("Not a save");
  return { wish };
}
