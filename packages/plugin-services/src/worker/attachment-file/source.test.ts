import { Schema } from "effect";
import { expect, it } from "vitest";

import { Md5 } from "./source.ts";

it("reads an Md5 only from 32 lowercase hex digits", () => {
  const decode = Schema.decodeUnknownOption(Md5);
  expect(
    [
      "d41d8cd98f00b204e9800998ecf8427e",
      "D41D8CD98F00B204E9800998ECF8427E",
      "d41d8cd98f00b204e9800998ecf8427",
      "g41d8cd98f00b204e9800998ecf8427e",
    ].map((digest) => decode(digest)._tag),
  ).toEqual(["Some", "None", "None", "None"]);
});
