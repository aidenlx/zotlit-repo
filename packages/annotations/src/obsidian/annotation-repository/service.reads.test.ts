import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber } from "effect";
import { expect } from "vitest";

import { createFixtureSchema } from "@zotlit/db-testing";
import { createClient } from "@zotlit/db/__fixtures__/client";
import {
  annotationItem,
  annotationPage,
  localApiDisabled,
  rootOk,
  ROUGIER_ANNOTATIONS,
  SERVER_ID,
  unreachable,
  writeAccepted,
} from "@zotlit/plugin-services/obsidian/zotero-local-api/__fixtures__.ts";
import type { WireAnnotation } from "@zotlit/plugin-services/obsidian/zotero-local-api/__fixtures__.ts";
import type { ZoteroReadLease } from "@zotlit/zotero-reads/client/service.ts";

import type { AnnotationList } from "./service.ts";

import {
  afterWrite,
  FIXTURE_ROWS,
  leaseOver,
  markExternal,
  nextChangeOf,
  collect,
  REMEMBERED_KEY,
  scopedStack,
  setup,
  switchServiceToLocalApi,
  writable,
  batchReads,
  READING_ORDER,
  DATABASE_SOURCE,
  MADE,
  colorOf,
  annotationRows,
} from "#__fixtures__/annotation-repository.ts";
import { excerptFingerprint } from "#obsidian/excerpt-image/contract.ts";

function locksOf(list: AnnotationList | null) {
  return Object.fromEntries(
    list?.annotations.map(({ key, lock }) => [key, lock]) ?? [],
  );
}

it.effect(
  "reads every type the Fixture carries on one attachment, in Zotero's reading order",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const { service } = yield* Effect.promise(() => setup(stack));

      const list = yield* service.read("RGRPDF24");

      expect(list?.source).toEqual(DATABASE_SOURCE);
      expect(
        list?.annotations.find(({ key }) => key === "PUPR5FG5")?.version,
      ).toBe(29);
      expect(list?.annotations.map(({ key, type }) => [key, type])).toEqual(
        READING_ORDER,
      );
      expect(list?.annotations.find(({ key }) => key === "HRK7BG32")).toEqual({
        key: "HRK7BG32",
        type: "text",
        color: "#a28ae5",
        comment: "Making figures is hard :(",
        text: null,
        parentKey: "RGRPDF24",
        pageLabel: "1",
        sortIndex: "00000|000191|00088",
        tags: [],
        tagDetails: [],
        position: {
          kind: "pdf-text",
          pageIndex: 0,
          fontSize: 14,
          rotation: 0,
          rects: [[398.804, 685.107, 560.804, 702.107]],
        },
        version: 0,
        lock: null,
        templateMetadata: {
          dateAdded: "2026-08-23T16:18:18Z",
          dateModified: "2026-08-23T16:19:07Z",
          authorName: null,
          isExternal: false,
          tags: [],
        },
      });
    }),
);

it.effect(
  "narrows each position by the content type of the attachment that holds it",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const { service } = yield* Effect.promise(() => setup(stack));

      const pdf = yield* service.read("RGRPDF24");
      const epub = yield* service.read("EPUBBKS2");

      expect(
        Object.fromEntries(
          (pdf?.annotations ?? []).map(({ key, position }) => [
            key,
            position.kind,
          ]),
        ),
      ).toEqual({
        TYY6Z6ZF: "pdf-ink",
        "4PE492KU": "pdf-ink",
        HRK7BG32: "pdf-text",
        K3JRFLFQ: "pdf-rects",
        PUPR5FG5: "pdf-rects",
        C94NJNYG: "pdf-rects",
        FDRFQ7C2: "pdf-rects",
      });
      expect(epub?.annotations.map(({ position }) => position)).toEqual([
        { kind: "epub-cfi", value: "epubcfi(/6/4!/4/2)" },
      ]);
    }),
);

it.effect(
  "converts raw database tag types for annotation template metadata",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const { service, client } = yield* Effect.promise(() => setup(stack));
      client.sqlite.exec(`
    insert into tags (tagID, name) values (991, 'hand-added'), (992, 'translator');
    insert into itemTags (itemID, tagID, type) values (49, 991, 0), (49, 992, 1);
  `);
      const list = yield* service.read("RGRPDF24");
      expect(
        list?.annotations.find(({ key }) => key === "FDRFQ7C2")
          ?.templateMetadata?.tags,
      ).toEqual([
        { name: "hand-added", type: "manual" },
        { name: "translator", type: "auto" },
      ]);
    }),
);

