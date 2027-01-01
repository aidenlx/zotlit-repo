import { it } from "@effect/vitest";
import { Deferred, Effect, Queue } from "effect";
import { describe, expect } from "vitest";

import {
  libraryReadOnly,
  ROUGIER_ANNOTATIONS,
  rootOk,
  SERVER_ID,
} from "@zotlit/plugin-services/obsidian/zotero-local-api/__fixtures__/zotero-local-api.ts";

import type { AnnotationRepository } from "./service.ts";

import {
  collect,
  DRAFT,
  listUntil,
  nextChangeOf,
  REMEMBERED_KEY,
  setup,
  writable,
  scopedStack,
  zoteroLibrary,
} from "#__fixtures__/annotation-repository.ts";
import { deviceDisk } from "#__fixtures__/device-disk.ts";
import { expected } from "#__fixtures__/online-annotations.ts";

type Service = AnnotationRepository["Service"];
type ZoteroLibrary = ReturnType<typeof zoteroLibrary>;

const PDF = "RGRPDF24";
const MARK = "PUPR5FG5";
const OTHER_DATABASE = "Zzzz11119999";

const holdNextWrite = (zotero: ZoteroLibrary) => {
  const reached = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  zotero.answerNextWrite(async (request) => {
    reached.resolve();
    await release.promise;
    return zotero.answers.write(request);
  });
  return {
    reached: Effect.promise(() => reached.promise),
    release: release.resolve,
  };
};

const openDesktop = Effect.fnUntraced(function* ({
  zotero = zoteroLibrary(),
  ...options
}: Parameters<typeof writable>[2] & {
  zotero?: ZoteroLibrary;
} = {}) {
  const stack = yield* scopedStack;
  const desktop = yield* Effect.promise(() =>
    writable(stack, zotero.answers, options),
  );
  const { service, client, dbEvents, arrived } = desktop;
  const shown = (key = MARK) =>
    Effect.map(service.peek(PDF), (held) =>
      held?.value.annotations.find((record) => record.key === key),
    );
  return {
    ...desktop,
    zotero,
    shown,
    asks: Effect.gen(function* () {
      yield* arrived;
      return (yield* service.annotationState(MARK)).unsent?.kind;
    }),
    closeZotero: Effect.fnUntraced(function* (sql: string = "") {
      zotero.quit();
      client.sqlite.exec(sql);
      yield* service.probe;
      dbEvents.emit("changed");
      yield* listUntil(
        service,
        PDF,
        ({ source }) => source.kind === "zotero-db",
      );
    }),
    openZotero: Effect.gen(function* () {
      zotero.start();
      yield* service.refresh(PDF);
    }),
    openDatabase: Effect.fnUntraced(function* (serverID: string) {
      client.sqlite.exec(`
        update libraries set clientVersion = 1 where libraryID = 1;
        update settings set value = '${serverID}'
          where setting = 'localAPI' and key = 'serverID';`);
      dbEvents.emit("changed");
      yield* listUntil(
        service,
        PDF,
        ({ source }) =>
          source.kind === "zotero-db" && source.database.serverID === serverID,
      );
    }),
  };
});

describe("another Zotero database", () => {
  it.effect.each([
    {
      field: "comment",
      type: (service: Service) =>
        service.editTextField("comment", MARK, "First database"),
      drawn: { comment: "First database" },
    },
    {
      field: "tags",
      type: (service: Service) => service.editTags(MARK, ["first"]),
      drawn: { tags: ["first"] },
    },
  ])("hides the typed $field of the first one until it is back", (words) =>
    Effect.gen(function* () {
      const { service, shown, closeZotero, openDatabase, disk } =
        yield* openDesktop();
      yield* closeZotero();
      yield* words.type(service);
      const draftsOf = Effect.map(
        service.annotationState(MARK),
        ({ textDrafts, tagDraft, hidden }) => ({
          open: textDrafts.comment !== null || tagDraft !== null,
          hidden,
        }),
      );
      const announced = yield* Deferred.make<void>();
      yield* collect(service.annotationChanged, () =>
        Effect.flatMap(draftsOf, ({ hidden }) =>
          hidden ? Deferred.succeed(announced, undefined) : Effect.void,
        ),
      );

      yield* openDatabase(OTHER_DATABASE);
      yield* Deferred.await(announced);
      (yield* expected(draftsOf)).toEqual({ open: false, hidden: true });
      (yield* expected(shown())).toMatchObject({ comment: null, tags: [] });
      yield* service.saveTyped;
      expect(disk.records().map(({ target }) => target)).toEqual([SERVER_ID]);

      yield* openDatabase(SERVER_ID);
      (yield* expected(draftsOf)).toEqual({ open: true, hidden: false });
      (yield* expected(shown())).toMatchObject(words.drawn);
    }),
  );
});

