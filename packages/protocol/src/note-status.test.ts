import { Exit, Schema } from "effect";
import { describe, expect, it } from "vitest";

import { noteStatusResponseSchema } from "./note-status.ts";

describe("noteStatusResponseSchema", () => {
  it("parses a valid payload", () => {
    expect(Schema.decodeSync(noteStatusResponseSchema)({ keys: [] })).toEqual({
      keys: [],
    });
    expect(
      Schema.decodeSync(noteStatusResponseSchema)({ keys: ["ABCD2345"] }),
    ).toEqual({
      keys: ["ABCD2345"],
    });
    expect(
      Schema.decodeSync(noteStatusResponseSchema)({ keys: ["ABCD2345g17"] }),
    ).toEqual({ keys: ["ABCD2345g17"] });
    expect(
      Schema.decodeSync(noteStatusResponseSchema)({
        keys: ["ABCD2345", "ABCD2345g17"],
      }),
    ).toEqual({ keys: ["ABCD2345", "ABCD2345g17"] });
  });

  it.each([
    "abcd2345",
    "ABCD234",
    "ABCD23456",
    "ABCDO145",
    "ABCD1345",
    "ABCD0345",
    "ABCD2345g",
    "ABCD2345gx",
  ])("rejects malformed key %s", (key) => {
    expect(
      Exit.isSuccess(
        Schema.decodeExit(noteStatusResponseSchema)({ keys: [key] }),
      ),
    ).toBe(false);
  });

  it.each([{}, { keys: "ABCD2345" }, { keys: [1] }, { keys: [null] }, null])(
    "rejects malformed shape %j",
    (payload) => {
      expect(
        Exit.isSuccess(
          Schema.decodeUnknownExit(noteStatusResponseSchema)(payload),
        ),
      ).toBe(false);
    },
  );
});