it.effect("carries each tag's type from both Annotation Sources", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    const { service, client } = yield* Effect.promise(() =>
      setup(stack, {
        children: () =>
          annotationPage(
            ROUGIER_ANNOTATIONS.map((entry) =>
              entry.key === "FDRFQ7C2"
                ? {
                    ...entry,
                    tags: ["hand-added", { tag: "translator", type: 1 }],
                  }
                : entry,
            ),
          ),
      }),
    );
    client.sqlite.exec(`
    insert into tags (tagID, name) values (991, 'hand-added'), (992, 'translator');
    insert into itemTags (itemID, tagID, type) values (49, 991, 0), (49, 992, 1);
  `);
    const tagsOf = (list: AnnotationList | null) =>
      list?.annotations.find(({ key }) => key === "FDRFQ7C2");
    const expected = [
      { name: "hand-added", type: 0 },
      { name: "translator", type: 1 },
    ];

    const holdResult = yield* service.hold(["RGRPDF24"]);
    stack.use(holdResult);
    const announced = yield* nextChangeOf(service);
    const fromDatabase = yield* service.read("RGRPDF24");
    yield* announced;
    const fromLocalApi = yield* service.read("RGRPDF24");

    expect(fromDatabase?.source.kind).toBe("zotero-db");
    expect(tagsOf(fromDatabase)?.tagDetails).toEqual(expected);
    expect(fromLocalApi?.source.kind).toBe("zotero-local-api");
    expect(tagsOf(fromLocalApi)?.tagDetails).toEqual(expected);
    expect(tagsOf(fromLocalApi)?.templateMetadata?.tags).toEqual([
      { name: "hand-added", type: "manual" },
      { name: "translator", type: "auto" },
    ]);
  }),
);

it.effect(
  "serves one database read to every surface that asks for one attachment at once",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const reads = yield* Effect.promise(() => setup(stack));
      const { service } = reads;

      const holdResult = yield* service.hold(["RGRPDF24"]);
      stack.use(holdResult);
      const [overlay, view] = yield* Effect.all(
        [service.read("RGRPDF24"), service.read("RGRPDF24")],
        { concurrency: "unbounded" },
      );

      expect(batchReads(reads)).toBe(1);
      expect(overlay).toBe(view);
      expect((yield* service.peek("RGRPDF24"))?.value).toBe(overlay);
    }),
);

it.effect("shares one refresh and publishes the canonical held result", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    const reads = yield* Effect.promise(() => setup(stack));
    const { service, acquireRead } = reads;
    const holdResult = yield* service.hold(["RGRPDF24"]);
    stack.use(holdResult);
    const first = yield* service.read("RGRPDF24");
    const gate = Promise.withResolvers<void>();
    const readSnapshot = acquireRead.getMockImplementation()!;
    acquireRead.mockImplementationOnce(async () => {
      await gate.promise;
      return await readSnapshot();
    });

    const overlay = yield* Effect.forkChild(service.refresh("RGRPDF24"), {
      startImmediately: true,
    });
    const view = yield* Effect.forkChild(service.refresh("RGRPDF24"), {
      startImmediately: true,
    });

    expect((yield* service.peek("RGRPDF24"))?.value).toBe(first);
    gate.resolve();

    const refreshed = yield* Fiber.join(overlay);
    const viewResult = yield* Fiber.join(view);
    expect(viewResult).toBe(refreshed);
    expect(reads.db.refresh).toHaveBeenCalledTimes(1);
    expect(batchReads(reads)).toBe(2);
    expect(refreshed).toBe(first);
    expect((yield* service.peek("RGRPDF24"))?.value).toBe(first);
  }),
);

it.effect("keeps the published collection when a refresh fails", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    const { service, acquireRead } = yield* Effect.promise(() => setup(stack));
    const holdResult = yield* service.hold(["RGRPDF24"]);
    stack.use(holdResult);
    const first = yield* service.read("RGRPDF24");
    acquireRead.mockRejectedValueOnce(new Error("snapshot unavailable"));

    const refreshResult = yield* service.refresh("RGRPDF24");
    expect(refreshResult).toBe(first);
    const peek = yield* service.peek("RGRPDF24");
    expect(peek).toMatchObject({
      value: first,
      status: "failed",
    });
  }),
);

it.effect(
  "drops the whole Zotero database partition on a refresh and names every attachment it held",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const { service, client, dbEvents } = yield* Effect.promise(() =>
        setup(stack),
      );
      const changed: string[] = [];
      yield* collect(service.annotationsChanged, (key) =>
        Effect.sync(() => changed.push(key)),
      );

      const holdResult = yield* service.hold(["RGRPDF24", "EPUBBKS2"]);
      stack.use(holdResult);
      yield* service.read("RGRPDF24");
      yield* service.read("EPUBBKS2");
      client.sqlite.exec(
        "update itemAnnotations set color = '#5fb236' where itemID = 48;",
      );

      const held = yield* service.peek("RGRPDF24");
      expect(held?.status).toBe("fresh");
      expect(colorOf(held?.value ?? null, "PUPR5FG5")).toBe("#2ea8e5");

      const both = yield* nextChangeOf(service, 2);
      dbEvents.emit("changed");
      yield* both;

      expect(changed.toSorted()).toEqual(["EPUBBKS2", "RGRPDF24"]);
      const readResult = yield* service.read("RGRPDF24");
      expect(colorOf(readResult, "PUPR5FG5")).toBe("#5fb236");
    }),
);

it.effect(
  "answers a read with the new rows when the database changes during it",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const { service, client, dbEvents, acquireRead } = yield* Effect.promise(
        () => setup(stack),
      );
      const readSnapshot = acquireRead.getMockImplementation()!;
      const entered = Promise.withResolvers<void>();
      const gate = Promise.withResolvers<void>();
      acquireRead.mockImplementationOnce(async () => {
        const lease = await readSnapshot();
        entered.resolve();
        await gate.promise;
        return lease;
      });

      const reading = yield* Effect.forkChild(service.read("RGRPDF24"), {
        startImmediately: true,
      });
      yield* Effect.promise(() => entered.promise);
      client.sqlite.exec(
        "update itemAnnotations set color = '#5fb236' where itemID = 48;",
      );
      const change = yield* nextChangeOf(service);
      dbEvents.emit("changed");
      yield* change;
      gate.resolve();
      const list = yield* Fiber.join(reading);

      expect(colorOf(list, "PUPR5FG5")).toBe("#5fb236");
    }),
);

