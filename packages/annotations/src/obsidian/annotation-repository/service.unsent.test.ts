import { it } from "@effect/vitest";
import { Deferred, Effect } from "effect";
import { describe, expect } from "vitest";

import type { WireAnnotation } from "@zotlit/plugin-services/obsidian/zotero-local-api/__fixtures__.ts";
import {
  ROUGIER_ANNOTATIONS,
  rootOk,
  SERVER_ID,
} from "@zotlit/plugin-services/obsidian/zotero-local-api/__fixtures__.ts";

import type { AnnotationRepository } from "./service.ts";

import {
  collect,
  listUntil,
  NEW_DESKTOP,
  scopedStack,
  zoteroLibrary,
} from "#__fixtures__/annotation-repository.ts";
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

const openDesktop = Effect.fnUntraced(function* (
  seed: readonly WireAnnotation[] = ROUGIER_ANNOTATIONS,
  options: Parameters<typeof NEW_DESKTOP.writable>[2] = {},
) {
  const stack = yield* scopedStack;
  const zotero = zoteroLibrary(seed);
  const desktop = yield* Effect.promise(() =>
    NEW_DESKTOP.writable(stack, zotero.answers, options),
  );
  const { service, client, dbEvents } = desktop;
  const shown = (key = MARK) =>
    Effect.map(service.peek(PDF), (held) =>
      held?.value.annotations.find((record) => record.key === key),
    );
  return {
    ...desktop,
    zotero,
    shown,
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
      client.sqlite.exec(
        `update settings set value = '${serverID}' where setting = 'localAPI' and key = 'serverID'`,
      );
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
        NEW_DESKTOP.setup(stack, { root: () => zotero.promise }),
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

  it.effect("of the database have the version that Zotero has", () =>
    Effect.gen(function* () {
      const IN_DATABASE = 29;
      const { service, closeZotero, arrived, zotero, requests } =
        yield* openDesktop(
          ROUGIER_ANNOTATIONS.map((mark) =>
            mark.key === MARK ? { ...mark, version: IN_DATABASE } : mark,
          ),
        );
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
      const { service, arrived, zotero } = yield* openDesktop();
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
      const { textDrafts } = yield* service.annotationState(key);
      expect(textDrafts.comment).toMatchObject({ text: "My words" });
    }),
);
