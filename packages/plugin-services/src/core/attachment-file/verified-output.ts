import type { FileIdentity } from "#worker/attachment-file/source.ts";
import { md5 } from "@noble/hashes/legacy.js";
import { Effect } from "effect";
import { Hex } from "effect/encoding";

import {
  SourceReadFailed,
  WHOLE_PIECE_BYTES,
} from "#worker/attachment-file/source.ts";

const failed = (reason: SourceReadFailed["reason"], message: string) =>
  SourceReadFailed.make({ reason, message });

export function verifiedOutput<E>(
  { size, md5: expected }: FileIdentity,
  sizeFailure: "unreadable" | "changed",
  write: (bytes: Uint8Array) => Effect.Effect<void, E>,
) {
  const hash = md5.create();
  let total = 0;
  let written = 0;
  let piece = new Uint8Array(Math.min(WHOLE_PIECE_BYTES, size));
  let filled = 0;
  const push = (chunk: Uint8Array): Effect.Effect<void, SourceReadFailed | E> =>
    Effect.gen(function* () {
      if (total + chunk.byteLength > size)
        return yield* failed(
          sizeFailure,
          "The download exceeds the declared size",
        );
      total += chunk.byteLength;
      hash.update(chunk);
      let at = 0;
      while (at < chunk.byteLength) {
        if (filled === piece.byteLength) {
          yield* write(piece);
          written += piece.byteLength;
          piece = new Uint8Array(Math.min(WHOLE_PIECE_BYTES, size - written));
          filled = 0;
        }
        const count = Math.min(
          piece.byteLength - filled,
          chunk.byteLength - at,
        );
        piece.set(chunk.subarray(at, at + count), filled);
        filled += count;
        at += count;
      }
    });
  const end: Effect.Effect<void, SourceReadFailed | E> = Effect.gen(
    function* () {
      if (total !== size)
        return yield* failed(
          sizeFailure,
          "The download ended before the declared size",
        );
      if (Hex.encode(hash.digest()) !== expected)
        return yield* failed(
          "changed",
          "The downloaded file is not the file that the library names",
        );
      if (filled > 0) yield* write(piece);
    },
  );
  return { push, end };
}