it.effect("leaves the Zotero database exactly as it found it", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    const { service, client, dbEvents } = yield* Effect.promise(() =>
      setup(stack),
    );
    const before = annotationRows(client);

    yield* service.read("RGRPDF24");
    dbEvents.emit("changed");
    yield* service.read("RGRPDF24");
    yield* service.read("NOSUCH24");

    expect(annotationRows(client)).toEqual(before);
  }),
);

it.effect(
  "switches to the Zotero Local API when it answers, and says which source did",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const { service } = yield* Effect.promise(() =>
        setup(stack, {
          children: () => annotationPage(ROUGIER_ANNOTATIONS),
        }),
      );

      const holdResult = yield* service.hold(["RGRPDF24"]);
      stack.use(holdResult);
      const announced = yield* nextChangeOf(service);
      const first = yield* service.read("RGRPDF24");
      const switched = yield* announced;
      const second = yield* service.read("RGRPDF24");

      expect(first?.source).toEqual(DATABASE_SOURCE);
      expect(new Set(switched)).toEqual(new Set(["RGRPDF24"]));
      expect(second?.source).toEqual({
        kind: "zotero-local-api",
        serverID: SERVER_ID,
      });
      expect(second?.annotations.map(({ key, type }) => [key, type])).toEqual(
        READING_ORDER,
      );
    }),
);

it.effect(
  "draws the same mark from either source, the object version apart",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const { service } = yield* Effect.promise(() =>
        setup(stack, {
          children: () => annotationPage(ROUGIER_ANNOTATIONS),
        }),
      );

      const holdResult = yield* service.hold(["RGRPDF24"]);
      stack.use(holdResult);
      const announced = yield* nextChangeOf(service);
      const fromDatabase = yield* service.read("RGRPDF24");
      yield* announced;
      const fromLocalApi = yield* service.read("RGRPDF24");

      expect(
        fromLocalApi?.annotations.map(
          ({ templateMetadata: _metadata, ...record }) => ({
            ...record,
            version: null,
          }),
        ),
      ).toEqual(
        fromDatabase?.annotations.map(
          ({ templateMetadata: _metadata, ...record }) => ({
            ...record,
            version: null,
          }),
        ),
      );
      expect(fromDatabase?.annotations.map(({ version }) => version)).toEqual([
        0, 0, 0, 0, 29, 0, 0,
      ]);
      expect(fromLocalApi?.annotations.map(({ version }) => version)).toEqual([
        16, 17, 14, 13, 11, 15, 12,
      ]);
    }),
);

it.effect("drops the server partition when the resolved paths move", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    const { service, requests, prefEvents } = yield* Effect.promise(() =>
      setup(stack, {
        children: () => annotationPage(ROUGIER_ANNOTATIONS),
      }),
    );
    const holdResult = yield* service.hold(["RGRPDF24"]);
    stack.use(holdResult);
    yield* switchServiceToLocalApi(service);
    yield* service.read("RGRPDF24");
    const sent = requests.length;

    const announced = yield* nextChangeOf(service);
    prefEvents.emit("resolved-changed");
    const refreshed = yield* announced;
    yield* service.read("RGRPDF24");

    expect(refreshed).toEqual(["RGRPDF24"]);
    expect(requests.slice(sent).map(({ url }) => url.pathname)).toEqual([
      "/api/",
      "/api/users/0/items/RGRPDF24/children",
    ]);
  }),
);

it.effect(
  "keeps the marks under the Zotero DB source when Zotero closes mid-session",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      let answering = true;
      const { service, prefEvents } = yield* Effect.promise(() =>
        setup(
          stack,
          {
            root: () => (answering ? rootOk() : unreachable()),
            children: () => annotationPage(ROUGIER_ANNOTATIONS),
          },
          { key: REMEMBERED_KEY },
        ),
      );
      const holdResult = yield* service.hold(["RGRPDF24"]);
      stack.use(holdResult);
      yield* switchServiceToLocalApi(service);
      const live = yield* service.read("RGRPDF24");
      yield* service.editTextField(
        "comment",
        "PUPR5FG5",
        "Visible while offline",
      );

      answering = false;
      const announced = yield* nextChangeOf(service);
      prefEvents.emit("resolved-changed");
      const gone = yield* announced;
      const fallback = yield* service.read("RGRPDF24");

      expect(live?.source).toEqual({
        kind: "zotero-local-api",
        serverID: SERVER_ID,
      });
      expect(gone).toEqual(["RGRPDF24"]);
      expect(fallback?.source).toEqual(DATABASE_SOURCE);
      expect(fallback?.annotations.map(({ key, type }) => [key, type])).toEqual(
        READING_ORDER,
      );
      expect((yield* service.textDraftFor("comment", "PUPR5FG5"))?.text).toBe(
        "Visible while offline",
      );
      yield* service.editTextField(
        "comment",
        "PUPR5FG5",
        "Still typing offline",
      );
      expect((yield* service.textDraftFor("comment", "PUPR5FG5"))?.text).toBe(
        "Visible while offline",
      );
    }),
);

