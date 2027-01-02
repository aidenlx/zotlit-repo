import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import { notifyEventSchema } from "./notify.ts";

describe("reader/inactive", () => {
  it("accepts a body carrying only the event name", () => {
    expect(
      Schema.decodeSync(notifyEventSchema)({ event: "reader/inactive" }),
    ).toEqual({
      event: "reader/inactive",
    });
  });

  it("accepts the optional debug dirs every notify event shares", () => {
    const event = {
      event: "reader/inactive",
      profilePath: "/home/reader/Zotero/profile",
      dataPath: "/home/reader/Zotero",
    };
    expect(Schema.decodeSync(notifyEventSchema)(event)).toEqual(event);
  });

  it("carries no reader identity, so a sender's extra field never lands", () => {
    const body: unknown = {
      event: "reader/inactive",
      attachmentID: 42,
    };
    expect(Schema.decodeUnknownSync(notifyEventSchema)(body)).toEqual({
      event: "reader/inactive",
    });
  });

  it("stays distinct from reader/active, which still names its item", () => {
    expect(() =>
      Schema.decodeSync(notifyEventSchema)({ event: "reader/active" }),
    ).toThrow();
    expect(
      Schema.decodeSync(notifyEventSchema)({
        event: "reader/active",
        itemID: 1,
        attachmentID: 2,
        selected: [],
      }),
    ).toMatchObject({ event: "reader/active", attachmentID: 2 });
  });
});
