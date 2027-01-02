import type {
  ServerCopy,
  Target,
  UnitFields,
  UnsentAnnotation,
} from "#core/unsent-annotation/model.ts";
import type { UnsentStoreFailed } from "#obsidian/annotation-repository/online/unsent-annotations.ts";
import type { SendTarget } from "#obsidian/annotation-repository/online/send-target.ts";
import type { Scope } from "effect";
import { Effect, Layer } from "effect";
import type { HttpClient } from "effect/http";
import { assert, expect } from "vitest";

import { layerFakeFetch } from "@zotlit/plugin-kernel/__fixtures__/fake-fetch.ts";
import type { ItemData } from "@zotlit/zotero-api";

import { deviceDisk } from "#__fixtures__/device-disk.ts";
import { statusOf, wordOf } from "#core/unsent-annotation/delivery.ts";
import {
  answered,
  edited,
  erased,
  retried,
  undeleted,
} from "#core/unsent-annotation/gestures.ts";
import { markOf } from "#core/unsent-annotation/mark.ts";
import {
  created,
  nextStep,
  shownFields,
} from "#core/unsent-annotation/model.ts";
import { randomAnnotationKey } from "#core/unsent-annotation/new-key.ts";
import { storedForm } from "#core/unsent-annotation/stored-form.ts";
import {
  layerUnsentSender,
  UnsentSender,
} from "#obsidian/annotation-repository/online/sender.ts";
import { annotationUnits, tagsOf } from "#obsidian/annotation-repository/online/units.ts";
import {
  layerUnsentAnnotations,
  UnsentAnnotations,
} from "#obsidian/annotation-repository/online/unsent-annotations.ts";

export const PDF = "RGRPDF24";

export interface ContractZotero {
  readonly target: Target;
  readonly sendTarget: SendTarget;
  readonly http?: Layer.Layer<HttpClient.HttpClient>;
  readonly wake: Effect.Effect<void>;
  readonly tick: Effect.Effect<void>;
  item(key: string): Effect.Effect<ServerCopy | null>;
  trash(key: string): Effect.Effect<void>;
  renameTag(from: string, to: string): Effect.Effect<void>;
  readonly loseNextAnswer: Effect.Effect<void>;
  staysAfterSync(key: string): Effect.Effect<boolean>;
  readonly makeCollection: Effect.Effect<string>;
  makeItem(
    data: Pick<ItemData, "itemType"> & Partial<ItemData>,
  ): Effect.Effect<string>;
  addTag(key: string, tag: string): Effect.Effect<void>;
  addToCollection(key: string, collection: string): Effect.Effect<void>;
  readonly makeGroupFile: Effect.Effect<string>;
  /** In seconds, as this Zotero shows it for the file. */
  lastRead(attachmentKey: string): Effect.Effect<number | null>;
  /** Zotero 10 serves no synced settings. */
  readonly hasSettings: boolean;
  /** Zotero 9 has no Local API that writes. */
  readonly hasWrites: boolean;
}

export const NO_HTTP = layerFakeFetch(() => {
  throw new Error("This target sends through its own service");
});
const TICKS = 2000;