it.effect(
  "holds an acknowledged colour across API loss until the database revision covers it",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      let answering = true;
      const { service, client, prefEvents, dbEvents } = yield* Effect.promise(
        () =>
          writable(stack, {
            root: () => (answering ? rootOk() : unreachable()),
            write: () => writeAccepted(38),
            item: () =>
              annotationItem(afterWrite("PUPR5FG5", { color: "#ff6666" })),
          }),
      );

      yield* service.patchColor("PUPR5FG5", "#ff6666");
      answering = false;
      const lost = yield* nextChangeOf(service);
      prefEvents.emit("resolved-changed");
      yield* lost;
      const held = yield* service.read("RGRPDF24");

      expect(held?.source.kind).toBe("zotero-local-api");
      expect(colorOf(held, "PUPR5FG5")).toBe("#ff6666");

      client.sqlite.exec(`
    update libraries set clientVersion = 38 where libraryID = 1;
    update itemAnnotations set color = '#ff6666' where itemID = 48;
    update items set clientVersion = 38 where itemID = 48;
  `);
      dbEvents.emit("changed");
      const covered = yield* service.read("RGRPDF24");

      expect(covered?.source.kind).toBe("zotero-db");
      expect(colorOf(covered, "PUPR5FG5")).toBe("#ff6666");
    }),
);

it.effect(
  "does not write from a stale API list rejected after database coverage",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      let answering = true;
      const { service, client, prefEvents, dbEvents, requests } =
        yield* Effect.promise(() =>
          writable(stack, {
            root: () => (answering ? rootOk() : unreachable()),
            write: () => writeAccepted(38),
            item: () =>
              annotationItem(afterWrite("PUPR5FG5", { color: "#ff6666" })),
          }),
        );

      yield* service.patchColor("PUPR5FG5", "#ff6666");
      answering = false;
      const lost = yield* nextChangeOf(service);
      prefEvents.emit("resolved-changed");
      yield* lost;
      yield* service.read("RGRPDF24");
      client.sqlite.exec(`
    update libraries set clientVersion = 38 where libraryID = 1;
    update itemAnnotations set color = '#ff6666' where itemID = 48;
    update items set clientVersion = 38 where itemID = 48;
  `);
      dbEvents.emit("changed");
      expect((yield* service.read("RGRPDF24"))?.source.kind).toBe("zotero-db");

      answering = true;
      const restored = yield* nextChangeOf(service);
      prefEvents.emit("resolved-changed");
      yield* restored;
      expect((yield* service.read("RGRPDF24"))?.source.kind).toBe("zotero-db");
      const sent = requests.length;

      const outcome = yield* service.patchColor("PUPR5FG5", "#2ea8e5");

      expect(outcome).toEqual({
        kind: "failed",
        failure: { kind: "unknown-annotation" },
      });
      expect(
        requests.slice(sent).filter(({ method }) => method === "PATCH"),
      ).toEqual([]);
    }),
);

it.effect(
  "holds an acknowledged deletion until the database tombstone revision covers it",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      let answering = true;
      const { service, client, prefEvents, dbEvents } = yield* Effect.promise(
        () =>
          writable(stack, {
            root: () => (answering ? rootOk() : unreachable()),
            write: () => writeAccepted(39),
          }),
      );

      yield* service.deleteAnnotation("C94NJNYG");
      answering = false;
      const lost = yield* nextChangeOf(service);
      prefEvents.emit("resolved-changed");
      yield* lost;
      const held = yield* service.read("RGRPDF24");

      expect(held?.source.kind).toBe("zotero-local-api");
      expect(held?.annotations.map(({ key }) => key)).not.toContain("C94NJNYG");

      client.sqlite.exec(`
    update libraries set clientVersion = 39 where libraryID = 1;
    delete from itemAnnotations where itemID = 52;
    delete from items where itemID = 52;
  `);
      dbEvents.emit("changed");
      const covered = yield* service.read("RGRPDF24");

      expect(covered?.source.kind).toBe("zotero-db");
      expect(covered?.annotations.map(({ key }) => key)).not.toContain(
        "C94NJNYG",
      );
    }),
);

it.effect.each([null, ""])(
  "refuses a write answered with no library version, header %j",
  (header) =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const accepted = writeAccepted(5);
      if (header === null) accepted.headers.delete("Last-Modified-Version");
      else accepted.headers.set("Last-Modified-Version", header);
      const { service } = yield* Effect.promise(() =>
        writable(stack, { write: () => accepted }),
      );

      const outcome = yield* service.patchColor("PUPR5FG5", "#ff6666");

      expect(outcome).toMatchObject({
        kind: "failed",
        failure: { kind: "invalid-response" },
      });
    }),
);

it.effect.each(["1e2"])(
  "does not invent database coverage from revision header %j",
  (header) =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      let answering = true;
      const accepted = writeAccepted(5);
      if (header === null) accepted.headers.delete("Last-Modified-Version");
      else accepted.headers.set("Last-Modified-Version", header);
      const { service, prefEvents } = yield* Effect.promise(() =>
        writable(stack, {
          root: () => (answering ? rootOk() : unreachable()),
          write: () => accepted,
          item: () =>
            annotationItem(afterWrite("PUPR5FG5", { color: "#ff6666" })),
        }),
      );

      yield* service.patchColor("PUPR5FG5", "#ff6666");
      answering = false;
      const lost = yield* nextChangeOf(service);
      prefEvents.emit("resolved-changed");
      yield* lost;

      const held = yield* service.read("RGRPDF24");
      expect(held?.source.kind).toBe("zotero-local-api");
      expect(colorOf(held, "PUPR5FG5")).toBe("#ff6666");
    }),
);

