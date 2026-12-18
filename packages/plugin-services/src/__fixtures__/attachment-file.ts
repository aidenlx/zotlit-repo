import { md5 } from "@noble/hashes/legacy.js";
import { Schema } from "effect";
import { Hex } from "effect/encoding";

import { Md5 } from "#worker/attachment-file/source.ts";

export const fileIdentity = (bytes: Uint8Array) => ({
  md5: Schema.decodeSync(Md5)(Hex.encode(md5(bytes))),
  size: bytes.length,
});