export const openSender = Effect.fnUntraced(function* (zotero: ContractZotero) {
  const { target, sendTarget, http = NO_HTTP } = zotero;
  const services = yield* Layer.build(
    layerUnsentSender(sendTarget).pipe(
      Layer.provideMerge(layerUnsentAnnotations(deviceDisk().open)),
      Layer.provide(http),
    ),
  );
  const unsent = yield* UnsentAnnotations.pipe(Effect.provideContext(services));
  const sender = yield* UnsentSender.pipe(Effect.provideContext(services));

  const until = Effect.fnUntraced(function* (done: Effect.Effect<boolean>) {
    for (let ticks = 0; !(yield* done); ticks++) {
      assert(ticks < TICKS, "This state did not come");
      yield* zotero.tick;
    }
  });
  const record = Effect.map(
    unsent.records,
    (records) => records.findLast(({ wish }) => wish.kind !== "absent")!,
  );
  const change = Effect.fnUntraced(function* (
    where: { readonly key: string; readonly attachmentKey: string },
    event: (record: UnsentAnnotation | null) => UnsentAnnotation | null,
  ) {
    yield* sender.touched(where);
    yield* unsent.change({ target, key: where.key, replicaVersion: 0 }, event);
  });
  const gesture = (event: Gesture) =>
    Effect.flatMap(record, (held) => change(held, (now) => now && event(now)));
  const status = Effect.gen(function* () {
    const held = yield* record;
    const state = yield* sender.state;
    return statusOf(held, wordOf(state, held));
  });

  return {
    unsent,
    record,
    status,
    gesture,
    create: Effect.fnUntraced(function* (
      fields: UnitFields,
      attachmentKey: string = PDF,
    ) {
      const key = randomAnnotationKey(attachmentKey);
      const identity = { key, target, attachmentKey, type: "highlight" } as const;
      yield* change(identity, () => created(identity, fields));
      return { key, identity };
    }),
    undelete: Effect.fnUntraced(function* (
      identity: Parameters<typeof undeleted>[0],
      fields: UnitFields,
    ) {
      yield* change(identity, (held) => undeleted(identity, held, fields));
    }),
    settled: until(
      Effect.map(unsent.records, (records) =>
        records.every((held) => nextStep(held) === null),
      ),
    ),
    unanswered: Effect.andThen(
      until(
        Effect.map(sender.state, ({ line }) => line?.why === "offline"),
      ),
      zotero.wake,
    ),
    refused: Effect.gen(function* () {
      yield* until(Effect.map(status, (now) => now?.kind === "refused"));
      return yield* status;
    }),
    tryAgain: gesture((held) => retried(held)),
  };
});

export const aMark = (
  part: Partial<{
    comment: string;
    text: string;
    pageLabel: string;
    tag: string;
  }> = {},
): UnitFields =>
  annotationUnits({
    mark: {
      position: '{"pageIndex":0,"rects":[[100,700,200,712]]}',
      sortIndex: "00000|000000|00000",
      pageLabel: part.pageLabel ?? "iv",
      text: part.text ?? "The quote",
    },
    color: "#ffd400",
    comment: part.comment ?? "First words",
    tags: part.tag ? [{ name: part.tag, type: 0 }] : [],
  });

type Gesture = (record: UnsentAnnotation) => UnsentAnnotation;
const BESIDE = { row: null, turnedDown: false };
export const typed =
  (to: string): Gesture =>
  (record) => {
    const from = shownFields(record, BESIDE)?.comment ?? null;
    return edited(record, { unit: "comment", from, to }, BESIDE)!;
  };
const erase: Gesture = (record) => erased(record, null);

const TEXTS = {
  "a space at the end": "words ",
  "a new line at the end": "words\n",
  "a decomposed letter": "Cafe\u0301",
  "a control character": "wo\u0001rds",
  "the null character": "wo\0rds",
};

type Case = (
  zotero: ContractZotero,
) => Effect.Effect<void, UnsentStoreFailed, Scope.Scope>;

