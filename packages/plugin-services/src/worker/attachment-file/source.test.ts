import { Effect, Schema } from "effect";
import { describe, expect, it } from "vitest";

import type { AttachmentFileAnswer, AttachmentSource } from "./source.ts";
import { downloadOfBytes, Md5 } from "./source.ts";

const emptyFileMd5 = "d41d8cd98f00b204e9800998ecf8427e";
const md5 = Schema.decodeSync(Md5)(emptyFileMd5);
const bytes = Effect.succeed(new Uint8Array(0));
const wholeSource: AttachmentSource = {
  kind: "whole",
  md5,
  size: 0,
  download: downloadOfBytes(bytes),
};

const source = (value: AttachmentSource) => value;
const answer = (value: AttachmentFileAnswer) => value;

describe("AttachmentSource", () => {
  it("does not compile a whole source with read", () => {
    source({
      kind: "whole",
      md5,
      size: 0,
      download: downloadOfBytes(bytes),
      // @ts-expect-error a whole source has no read
      read: () => bytes,
    });
  });

  it("does not compile a ranged source with download", () => {
    source({
      kind: "ranged",
      md5,
      size: 0,
      read: () => bytes,
      // @ts-expect-error a ranged source has no download
      download: downloadOfBytes(bytes),
    });
  });

  it("does not compile a ranged source with no md5", () => {
    // @ts-expect-error a ranged source has an md5
    source({
      kind: "ranged",
      size: 0,
      read: () => bytes,
    });
  });
});

describe("AttachmentFileAnswer", () => {
  it("does not compile a file answer with a reason", () => {
    answer({
      kind: "file",
      source: wholeSource,
      name: "Paper.pdf",
      // @ts-expect-error a file answer has no reason
      reason: { kind: "offline" },
    });
  });

  it("does not compile an unavailable answer with a source", () => {
    answer({
      kind: "unavailable",
      reason: { kind: "offline" },
      // @ts-expect-error an unavailable answer has no source
      source: wholeSource,
    });
  });
});

describe("Md5", () => {
  it("does not compile a plain string as an Md5", () => {
    // @ts-expect-error an Md5 comes from the Md5 schema
    const plain: Md5 = emptyFileMd5;
    expect(plain).toBe(emptyFileMd5);
  });

  it("accepts 32 lowercase hex digits", () => {
    expect(Schema.decodeSync(Md5)(emptyFileMd5)).toBe(emptyFileMd5);
  });

  it.each([
    ["an uppercase digest", "D41D8CD98F00B204E9800998ECF8427E"],
    ["31 digits", "d41d8cd98f00b204e9800998ecf8427"],
    ["a non-hex character", "g41d8cd98f00b204e9800998ecf8427e"],
  ])("rejects %s", (_name, digest) => {
    expect(() => Schema.decodeSync(Md5)(digest)).toThrow();
  });
});