describe("the local rows", () => {
  it.effect("come from Zotero again after a refresh once it is open", () =>
    Effect.gen(function* () {
      const { service, closeZotero, zotero } = yield* openDesktop();
      yield* closeZotero();
      zotero.start();
      const list = yield* service.refresh(PDF);
      expect(list?.source.kind).toBe("zotero-local-api");
    }),
  );

  it.effect("take an edit while ZotLit looks for Zotero the first time", () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = Promise.withResolvers<Response>();
      stack.defer(() => zotero.resolve(rootOk()));
      const { service } = yield* Effect.promise(() =>
        setup(stack, { root: () => zotero.promise }),
      );
      const hold = yield* service.hold([PDF]);
      stack.use(hold);
      yield* service.read(PDF);
      (yield* expected(service.patchColor(MARK, "#ff6666"))).toEqual({
        kind: "idle",
      });
    }),
  );

  it.effect(
    "of the database lose a mark that Zotero deleted after an edit",
    () =>
      Effect.gen(function* () {
        const { service, shown, closeZotero, arrived, zotero } =
          yield* openDesktop();
        yield* service.patchComment(MARK, "My words");
        yield* arrived;
        zotero.eraseInZotero(MARK);
        yield* closeZotero(`
        update libraries set clientVersion = 39 where libraryID = 1;
        delete from itemAnnotations where itemID = 48;
        delete from items where itemID = 48;`);
        (yield* expected(shown())).toBeUndefined();
      }),
  );

  it.effect("keep what Zotero saved last when Zotero closes", () =>
    Effect.gen(function* () {
      const { service, arrived, zotero, client, db } = yield* openDesktop();
      db.refresh.mockImplementation(async () => {
        client.sqlite.exec(`
          update libraries set clientVersion = 39 where libraryID = 1;
          update itemAnnotations set color = '#ff6666', comment = 'In Zotero'
            where itemID = 48;`);
      });
      yield* service.patchColor(MARK, "#ff6666");
      yield* arrived;
      yield* service.refresh(PDF);
      zotero.quit();
      yield* service.probe;
      const { annotations } = yield* listUntil(
        service,
        PDF,
        ({ source }) => source.kind === "zotero-db",
      );
      const mark = annotations.find(({ key }) => key === MARK);
      expect(mark).toMatchObject({ color: "#ff6666", comment: "In Zotero" });
    }),
  );

  it.effect("keep what Zotero saved last until the database has it", () =>
    Effect.gen(function* () {
      const { service, shown, arrived, closeZotero, client, dbEvents } =
        yield* openDesktop();
      yield* service.patchColor(MARK, "#ff6666");
      yield* arrived;
      yield* service.refresh(PDF);
      yield* closeZotero();
      (yield* expected(shown())).toMatchObject({ color: "#ff6666" });

      client.sqlite.exec(`
        update libraries set clientVersion = 39 where libraryID = 1;
        update itemAnnotations set color = '#5fb236' where itemID = 48;`);
      const announced = yield* nextChangeOf(service);
      dbEvents.emit("changed");
      yield* announced;
      (yield* expected(shown())).toMatchObject({ color: "#5fb236" });
    }),
  );

  it.effect("of the database have the version that Zotero has", () =>
    Effect.gen(function* () {
      const IN_DATABASE = 29;
      const { service, closeZotero, arrived, zotero, requests } =
        yield* openDesktop({
          zotero: zoteroLibrary(
            ROUGIER_ANNOTATIONS.map((mark) =>
              mark.key === MARK ? { ...mark, version: IN_DATABASE } : mark,
            ),
          ),
        });
      yield* closeZotero();
      yield* service.patchColor(MARK, "#ff6666");
      zotero.start();
      const before = requests.length;
      yield* arrived;
      expect(
        requests
          .slice(before)
          .flatMap(({ method, url }) =>
            url.pathname.endsWith(`items/${MARK}`) || method !== "GET"
              ? [method]
              : [],
          ),
      ).toEqual(["GET", "POST"]);
    }),
  );
});

it.effect(
  "sends the words typed while a mark that the user keeps is made again",
  () =>
    Effect.gen(function* () {
      const { service, arrived, zotero, adjustLayerClock } =
        yield* openDesktop();
      yield* service.editTextField("comment", MARK, "First words");
      zotero.eraseInZotero(MARK);
      yield* arrived;
      const { reached, release } = holdNextWrite(zotero);
      yield* service.retryWrite(MARK);
      yield* adjustLayerClock("1 second");
      yield* reached;
      yield* service.editTextField("comment", MARK, "First words and more");
      release();
      yield* service.submitTextField("comment", MARK);
      yield* arrived;
      expect(zotero.added()).toMatchObject([
        { comment: "First words and more" },
      ]);
    }),
);