export const CONTRACT: Readonly<Record<string, Case>> = {
  "stores each field of a new annotation as ZotLit expects": Effect.fnUntraced(
    function* (zotero) {
      const { create, settled } = yield* openSender(zotero);
      for (const [name, text] of Object.entries(TEXTS)) {
        const { key } = yield* create(
          aMark({ comment: text, text, tag: text }),
        );
        yield* settled;
        const item = yield* zotero.item(key);
        const form = storedForm(zotero.target, "text", text)!;
        const tag = storedForm(zotero.target, "tag", text)!;
        const fields = aMark({ comment: form, text: form, tag });
        expect(item, name).toMatchObject({ trashed: false, fields });
      }
    },
  ),

  "keeps a page label with a null character out of the quote":
    Effect.fnUntraced(function* (zotero) {
      const { create, settled } = yield* openSender(zotero);
      const pageLabel = storedForm(zotero.target, "text", "1\u00002")!;
      const { key } = yield* create(aMark({ pageLabel }));
      yield* settled;
      const { fields } = (yield* zotero.item(key))!;
      expect(markOf(fields)).toMatchObject({ pageLabel, text: "The quote" });
    }),

  "keeps a change in Zotero beside a change of the user": Effect.fnUntraced(
    function* (zotero) {
      const { create, settled, gesture } = yield* openSender(zotero);
      const [before, after, own] = ["contract a", "contract b", "contract c"];
      const { key } = yield* create(aMark({ tag: before }));
      yield* settled;

      yield* zotero.renameTag(before, after);
      yield* gesture(
        (record) =>
          edited(record, { unit: `tag:${own}`, from: null, to: "0" }, BESIDE)!,
      );
      yield* settled;

      const { fields } = (yield* zotero.item(key))!;
      expect(tagsOf(fields).map(({ name }) => name)).toEqual([after, own]);
    },
  ),

  "asks about words for an annotation in the trash, and restores it":
    Effect.fnUntraced(function* (zotero) {
      const { create, settled, gesture, record } = yield* openSender(zotero);
      const { key } = yield* create(aMark());
      yield* settled;

      yield* zotero.trash(key);
      yield* gesture(typed("Second words"));
      yield* settled;
      const question = yield* record;
      expect(question).toMatchObject({ wish: { kind: "deleted-there" } });
      const trashed = yield* zotero.item(key);
      expect(trashed).toMatchObject({
        trashed: true,
        fields: { comment: "First words" },
      });

      yield* gesture((held) => answered(held, "mine"));
      yield* settled;
      const restored = yield* zotero.item(key);
      expect(restored).toMatchObject({
        trashed: false,
        fields: aMark({ comment: "Second words" }),
      });
    }),

  "deletes an annotation, and brings it back for good": Effect.fnUntraced(
    function* (zotero) {
      const { create, settled, gesture, undelete, record } =
        yield* openSender(zotero);
      const { key, identity } = yield* create(aMark());
      yield* settled;
      yield* gesture(erase);
      yield* settled;
      const erasedItem = yield* zotero.item(key);
      expect(erasedItem).toBeNull();

      yield* undelete(identity, aMark());
      yield* settled;
      const back = yield* record;
      const item = yield* zotero.item(back.key);
      expect(item).toMatchObject({ trashed: false, fields: aMark() });
      const stays = yield* zotero.staysAfterSync(back.key);
      expect(stays).toBe(true);
    },
  ),

  "finds out what each request with no answer did": Effect.fnUntraced(
    function* (zotero) {
      const { unsent, create, settled, gesture, unanswered, record } =
        yield* openSender(zotero);
      yield* zotero.loseNextAnswer;
      const { key } = yield* create(aMark());
      yield* unanswered;
      yield* settled;
      const made = yield* zotero.item(key);
      expect(made).toMatchObject({ fields: aMark() });
      const afterCreate = yield* record;
      expect(afterCreate).toMatchObject({ key, server: made });

      yield* zotero.loseNextAnswer;
      yield* gesture(typed("Second words"));
      yield* unanswered;
      yield* settled;
      const changed = yield* zotero.item(key);
      expect(changed).toMatchObject({ fields: { comment: "Second words" } });
      const afterChange = yield* record;
      expect(afterChange).toMatchObject({
        server: changed,
        wish: { changes: {} },
      });

      yield* zotero.loseNextAnswer;
      yield* gesture(erase);
      yield* unanswered;
      yield* settled;
      const gone = yield* zotero.item(key);
      expect(gone).toBeNull();
      const hidden = yield* unsent.find(zotero.target, key);
      expect(hidden).toMatchObject({
        wish: { kind: "absent" },
        libraryVersion: changed!.version + 1,
      });
    },
  ),

  "tells that a PDF is not in Zotero": Effect.fnUntraced(function* (zotero) {
    const { create, refused } = yield* openSender(zotero);
    yield* create(aMark(), "ZZZZ2222");
    const status = yield* refused;
    expect(status).toMatchObject({
      refusal: { kind: "pdf-not-in-zotero" },
    });
  }),
};