it.effect(
  "stands the source down when a list read fails, and answers from the Zotero DB",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const { service } = yield* Effect.promise(() =>
        setup(stack, { children: () => unreachable() }),
      );
      const holdResult = yield* service.hold(["EPUBBKS2"]);
      stack.use(holdResult);
      yield* switchServiceToLocalApi(service);

      const announced = yield* nextChangeOf(service);
      const failed = yield* service.read("EPUBBKS2");
      const fallback = yield* service.read("EPUBBKS2");

      expect(failed?.source).toEqual(DATABASE_SOURCE);
      const announcedResult = yield* announced;
      expect(announcedResult).toContain("EPUBBKS2");
      expect(fallback?.source).toEqual(DATABASE_SOURCE);
      expect(fallback?.annotations.map(({ key }) => key)).toEqual(["EPUBMRK2"]);
    }),
);

it.effect(
  "refuses an API from another database and keeps the configured database",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      let serverID = SERVER_ID;
      const { service, prefEvents } = yield* Effect.promise(() =>
        setup(stack, {
          root: () => rootOk({ "Zotero-Server-ID": serverID }),
          children: () =>
            annotationPage(
              serverID === SERVER_ID
                ? ROUGIER_ANNOTATIONS
                : ROUGIER_ANNOTATIONS.slice(0, 1),
              { serverID },
            ),
        }),
      );
      const holdResult = yield* service.hold(["RGRPDF24"]);
      stack.use(holdResult);
      yield* switchServiceToLocalApi(service);
      const first = yield* service.read("RGRPDF24");

      serverID = "Zzzz11119999";
      const announced = yield* nextChangeOf(service);
      prefEvents.emit("resolved-changed");
      yield* announced;
      const second = yield* service.read("RGRPDF24");

      expect(first?.annotations).toHaveLength(7);
      expect(second?.source).toEqual(DATABASE_SOURCE);
      expect(second?.annotations).toHaveLength(7);
      const capability = yield* service.capabilityFor("RGRPDF24");
      expect(capability).toEqual({
        kind: "read-only",
        reason: "server-changed",
      });
    }),
);

it.effect(
  "keeps API-only Annotations visible across a refresh of the same database",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const { service, dbEvents } = yield* Effect.promise(() =>
        writable(stack, {
          children: () => annotationPage([...ROUGIER_ANNOTATIONS, MADE]),
        }),
      );
      expect(
        (yield* service.peek("RGRPDF24"))?.value.annotations.map(
          ({ key }) => key,
        ),
      ).toContain(MADE.key);
      dbEvents.emit("changed");
      const list = yield* service.read("RGRPDF24");
      expect(list?.source.kind).toBe("zotero-local-api");
      expect(list?.annotations.map(({ key }) => key)).toContain(MADE.key);
    }),
);

it.effect(
  "revalidates the live API list when the database announces a change",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      let records = ROUGIER_ANNOTATIONS;
      const { service, dbEvents } = yield* Effect.promise(() =>
        writable(stack, {
          children: () => annotationPage(records),
        }),
      );
      records = [...ROUGIER_ANNOTATIONS, MADE];
      dbEvents.emit("changed");
      const list = yield* service.read("RGRPDF24");
      expect(list?.annotations.map(({ key }) => key)).toContain(MADE.key);
    }),
);

it.effect(
  "refreshes an uninitialized database identity before enabling its API",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const { service, client, db, dbEvents } = yield* Effect.promise(() =>
        setup(stack, {
          root: () => rootOk(),
          children: () => annotationPage(ROUGIER_ANNOTATIONS),
        }),
      );
      client.sqlite.exec(
        "delete from settings where setting = 'localAPI' and key = 'serverID'",
      );
      const holdResult = yield* service.hold(["RGRPDF24"]);
      stack.use(holdResult);
      const standalone = yield* service.read("RGRPDF24");
      expect(standalone?.source).toMatchObject({
        kind: "zotero-db",
        database: { serverID: null },
      });
      const capability = yield* service.capabilityFor("RGRPDF24");
      expect(capability).toEqual({
        kind: "read-only",
        reason: "server-changed",
      });

      client.sqlite.exec(
        `insert into settings (setting, key, value) values ('localAPI', 'serverID', '${SERVER_ID}')`,
      );
      db.refresh.mockImplementation(async () => dbEvents.emit("changed"));
      yield* service.refresh("RGRPDF24");
      const live = yield* service.read("RGRPDF24");

      expect(db.refresh).toHaveBeenCalled();
      expect(live?.source).toEqual({
        kind: "zotero-local-api",
        serverID: SERVER_ID,
      });
    }),
);

