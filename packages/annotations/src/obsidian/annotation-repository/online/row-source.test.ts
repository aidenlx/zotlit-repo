import { it } from "@effect/vitest";
import { Effect, Fiber, Option, Queue, Stream, SubscriptionRef } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import type { RowSource, SourceRows } from "./lists.ts";
import { ownRecord } from "./lists.ts";
import { annotationUnits, drawnRecord } from "./units.ts";

import { nextChangeOf } from "#__fixtures__/annotation-repository.ts";
import {
  expected,
  onlineRepository,
} from "#__fixtures__/online-annotations.ts";
import {
  answeredBy,
  departed,
  isSendable,
} from "#core/unsent-annotation/answers.ts";

const PDF = "SOURCEPD";
const OTHER_PDF = "OTHERPDF";
const NOTE = "SOURCENT";
const SERVER = "server-of-this-computer";
const SOURCE = { kind: "zotero-local-api", serverID: SERVER } as const;

const rowsAt = (libraryVersion: number, comment: string): SourceRows => {
  const contentType = "application/pdf";
  const fields = annotationUnits({
    mark: {
      position: '{"pageIndex":0,"rects":[[1,2,3,4]]}',
      sortIndex: "00000|000001|00002",
      pageLabel: "1",
      text: "",
    },
    color: "#ffd400",
    comment,
    tags: [],
  });
  const base = ownRecord({ key: NOTE, type: "note", attachmentKey: PDF });
  const row = {
    record: drawnRecord(base, fields, contentType),
    copy: { version: libraryVersion, fields, trashed: false },
  };
  return {
    source: SOURCE,
    contentType,
    target: SERVER,
    libraryVersion,
    byKey: new Map([[NOTE, row]]),
  };
};

const sourceOf = Effect.fnUntraced(function* (first: SourceRows) {
  const present = yield* SubscriptionRef.make(first);
  const pictures =
    yield* Queue.unbounded<Stream.Success<RowSource["excerptPixelsChanged"]>>();
  const rows: RowSource = {
    rowsOf: () => SubscriptionRef.get(present),
    isBehind: () => false,
    tellPictures: () => Effect.void,
    beforeRefresh: Effect.void,
    changes: SubscriptionRef.changes(present).pipe(
      Stream.drop(1),
      Stream.map(() => undefined),
    ),
    excerptPixelsChanged: Stream.fromQueue(pictures),
  };
  return {
    rows,
    pictures,
    give: (next: SourceRows) => SubscriptionRef.set(present, next),
  };
});

it.effect(
  "keeps a change for the Zotero of the source until its rows cover it",
  () =>
    Effect.gen(function* () {
      const { rows, give } = yield* sourceOf(rowsAt(3, "before"));
      const { service, unsent, disk } = yield* onlineRepository({ rows });
      yield* service.hold([PDF]);
      const comment = Effect.map(
        service.peek(PDF),
        (held) => held?.value.annotations[0]?.comment,
      );
      const giveAndWait = Effect.fnUntraced(function* (next: SourceRows) {
        const announced = yield* nextChangeOf(service);
        yield* give(next);
        yield* announced;
      });
      (yield* expected(service.read(PDF))).toMatchObject({ source: SOURCE });

      yield* service.patchComment(NOTE, "mine");
      expect(disk.records()).toMatchObject([{ target: SERVER, key: NOTE }]);

      yield* unsent.change(
        { target: SERVER, key: NOTE, replicaVersion: 0 },
        (record) => {
          if (!isSendable(record!)) throw new Error("Nothing to send");
          const { fields } = rowsAt(5, "mine").byKey.get(NOTE)!.copy;
          const item = { version: 5, fields, trashed: false };
          return answeredBy(departed(record), {
            step: "save",
            answer: { kind: "item", item },
          });
        },
      );
      yield* giveAndWait(rowsAt(4, "before"));
      (yield* expected(comment)).toBe("mine");
      expect(disk.records()).toHaveLength(1);

      yield* giveAndWait(rowsAt(6, "changed in Zotero"));
      (yield* expected(comment)).toBe("changed in Zotero");
      expect(disk.records()).toEqual([]);
    }),
);

it.effect("asks what the user may change for each PDF", () =>
  Effect.gen(function* () {
    const { rows } = yield* sourceOf(rowsAt(3, "before"));
    const readOnly = { kind: "read-only", reason: "server-changed" } as const;
    const { service } = yield* onlineRepository({
      rows,
      capabilityOf: (attachmentKey) =>
        attachmentKey === PDF ? readOnly : { kind: "writable" },
    });
    (yield* expected(service.capabilityFor(PDF))).toEqual(readOnly);
    (yield* expected(service.capabilityFor(OTHER_PDF))).toEqual({
      kind: "writable",
    });
  }),
);

it.effect("tells which pictures the source changed", () =>
  Effect.gen(function* () {
    const first = rowsAt(3, "before");
    const { rows, pictures } = yield* sourceOf(first);
    const { service } = yield* onlineRepository({ rows });
    const picture = { record: first.byKey.get(NOTE)!.record, source: SOURCE };
    yield* Queue.offer(pictures, picture);

    const told = yield* service.excerptPixelsChanged.pipe(
      Stream.take(1),
      Stream.runCollect,
      Effect.timeoutOption("1 second"),
      Effect.forkChild({ startImmediately: true }),
    );
    yield* TestClock.adjust("1 second");
    (yield* expected(Fiber.join(told))).toEqual(Option.some([picture]));
  }),
);
