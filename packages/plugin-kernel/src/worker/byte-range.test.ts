import { Record } from "effect";
import { describe, expect, it } from "vitest";

import { rangePolicies, rangeRequest } from "./byte-range.ts";

import { rangeAnswers } from "#__fixtures__/range-answers.ts";

const size = 13;

describe.each(Record.keys(rangePolicies))("%s byte ranges", (transport) => {
  it("accepts exactly the requested interval at every position", () => {
    const file = Uint8Array.from({ length: size }, (_, i) => i + 1);
    for (let start = 0; start < size; start++) {
      for (let end = start + 1; end <= size; end++) {
        const request = rangeRequest(transport, { start, end }, size);
        expect(request.header).toBe(`bytes=${start}-${end - 1}`);
        for (const { header, from, length, valid } of rangeAnswers(
          start,
          end,
          size,
        )) {
          const answer = request.check({
            status: 206,
            contentRange: header || null,
            contentLength: null,
          });
          const bytes =
            typeof answer !== "string" && answer.accepts(length)
              ? file.slice(from, from + answer.length)
              : null;
          expect(
            bytes,
            `${request.header} got ${header} with ${length} bytes`,
          ).toEqual(valid ? file.slice(start, end) : null);
        }
      }
    }
  });

  it("clamps the last byte only for Cloud and the WebDAV property probe", () => {
    const request = rangeRequest(transport, { start: 10, end: 16 }, size);
    const tail = request.check({
      status: 206,
      contentRange: "bytes 10-12/13",
      contentLength: "3",
    });
    expect(typeof tail !== "string" && tail.accepts(3)).toBe(
      transport === "cloud" || transport === "prop",
    );
  });

  it("applies the transport limits for status, length, and surplus bytes", () => {
    const { check } = rangeRequest(transport, { start: 3, end: 7 }, size);
    const partial = {
      status: 206,
      contentRange: "bytes 3-6/13",
      contentLength: "4",
    };
    for (const change of [
      { status: 200 },
      { status: 416 },
      { contentLength: "5" },
      { contentLength: "3" },
      { contentRange: "bytes 3-6/*" },
      { contentRange: "bytes 3-6/13, bytes 3-6/13" },
    ])
      expect(check({ ...partial, ...change })).toBe("failed");
    const answer = check(partial);
    if (typeof answer === "string") throw new Error("Expected a valid range");
    for (let filled = 0; filled < 4; filled++) {
      expect(answer.take(filled, 1)).toBe(1);
      expect(answer.take(filled, 4 - filled)).toBe(4 - filled);
      expect(answer.take(filled, 5 - filled)).toBe(
        transport === "vault" ? 4 - filled : null,
      );
    }
    const whole = check({
      status: 200,
      contentRange: null,
      contentLength: "13",
    });
    expect(
      typeof whole !== "string" && whole.accepts(size) && !whole.accepts(4),
    ).toBe(transport === "webdav");
    expect(answer.accepts(10)).toBe(transport === "vault");
    expect(typeof check({ ...partial, contentLength: "10" }) !== "string").toBe(
      transport === "vault",
    );
  });
});