it.effect(
  "shows a mark that the user keeps once, under its new key, while its editor is open",
  () =>
    Effect.gen(function* () {
      const { service, arrived, zotero, shown } = yield* openDesktop();
      const listed = Effect.map(service.refresh(PDF), (list) =>
        list!.annotations.map(({ key, comment }) => ({ key, comment })),
      );
      const before = yield* listed;
      yield* service.editTextField("comment", MARK, "My words");
      zotero.eraseInZotero(MARK);
      yield* arrived;
      yield* service.retryWrite(MARK);
      yield* arrived;
      const { key } = zotero.added()[0]!;

      (yield* expected(listed)).toEqual(
        before.map((mark) =>
          mark.key === MARK ? { key, comment: "My words" } : mark,
        ),
      );
      (yield* expected(shown(key))).toMatchObject({ formerKeys: [MARK] });
      const { textDrafts } = yield* service.annotationState(key);
      expect(textDrafts.comment).toMatchObject({ text: "My words" });
    }),
);

it.effect(
  "asks about words on a deleted mark after a restart, and Undo brings back what the user discarded",
  () =>
    Effect.gen(function* () {
      const before = yield* openDesktop();
      yield* before.service.patchComment(MARK, "My words");
      before.zotero.eraseInZotero(MARK);
      (yield* expected(before.asks)).toBe("deleted-in-zotero");

      const { service, arrived, shown, asks } = yield* openDesktop(before);
      (yield* expected(asks)).toBe("deleted-in-zotero");
      const asked = yield* shown();
      expect(asked).toMatchObject({ comment: "My words" });

      yield* service.openHistory(PDF);
      yield* service.discardConflict(MARK, asked!);
      yield* arrived;
      (yield* expected(shown())).toBeUndefined();
      yield* service.undo(PDF);
      yield* arrived;
      expect(before.zotero.added()).toMatchObject([{ comment: "My words" }]);
    }),
);

it.effect("saves a tag added while the save before it is on its way", () =>
  Effect.gen(function* () {
    const { service, arrived, zotero, adjustLayerClock } = yield* openDesktop();
    const { reached, release } = holdNextWrite(zotero);
    yield* service.editTags(MARK, ["first"]);
    yield* adjustLayerClock("1 second");
    yield* reached;
    yield* service.editTags(MARK, ["first", "second"]);
    release();
    yield* arrived;
    expect(zotero.at(MARK)?.tags).toEqual(["first", "second"]);
  }),
);

it.effect(
  "sends a color one time when the last view of the PDF closes during the send",
  () =>
    Effect.gen(function* () {
      const { service, arrived, zotero, requests, held, adjustLayerClock } =
        yield* openDesktop();
      const { reached, release } = holdNextWrite(zotero);
      yield* service.patchColor(MARK, "#ff6666");
      yield* adjustLayerClock("1 second");
      yield* reached;
      held[Symbol.dispose]();
      yield* adjustLayerClock("1 second");
      release();
      yield* arrived;
      expect(zotero.at(MARK)?.color).toBe("#ff6666");
      expect(requests.filter(({ method }) => method !== "GET")).toHaveLength(1);
    }),
);

it.effect("asks about a delete with what the local Zotero has now", () =>
  Effect.gen(function* () {
    const { service, arrived, zotero, shown } = yield* openDesktop();
    const { text, position, pageLabel } = (yield* shown())!;
    yield* service.deleteAnnotation(MARK);
    zotero.changeInZotero(MARK, {
      comment: "theirs",
      color: "#5fb236",
      tags: ["theirs"],
    });
    yield* arrived;
    (yield* expected(service.mutationFor(MARK))).toEqual({
      kind: "conflict",
      conflict: {
        write: "delete",
        attempted: null,
        fresh: {
          comment: "theirs",
          color: "#5fb236",
          text,
          position,
          pageLabel,
          tags: ["theirs"],
        },
      },
    });
  }),
);

it.effect(
  "keeps both texts once when Zotero changes the comment again during the question",
  () =>
    Effect.gen(function* () {
      const { service, arrived, asks, zotero } = yield* openDesktop();
      yield* service.patchComment(MARK, "mine");
      zotero.changeInZotero(MARK, { comment: "theirs" });
      (yield* expected(asks)).toBe("question");

      zotero.changeInZotero(MARK, { comment: "theirs and more" });
      yield* service.refresh(PDF);
      (yield* expected(service.mutationFor(MARK))).toEqual({
        kind: "conflict",
        conflict: {
          write: "comment",
          attempted: "mine",
          fresh: "theirs and more",
        },
      });

      yield* service.keepBothComments(MARK);
      yield* arrived;
      expect(zotero.at(MARK)?.comment).toBe("mine\n\ntheirs and more");
    }),
);

