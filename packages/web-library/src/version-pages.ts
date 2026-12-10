import { Effect, Schema, Stream } from "effect";

import { onlineReadLimits } from "@zotlit/shared/worker-memory";

import { messageOf, ReplicaStorageError } from "./errors.ts";

const isReplicaStorageError = Schema.is(ReplicaStorageError);

export class VersionMapInvalid extends Schema.TaggedError<
  VersionMapInvalid,
  { readonly brand: unique symbol }
>()("VersionMapInvalid", { message: Schema.String }) {}

export interface VersionPages {
  readonly pageBytes: number;
  readonly begin: () => void;
  readonly append: (page: Readonly<Record<string, number>>) => void;
}

export function readVersionPages<E>(
  body: Stream.Stream<Uint8Array, E>,
  sink: VersionPages,
): Effect.Effect<void, E | ReplicaStorageError | VersionMapInvalid> {
  const decoder = new TextDecoder();
  let opened = false;
  let closed = false;
  let quoted = false;
  let escaped = false;
  let afterComma = false;
  let field = "";
  let page = "";
  const bad = () => new SyntaxError("Invalid version map");
  function flush() {
    if (!page) return;
    const values = JSON.parse(`{${page}}`) as Record<string, number>;
    if (!Object.values(values).every(Number.isSafeInteger)) throw bad();
    sink.append(values);
    page = "";
  }
  const whitespace = (c: string) =>
    c === " " || c === "\t" || c === "\n" || c === "\r";
  function parse(text: string) {
    for (const char of text) {
      if (!opened || closed) {
        if (whitespace(char)) continue;
        if (opened || char !== "{") throw bad();
        opened = true;
      } else if (!quoted && (char === "," || char === "}")) {
        if (field) {
          page += (page ? "," : "") + field;
          if (page.length >= sink.pageBytes / 4) flush();
        } else if (char === "," || afterComma) throw bad();
        field = "";
        afterComma = char === ",";
        closed = char === "}";
      } else {
        if (!quoted && (char === "{" || char === "[")) throw bad();
        if (!field && whitespace(char)) continue;
        field += char;
        if (field.length > onlineReadLimits.versionEntryChars)
          throw new RangeError(
            "A version entry exceeds the Worker memory budget",
          );
        if (escaped) escaped = false;
        else if (quoted && char === "\\") escaped = true;
        else if (char === '"') quoted = !quoted;
      }
    }
  }
  const step = (run: () => void) =>
    Effect.try({
      try: run,
      catch: (thrown) =>
        isReplicaStorageError(thrown)
          ? thrown
          : VersionMapInvalid.make({ message: messageOf(thrown) }),
    });
  return step(() => sink.begin()).pipe(
    Effect.andThen(
      Stream.runForEach(body, (value) =>
        step(() => {
          for (let i = 0; i < value.length; i += sink.pageBytes) {
            parse(
              decoder.decode(value.subarray(i, i + sink.pageBytes), {
                stream: true,
              }),
            );
          }
        }),
      ),
    ),
    Effect.andThen(
      step(() => {
        parse(decoder.decode());
        if (!closed) throw bad();
        flush();
      }),
    ),
  );
}