it.effect(
  "cancels the read in flight when the partition it fills is dropped",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const held = Promise.withResolvers<Response>();
      const inFlight = Promise.withResolvers<void>();
      let reads = 0;
      const { service, prefEvents, requests } = yield* Effect.promise(() =>
        setup(stack, {
          children: () => {
            if (reads++ > 0) return annotationPage(ROUGIER_ANNOTATIONS);
            inFlight.resolve();
            return held.promise;
          },
        }),
      );
      const holdResult = yield* service.hold(["RGRPDF24"]);
      stack.use(holdResult);
      yield* switchServiceToLocalApi(service);

      const reading = yield* Effect.forkChild(service.read("RGRPDF24"), {
        startImmediately: true,
      });
      yield* Effect.promise(() => inFlight.promise);
      prefEvents.emit("resolved-changed");
      const list = yield* Fiber.join(reading);

      expect(list?.annotations).toHaveLength(7);
      expect(list?.source.kind).toBe("zotero-local-api");
      expect(
        requests.filter(({ url }) => url.pathname.endsWith("/children")),
      ).toHaveLength(2);
    }),
);

it.effect("keeps the locks a cancelled Local API read would have read", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    const { service, client, prefEvents, acquireRead } = yield* Effect.promise(
      () => writable(stack),
    );
    const readSnapshot = acquireRead.getMockImplementation()!;
    const gate = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    acquireRead.mockImplementationOnce(async () => {
      entered.resolve();
      await gate.promise;
      const lease = await readSnapshot();
      return {
        reads: lease.reads,
        [Symbol.asyncDispose]: async () => {
          await lease[Symbol.asyncDispose]();
          released.resolve();
        },
      };
    });

    prefEvents.emit("resolved-changed");
    yield* Effect.promise(() => entered.promise);
    prefEvents.emit("resolved-changed");
    const reread = yield* service.read("RGRPDF24");
    expect(locksOf(reread).PUPR5FG5).toBeNull();

    markExternal(client, "PUPR5FG5");
    gate.resolve();
    yield* Effect.promise(() => released.promise);

    const held = yield* service.peek("RGRPDF24");
    expect(locksOf(held?.value ?? null).PUPR5FG5).toBeNull();
  }),
);

it.effect(
  "answers a read in flight when the repository closes, leaves the Local API session standing, and answers null after",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const inFlight = Promise.withResolvers<void>();
      let answering = true;
      const { repository, service, prefEvents, localApiService } =
        yield* Effect.promise(() =>
          setup(stack, {
            children: () => {
              if (answering) return annotationPage(ROUGIER_ANNOTATIONS);
              inFlight.resolve();
              return new Promise<Response>(() => undefined);
            },
          }),
        );
      const holdResult = yield* service.hold(["RGRPDF24", "EPUBBKS2"]);
      stack.use(holdResult);
      yield* switchServiceToLocalApi(service);

      answering = false;
      prefEvents.emit("resolved-changed");
      const reading = yield* Effect.forkChild(service.read("RGRPDF24"), {
        startImmediately: true,
      });
      yield* Effect.promise(() => inFlight.promise);
      yield* Effect.promise(() => repository[Symbol.asyncDispose]());
      const list = yield* Fiber.join(reading);

      expect(list?.source).toEqual(DATABASE_SOURCE);
      expect(list?.annotations.map(({ key, type }) => [key, type])).toEqual(
        READING_ORDER,
      );
      const demandSource = yield* localApiService.demandSource;
      expect(demandSource).not.toBeNull();
      const readResult = yield* service.read("EPUBBKS2");
      expect(readResult).toBeNull();
    }),
);

it.effect(
  "interrupts a database batch that has started when the repository closes, and lets its Snapshot go",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const { repository, service, acquireRead } = yield* Effect.promise(() =>
        setup(stack),
      );
      const readSnapshot = acquireRead.getMockImplementation()!;
      const started = yield* Deferred.make<void>();
      let released = false;
      acquireRead.mockImplementation(async () => {
        const lease = await readSnapshot();
        return {
          reads: new Proxy(lease.reads, {
            get(target, key, receiver): unknown {
              return key === "AnnotationsOfAttachments"
                ? () =>
                    Deferred.succeed(started, undefined).pipe(
                      Effect.andThen(Effect.never),
                    )
                : Reflect.get(target, key, receiver);
            },
          }),
          [Symbol.asyncDispose]: async () => {
            await lease[Symbol.asyncDispose]();
            released = true;
          },
        };
      });

      const reading = yield* Effect.forkChild(service.read("RGRPDF24"), {
        startImmediately: true,
      });
      yield* Deferred.await(started);
      yield* Effect.promise(() => repository[Symbol.asyncDispose]());

      expect(released).toBe(true);
      const readingResult = yield* Fiber.join(reading);
      expect(readingResult).toBeNull();
    }),
);