it.effect(
  "tells that a picture changed after the user recolors a drawing and moves an area",
  () =>
    Effect.gen(function* () {
      const [DRAWING, AREA] = ["TYY6Z6ZF", "FDRFQ7C2"];
      const { service, arrived, dbEvents } = yield* openDesktop();
      const told = yield* Queue.unbounded<string>();
      yield* collect(service.excerptPixelsChanged, ({ record }) =>
        Queue.offer(told, record.key),
      );

      yield* service.patchColor(DRAWING, "#ff6666");
      yield* arrived;
      dbEvents.emit("changed");
      (yield* expected(Queue.take(told))).toBe(DRAWING);

      const moved = { pageIndex: 1, rects: [[48, 395, 610, 743]] };
      yield* service.patchGeometry(
        AREA,
        { position: moved, sortIndex: "00001|001860|00048" },
        "pointer",
      );
      yield* arrived;
      dbEvents.emit("changed");
      (yield* expected(Queue.take(told))).toBe(AREA);
    }),
);

it.effect(
  "asks one time for the permission of three marks, and one approval sends them all",
  () =>
    Effect.gen(function* () {
      const { service, arrived, adjustLayerClock, ...desktop } =
        yield* openDesktop({ key: undefined });
      const { localApiService, requests, zotero } = desktop;
      const asked: string[] = [];
      yield* collect(service.writeConflicts, ({ annotationKey, unsent }) =>
        Effect.sync(() => {
          if (unsent?.kind === "refused") asked.push(annotationKey);
        }),
      );
      const windows = () =>
        requests.filter(({ url }) => url.pathname.endsWith("/authorize"));

      for (const comment of ["one", "two", "three"])
        yield* service.createAnnotation(PDF, { ...DRAFT, comment });
      for (let second = 0; second < 5; second++)
        yield* adjustLayerClock("1 second");
      expect(asked).toHaveLength(1);
      expect(windows()).toHaveLength(0);
      expect(zotero.added()).toHaveLength(0);

      yield* localApiService.authorize;
      yield* arrived;
      expect(windows()).toHaveLength(1);
      expect(zotero.added().map(({ comment }) => comment)).toEqual([
        "one",
        "two",
        "three",
      ]);
    }),
);

it.effect("tells a question that comes before any list was read", () =>
  Effect.gen(function* () {
    const zotero = zoteroLibrary();
    const disk = deviceDisk();
    const first = yield* openDesktop({ zotero, disk });
    yield* first.closeZotero();
    yield* first.service.patchComment(MARK, "mine");
    yield* Effect.promise(() => first.closeRepository());

    zotero.changeInZotero(MARK, { comment: "theirs" });
    const stack = yield* scopedStack;
    const { service, arrived } = yield* Effect.promise(() =>
      setup(stack, zotero.answers, { key: REMEMBERED_KEY, disk }),
    );
    const told = yield* Queue.unbounded<string>();
    yield* collect(service.writeConflicts, ({ annotationKey }) =>
      Queue.offer(told, annotationKey),
    );
    zotero.start();
    yield* arrived;
    (yield* expected(Queue.take(told))).toBe(MARK);
  }),
);

it.effect(
  "keeps each letter typed after the library became read-only, and sends them when it is editable again",
  () =>
    Effect.gen(function* () {
      const { service, arrived, zotero, requests, shown, adjustLayerClock } =
        yield* openDesktop();
      const capabilities = yield* Queue.unbounded<string>();
      yield* collect(service.capabilityChanges, () =>
        Effect.flatMap(service.capabilityFor(PDF), ({ kind }) =>
          Queue.offer(capabilities, kind),
        ),
      );
      const announced = (awaited: string) =>
        Queue.take(capabilities).pipe(
          Effect.repeat({ until: (kind) => kind === awaited }),
        );
      zotero.answerNextWrite(() => libraryReadOnly());
      yield* service.editTextField("comment", MARK, "Words");
      yield* adjustLayerClock("1 second");
      yield* announced("read-only");

      const sent = requests.length;
      yield* service.editTextField("comment", MARK, "Words and more");
      yield* service.submitTextField("comment", MARK);
      yield* adjustLayerClock("10 seconds");
      (yield* expected(shown())).toMatchObject({ comment: "Words and more" });
      const { unsent } = yield* service.annotationState(MARK);
      expect(unsent).toMatchObject({ kind: "refused" });
      expect(requests.slice(sent)).toEqual([]);

      yield* service.probe;
      yield* announced("writable");
      yield* arrived;
      expect(zotero.at(MARK)?.comment).toBe("Words and more");
    }),
);
