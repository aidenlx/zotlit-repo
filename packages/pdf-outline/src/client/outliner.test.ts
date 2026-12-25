import { expect, it } from "@effect/vitest";
import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { readFile } from "node:fs/promises";
import { deflateRawSync } from "node:zlib";

import { encodeRecord } from "@zotlit/db/pdf-record";

import { makeOutliner } from "./outliner.ts";

import { taggedRecord } from "#__fixtures__/records.ts";
import { serveOutlines } from "#worker/serve.ts";

const modelFile = (name: string) =>
  Effect.promise(
    async () =>
      new Uint8Array(
        await readFile(new URL(`../../model/${name}`, import.meta.url)),
      ),
  );

const PARTS = encodeRecord(taggedRecord()).map(
  (part) => new Uint8Array(deflateRawSync(part)),
);
const ENTRIES = [
  {
    title: "A heading that only the tag tells",
    level: 1,
    pageIndex: 0,
    top: 740,
  },
];

const outlinerFixture = Effect.gen(function* () {
  const log: string[] = [];
  const outliner = yield* makeOutliner({
    workerSource: Effect.succeed(new Blob()),
    modelFiles: Effect.all(
      {
        wasm: modelFile("pageline.wasm"),
        net: modelFile("net.bin"),
        tree: modelFile("tree.bin"),
      },
      { concurrency: 1 },
    ),
    spawn: () => {
      log.push("start");
      const { port1, port2 } = new MessageChannel();
      serveOutlines(port2);
      return {
        onerror: null,
        postMessage: port1.postMessage.bind(port1),
        terminate: () => {
          log.push("stop");
          port1.close();
        },
      };
    },
  });
  const parts = Effect.sync(() => {
    log.push("read");
    return PARTS.map((part) => part.slice());
  });
  return { log, outliner, parts };
});

it.effect(
  "generates the outline of a PDF one time, and stops the worker when it is idle",
  Effect.fnUntraced(function* () {
    const { log, outliner, parts } = yield* outlinerFixture;
    const outlines = yield* Effect.all(
      [outliner.generate("a", parts), outliner.generate("a", parts)],
      { concurrency: "unbounded" },
    );
    expect(outlines).toEqual([ENTRIES, ENTRIES]);
    yield* outliner.generate("b", parts);
    expect(log).toEqual(["start", "read", "read"]);

    yield* TestClock.adjust("1 minute");
    expect(log).toEqual(["start", "read", "read", "stop"]);
  }),
);

it.effect(
  "stops the worker with the PDF that is closed, and reads the next PDF in a new one",
  Effect.fnUntraced(function* () {
    const { log, outliner, parts } = yield* outlinerFixture;
    const reading = yield* Deferred.make<void>();
    const closed = yield* outliner
      .generate(
        "a",
        Effect.andThen(Deferred.succeed(reading, undefined), Effect.never),
      )
      .pipe(Effect.forkChild);
    yield* Deferred.await(reading);
    yield* Fiber.interrupt(closed);
    expect(log).toEqual(["start", "stop"]);

    const next = yield* outliner.generate("b", parts);
    expect(next).toEqual(ENTRIES);
  }),
);

it.effect(
  "tells why a record gives no outline, and reads the next PDF",
  Effect.fnUntraced(function* () {
    const { outliner, parts } = yield* outlinerFixture;
    const failure = yield* outliner
      .generate("a", Effect.succeed([new Uint8Array(deflateRawSync("{"))]))
      .pipe(Effect.flip);
    expect(failure.message).toMatch(/JSON/);

    const next = yield* outliner.generate("b", parts);
    expect(next).toEqual(ENTRIES);
  }),
);