it.effect(
  "rejects a late database read from the prior configured database",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      let answering = false;
      const { service, client, acquireRead, dbEvents, prefEvents } =
        yield* Effect.promise(() =>
          setup(stack, { root: () => (answering ? rootOk() : unreachable()) }),
        );
      const holdResult = yield* service.hold(["RGRPDF24"]);
      stack.use(holdResult);
      yield* service.read("RGRPDF24");

      const oldClient = createClient(":memory:");
      stack.defer(() => oldClient.sqlite.close());
      createFixtureSchema(oldClient.sqlite);
      oldClient.sqlite.exec(
        "insert into version (schema, version) values ('userdata', 129), ('compatibility', 9)",
      );
      oldClient.sqlite.exec(FIXTURE_ROWS);
      oldClient.sqlite.exec(
        "insert into libraries (libraryID, type) values (1, 'user')",
      );
      oldClient.sqlite.exec(
        `insert into settings (setting, key, value) values ('localAPI', 'serverID', '${SERVER_ID}')`,
      );
      const oldLease = Promise.withResolvers<ZoteroReadLease>();
      const entered = Promise.withResolvers<void>();
      acquireRead.mockImplementationOnce(() => {
        entered.resolve();
        return oldLease.promise;
      });
      dbEvents.emit("changed");
      const late = yield* Effect.forkChild(service.read("RGRPDF24"), {
        startImmediately: true,
      });
      yield* Effect.promise(() => entered.promise);

      client.sqlite.exec(
        "update settings set value = 'Zzzz11119999' where setting = 'localAPI' and key = 'serverID'",
      );
      dbEvents.emit("changed");
      const current = yield* service.read("RGRPDF24");
      const leaseOverResult = yield* Effect.promise(() =>
        leaseOver(stack, oldClient),
      );
      oldLease.resolve(leaseOverResult);
      yield* Fiber.join(late);

      answering = true;
      prefEvents.emit("resolved-changed");
      yield* service.probe;
      expect(current?.source).toMatchObject({
        kind: "zotero-db",
        database: { serverID: "Zzzz11119999" },
      });
      const capability = yield* service.capabilityFor("RGRPDF24");
      expect(capability).toEqual({
        kind: "read-only",
        reason: "server-changed",
      });
    }),
);

it.effect("answers the Editing Capability the Annotation Source leaves", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    const { service, localApiService } = yield* Effect.promise(() =>
      setup(stack, {
        root: localApiDisabled,
      }),
    );

    const beforeProbe = yield* service.capabilityFor("RGRPDF24");
    yield* localApiService.probe;
    const disabled = yield* service.capabilityFor("RGRPDF24");

    expect(beforeProbe).toEqual({ kind: "read-only", reason: "probing" });
    expect(disabled).toEqual({
      kind: "read-only",
      reason: "local-api-disabled",
    });
  }),
);

it.effect(
  "shows each sync of a library source with no write backend, and offers no edit",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const { service, client, dbEvents } = yield* Effect.promise(() =>
        setup(
          stack,
          { children: () => annotationPage(ROUGIER_ANNOTATIONS) },
          { writeBackend: null },
        ),
      );
      client.sqlite.exec(
        `delete from settings where key = 'serverID';
         update libraries set clientVersion = 0;
         update items set clientVersion = 0;`,
      );
      const held = yield* service.hold(["RGRPDF24"]);
      stack.use(held);
      const opened = yield* service.read("RGRPDF24");
      expect(opened?.annotations).toHaveLength(7);

      client.sqlite.exec(
        `update itemAnnotations set color = '#5fb236', comment = 'Synced' where itemID = 48;
         insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key)
           select 9001, itemTypeID, dateAdded, dateModified, libraryID, 'SYNCED22' from items where itemID = 48;
         insert into itemAnnotations
           (itemID, parentItemID, type, text, comment, color, pageLabel, sortIndex, position, isExternal)
           select 9001, parentItemID, type, text, null, color, pageLabel, sortIndex, position, isExternal
           from itemAnnotations where itemID = 48;`,
      );
      const announced = yield* nextChangeOf(service);
      dbEvents.emit("changed");
      yield* announced;

      const synced = yield* service.read("RGRPDF24");
      expect(synced?.annotations).toHaveLength(8);
      expect(
        synced?.annotations.find(({ key }) => key === "PUPR5FG5"),
      ).toMatchObject({ color: "#5fb236", comment: "Synced" });
      const capability = yield* service.capabilityFor("RGRPDF24");
      expect(capability).toEqual({ kind: "no-write-backend" });
    }),
);

it.effect(
  "asks for authorization once a session stands, and keeps reading meanwhile",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const { service } = yield* Effect.promise(() =>
        setup(stack, {
          children: () => annotationPage(ROUGIER_ANNOTATIONS),
        }),
      );

      const holdResult = yield* service.hold(["RGRPDF24"]);
      stack.use(holdResult);
      yield* switchServiceToLocalApi(service);
      const list = yield* service.read("RGRPDF24");

      const capability = yield* service.capabilityFor("RGRPDF24");
      expect(capability).toEqual({
        kind: "authorization-required",
      });
      expect(list?.annotations).toHaveLength(7);
    }),
);

it.effect(
  "answers the session's own capability, and announces when one moves",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const { service, localApiService } = yield* Effect.promise(() =>
        setup(stack, {
          children: () => annotationPage(ROUGIER_ANNOTATIONS),
        }),
      );
      let announced = 0;
      yield* collect(service.capabilityChanges, () =>
        Effect.sync(() => {
          announced += 1;
        }),
      );

      const capability = yield* service.capability;
      expect(capability).toEqual({
        kind: "read-only",
        reason: "probing",
      });
      yield* localApiService.probe;

      const probedCapability = yield* service.capability;
      expect(probedCapability).toEqual({
        kind: "authorization-required",
      });
      expect(announced).toBeGreaterThan(0);
    }),
);

