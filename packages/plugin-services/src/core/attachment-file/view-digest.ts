import type { FileIdentity } from "#worker/attachment-file/source.ts";
import { Effect } from "effect";

import {
  requireVerified,
  fileDigest,
  verifyBytes,
} from "#worker/attachment-file/source.ts";
import {
  missingRanges,
  presenceOf,
  withRange,
} from "#worker/attachment-file/store.ts";

export function viewDigest(file: FileIdentity) {
  let digest = fileDigest(file);
  let next = 0;
  let seen = presenceOf([]);
  const waiting = new Map<number, Uint8Array>();
  const reset = () => {
    digest = fileDigest(file);
    next = 0;
    seen = presenceOf([]);
    waiting.clear();
  };
  const whole = (bytes: Uint8Array) => {
    reset();
    return verifyBytes(file, bytes);
  };
  const part = (offset: number, bytes: Uint8Array) => {
    const range = { start: offset, end: offset + bytes.byteLength };
    for (const { start, end } of missingRanges(seen, range)) {
      const piece = bytes.subarray(start - offset, end - offset);
      if (start !== next) {
        // pdf.js takes ownership of the buffers it reads.
        waiting.set(start, piece.slice());
        continue;
      }
      digest.update(piece);
      next = end;
      for (let tail = waiting.get(next); tail; tail = waiting.get(next)) {
        waiting.delete(next);
        digest.update(tail);
        next += tail.byteLength;
      }
    }
    seen = withRange(seen, range);
    if (next !== file.size) return Effect.succeed(bytes);
    const checked = Effect.as(requireVerified(digest.finish()), bytes);
    reset();
    return checked;
  };
  return { whole, part, reset };
}