it.effect(
  "announces the pixels a read found moved, where no write of its own said so",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      let answering: readonly WireAnnotation[] = ROUGIER_ANNOTATIONS;
      const { service, prefEvents } = yield* Effect.promise(() =>
        setup(stack, {
          children: () => annotationPage(answering),
        }),
      );
      const announced: Array<[string, string | null, string]> = [];
      yield* collect(service.excerptPixelsChanged, ({ record, source }) =>
        Effect.sync(() =>
          announced.push([record.key, record.color, source.kind]),
        ),
      );
      const holdResult = yield* service.hold(["RGRPDF24"]);
      stack.use(holdResult);
      yield* switchServiceToLocalApi(service);
      yield* service.read("RGRPDF24");

      expect(announced).toEqual([]);

      answering = ROUGIER_ANNOTATIONS.map((record) =>
        record.key === "TYY6Z6ZF"
          ? { ...record, color: "#2ea8e5" }
          : record.key === "FDRFQ7C2"
            ? {
                ...record,
                position: { pageIndex: 1, rects: [[10, 20, 30, 40]] },
              }
            : record.key === "HRK7BG32"
              ? { ...record, comment: "Edited in Zotero" }
              : record,
      );
      const changed = yield* nextChangeOf(service);
      prefEvents.emit("resolved-changed");
      yield* changed;
      const refreshed = yield* service.read("RGRPDF24");

      expect(colorOf(refreshed, "TYY6Z6ZF")).toBe("#2ea8e5");
      expect(
        refreshed?.annotations.find(({ key }) => key === "FDRFQ7C2")?.position,
      ).toEqual({ kind: "pdf-rects", pageIndex: 1, rects: [[10, 20, 30, 40]] });
      expect(announced).toEqual([
        ["TYY6Z6ZF", "#2ea8e5", "zotero-local-api"],
        ["FDRFQ7C2", "#ffd400", "zotero-local-api"],
      ]);

      yield* service.read("RGRPDF24");
      expect(announced).toEqual([
        ["TYY6Z6ZF", "#2ea8e5", "zotero-local-api"],
        ["FDRFQ7C2", "#ffd400", "zotero-local-api"],
      ]);
    }),
);

it.effect(
  "finds a source change's moved pixels with no mounted consumer to ask",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      let answering: readonly WireAnnotation[] = ROUGIER_ANNOTATIONS;
      const { service, prefEvents } = yield* Effect.promise(() =>
        setup(stack, {
          children: () => annotationPage(answering),
        }),
      );
      const announced: Array<[string, string | null]> = [];
      const firstPixels = yield* Deferred.make<void>();
      yield* collect(service.excerptPixelsChanged, ({ record }) =>
        Effect.sync(() => announced.push([record.key, record.color])).pipe(
          Effect.andThen(Deferred.succeed(firstPixels, undefined)),
        ),
      );
      const holdResult = yield* service.hold(["RGRPDF24"]);
      stack.use(holdResult);
      yield* switchServiceToLocalApi(service);
      yield* service.read("RGRPDF24");

      const unchanged = yield* nextChangeOf(service);
      prefEvents.emit("resolved-changed");
      yield* unchanged;
      yield* service.read("RGRPDF24");
      expect(announced).toEqual([]);

      answering = ROUGIER_ANNOTATIONS.map((record) =>
        record.key === "TYY6Z6ZF" ? { ...record, color: "#2ea8e5" } : record,
      );
      const moved = yield* nextChangeOf(service);
      prefEvents.emit("resolved-changed");
      yield* moved;
      yield* Deferred.await(firstPixels);
      expect(announced).toEqual([["TYY6Z6ZF", "#2ea8e5"]]);
    }),
);

it.effect(
  "compares a session's first read against the image this device persists",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const { service, client } = yield* Effect.promise(() =>
        setup(stack, undefined, {
          persistedExcerpt: async (annotation) => {
            switch (annotation.key) {
              case "TYY6Z6ZF":
                return excerptFingerprint({ ...annotation, color: "#5fb236" });
              case "HRK7BG32":
                return excerptFingerprint(annotation);
              default:
                return null;
            }
          },
        }),
      );
      const announced: string[] = [];
      yield* collect(service.excerptPixelsChanged, ({ record }) =>
        Effect.sync(() => announced.push(record.key)),
      );
      client.sqlite.exec(
        "update itemAnnotations set color = '#2ea8e5' where itemID = 55",
      );

      const holdResult = yield* service.hold(["RGRPDF24"]);
      stack.use(holdResult);
      const list = yield* service.read("RGRPDF24");

      expect(colorOf(list, "TYY6Z6ZF")).toBe("#2ea8e5");
      expect(announced).toEqual(["TYY6Z6ZF"]);

      yield* service.read("RGRPDF24");
      expect(announced).toEqual(["TYY6Z6ZF"]);
    }),
);

it.effect(
  "reads a persisted image this device cannot open as no baseline",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const { repository, service, client } = yield* Effect.promise(() =>
        setup(stack, undefined, {
          persistedExcerpt: async (annotation) => {
            switch (annotation.key) {
              case "TYY6Z6ZF":
                throw new Error("excerpt store unreadable");
              case "HRK7BG32":
                return excerptFingerprint(annotation);
              default:
                return null;
            }
          },
        }),
      );
      const announced: string[] = [];
      stack.defer(
        repository.listen("excerpt-pixels-changed", (record) =>
          announced.push(record.key),
        ),
      );
      client.sqlite.exec(
        "update itemAnnotations set color = '#2ea8e5' where itemID = 55",
      );

      const list = yield* service.read("RGRPDF24");

      expect(colorOf(list, "TYY6Z6ZF")).toBe("#2ea8e5");
      expect(announced).toEqual([]);
    }),
);
