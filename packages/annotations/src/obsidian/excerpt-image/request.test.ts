import type {
  AnnotationRecord,
  AnnotationSource,
} from "#obsidian/annotation-repository/service.ts";
import { it } from "@effect/vitest";
import { Deferred, Effect, Exit } from "effect";
import { posix } from "node:path";
import { describe, expect, vi } from "vitest";

import { createFixtureSchema } from "@zotlit/db-testing";
import { openScenarioDatabase } from "@zotlit/db-testing/scenario";
import { createClient } from "@zotlit/db/__fixtures__/client";
import { connectClient } from "@zotlit/db/client/node";
import { cliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";
import { openTestBridge } from "@zotlit/plugin-kernel/__fixtures__/effect-bridge.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import type { ZoteroPrefSnapshot } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { stringContaining } from "@zotlit/shared/__fixtures__/matchers";
import {
  inProcessReadsService,
  sharedClientOpener,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import type { InProcessReadsOptions } from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import type { TestReads } from "@zotlit/zotero-reads/__fixtures__/reads.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { ZoteroReadsApi } from "@zotlit/zotero-reads/client/service.ts";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/rpc.ts";

import { answerAnnotationImage } from "./cli-image.ts";
import {
  ExcerptSourceUnavailable,
  excerptRequestForKey,
  savedExcerptRequestFor,
  savedExcerptRequestOver,
} from "./request.ts";
import type { ExcerptEntry } from "./service.ts";
import { excerptRequest } from "./service.ts";

import { NodeExcerptImageFixture as ExcerptImageService } from "#__fixtures__/excerpt-image/node-service.ts";
import { fakeReaderEngine } from "#__fixtures__/pdf-engine.ts";
import { PNG_FORMAT } from "#core/excerpt-image/format.ts";
import { excerptKey } from "#desktop/excerpt-image/key.ts";

const SERVER_ID = "XmplSrv00Id1";
const LOCAL_USER_KEY = "XmplKey8";
const USER_ID = 654321;
const GROUP_ID = 99;
const ATTACHMENT = "ATCH2345";
const ANNOTATION = "ANNT2345";

const annotation: AnnotationRecord = {
  key: ANNOTATION,
  parentKey: ATTACHMENT,
  type: "image",
  color: "#ff0000",
  comment: null,
  text: null,
  pageLabel: "1",
  sortIndex: "00000|000000|00000",
  tags: [],
  version: null,
  lock: null,
  position: { kind: "pdf-rects", pageIndex: 0, rects: [[10, 20, 80, 90]] },
};

const paths = { dataDir: "/zotero", baseAttachmentPath: null };
const databaseSource: AnnotationSource = {
  kind: "zotero-db",
  database: {
    userID: USER_ID,
    localUserKey: LOCAL_USER_KEY,
    serverID: SERVER_ID,
  },
  libraryID: 1,
  libraryRevision: 4,
};
const apiSource: AnnotationSource = {
  kind: "zotero-local-api",
  serverID: SERVER_ID,
};
const groupRecord: AnnotationRecord = {
  ...annotation,
  key: `${ANNOTATION}g${GROUP_ID}`,
  parentKey: `${ATTACHMENT}g${GROUP_ID}`,
};

async function fixture(serverID: string | null = SERVER_ID): Promise<
  AsyncDisposableStack & {
    reads: ZoteroReadsApi;
    zoteroReads: Pick<TestReads, "acquireRead">;
  }
> {
  const stack = new AsyncDisposableStack();
  const client = stack.adopt(createClient(":memory:"), (db) =>
    db.sqlite.close(),
  );
  createFixtureSchema(client.sqlite);
  client.sqlite.exec(`
    insert into libraries (libraryID, type) values (1, 'user'), (2, 'group');
    insert into groups (groupID, libraryID, name) values (${GROUP_ID}, 2, 'Shared');
    insert into settings (setting, key, value) values
      ('account', 'userID', ${USER_ID}),
      ('account', 'localUserKey', '${LOCAL_USER_KEY}'),
      ('localAPI', 'serverID', '${serverID ?? ""}');
    insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key) values
      (1, 2, '2025-01-01 00:00:00', '2025-01-01 00:00:00', 1, '${ATTACHMENT}'),
      (2, 2, '2025-01-01 00:00:00', '2025-01-01 00:00:00', 2, '${ATTACHMENT}');
    insert into itemAttachments (itemID, parentItemID, linkMode, contentType, path) values
      (1, null, 0, 'application/pdf', 'storage:paper.pdf'),
      (2, null, 0, 'application/pdf', 'storage:paper.pdf');
  `);
  const zoteroReads = stack.use(
    inProcessReadsService(sharedClientOpener(client)),
  );
  const { reads } = await zoteroReads.ready;
  return Object.assign(stack, { reads, zoteroReads });
}

const fixtureDb = (serverID?: string | null) =>
  Effect.acquireDisposable(Effect.promise(() => fixture(serverID)));

const serviceOf = (
  options: ConstructorParameters<typeof ExcerptImageService>[0],
) =>
  Effect.acquireDisposable(Effect.sync(() => new ExcerptImageService(options)));

describe("Saved excerpt request", () => {
  it.effect(
    "reads the request through the tags, and nothing without a source",
    () =>
      Effect.gen(function* () {
        const db = yield* fixtureDb();
        const read = (source: AnnotationSource | null) =>
          savedExcerptRequestFor({ annotation, source }).pipe(
            Effect.provideService(
              ZoteroReads,
              stubService<ZoteroReads["Service"]>("ZoteroReads", {
                snapshot: Effect.succeed(db.reads),
              }),
            ),
            Effect.provideService(
              ZoteroPref,
              stubService<ZoteroPref["Service"]>("ZoteroPref", {
                current: Effect.succeed(
                  stubService<ZoteroPrefSnapshot>("ZoteroPrefSnapshot", paths),
                ),
              }),
            ),
          );

        const apiRequest = yield* read(apiSource);
        expect(apiRequest).toMatchObject({
          annotation: { key: ANNOTATION },
          source: apiSource,
          attachmentKey: ATTACHMENT,
          sourceScope: paths.dataDir,
        });
        const noSourceRequest = yield* read(null);
        expect(noSourceRequest).toBeNull();
      }),
  );

  it.effect("builds the same request over the Effect services", () =>
    Effect.gen(function* () {
      const db = yield* fixtureDb();
      const bridge = yield* Effect.acquireDisposable(
        Effect.sync(() => openTestBridge()),
      );
      const reads = stubService<ZoteroReads["Service"]>("ZoteroReads", {
        snapshot: Effect.succeed(db.reads),
      });
      const requestOver = savedExcerptRequestOver({
        reads,
        pref: stubService<ZoteroPref["Service"]>("ZoteroPref", {
          current: Effect.succeed({
            dataDir: paths.dataDir,
            baseAttachmentPath: paths.baseAttachmentPath,
          } as ZoteroPrefSnapshot),
        }),
        bridge,
      });

      const over = yield* Effect.promise(() =>
        requestOver({ annotation, source: apiSource }),
      );
      const direct = yield* savedExcerptRequestFor({
        annotation,
        source: apiSource,
      }).pipe(
        Effect.provideService(ZoteroReads, reads),
        Effect.provideService(
          ZoteroPref,
          stubService<ZoteroPref["Service"]>("ZoteroPref", {
            current: Effect.succeed(
              stubService<ZoteroPrefSnapshot>("ZoteroPrefSnapshot", paths),
            ),
          }),
        ),
      );

      expect(over).toEqual(direct);
      expect(over).toMatchObject({
        annotation: { key: ANNOTATION },
        source: apiSource,
        attachmentKey: ATTACHMENT,
      });
    }),
  );

  it.effect(
    "resolves to nothing through the Effect services where the data directory moves during the read",
    () =>
      Effect.gen(function* () {
        const db = yield* fixtureDb();
        const bridge = yield* Effect.acquireDisposable(
          Effect.sync(() => openTestBridge()),
        );
        let started = false;
        const requestOver = savedExcerptRequestOver({
          reads: stubService<ZoteroReads["Service"]>("ZoteroReads", {
            snapshot: Effect.sync(() => {
              started = true;
              return db.reads;
            }),
          }),
          pref: stubService<ZoteroPref["Service"]>("ZoteroPref", {
            current: Effect.sync(
              () =>
                ({
                  dataDir: started ? "/other-zotero" : paths.dataDir,
                  baseAttachmentPath: paths.baseAttachmentPath,
                }) as ZoteroPrefSnapshot,
            ),
          }),
          bridge,
        });

        const over = yield* Effect.promise(() =>
          requestOver({ annotation, source: apiSource }),
        );
        expect(over).toBeNull();
      }),
  );

  it.effect(
    "resolves to nothing through the Effect services where unload stops the read",
    () =>
      Effect.gen(function* () {
        const bridge = openTestBridge();
        const requestOver = savedExcerptRequestOver({
          reads: stubService<ZoteroReads["Service"]>("ZoteroReads", {
            snapshot: Effect.never,
          }),
          pref: stubService<ZoteroPref["Service"]>("ZoteroPref", {
            current: Effect.succeed({
              dataDir: paths.dataDir,
              baseAttachmentPath: paths.baseAttachmentPath,
            } as ZoteroPrefSnapshot),
          }),
          bridge,
        });

        const pending = requestOver({ annotation, source: apiSource });
        yield* Effect.promise(() => bridge[Symbol.asyncDispose]());

        const pendingResult = yield* Effect.promise(() => pending);
        expect(pendingResult).toBeNull();
      }),
  );

  it.effect(
    "interrupts a read under the Snapshot and resolves to nothing where unload stops it",
    () =>
      Effect.gen(function* () {
        const db = yield* fixtureDb();
        const bridge = openTestBridge();
        const started = yield* Deferred.make<void>();
        let interrupted = false;
        let released = false;
        const reads = new Proxy(db.reads, {
          get(target, key, receiver): unknown {
            return key === "DatabaseIdentity"
              ? () =>
                  Deferred.succeed(started, undefined).pipe(
                    Effect.andThen(Effect.never),
                    Effect.onInterrupt(() =>
                      Effect.sync(() => {
                        interrupted = true;
                      }),
                    ),
                  )
              : Reflect.get(target, key, receiver);
          },
        });
        const requestOver = savedExcerptRequestOver({
          reads: stubService<ZoteroReads["Service"]>("ZoteroReads", {
            snapshot: Effect.acquireRelease(Effect.succeed(reads), () =>
              Effect.sync(() => {
                released = true;
              }),
            ),
          }),
          pref: stubService<ZoteroPref["Service"]>("ZoteroPref", {
            current: Effect.succeed({
              dataDir: paths.dataDir,
              baseAttachmentPath: paths.baseAttachmentPath,
            } as ZoteroPrefSnapshot),
          }),
          bridge,
        });

        const pending = requestOver({ annotation, source: apiSource });
        yield* Deferred.await(started);
        yield* Effect.promise(() => bridge[Symbol.asyncDispose]());

        const pendingResult = yield* Effect.promise(() => pending);
        expect(pendingResult).toBeNull();
        expect(interrupted).toBe(true);
        expect(released).toBe(true);
      }),
  );
});

describe("Excerpt request verification", () => {
  it.effect(
    "gives one identity to the API and database representations of an Annotation",
    () =>
      Effect.gen(function* () {
        const db = yield* fixtureDb();
        const fromDatabase = yield* excerptRequest({
          annotation,
          source: databaseSource,
          reads: db.reads,
          paths,
        });
        const fromApi = yield* excerptRequest({
          annotation,
          source: apiSource,
          reads: db.reads,
          paths,
        });
        expect(fromApi).not.toBeNull();
        expect(excerptKey(fromApi!, fakeReaderEngine)).toBe(
          excerptKey(fromDatabase!, fakeReaderEngine),
        );
        expect(fromApi!.pdfPath).toBe(fromDatabase!.pdfPath);
        expect(fromApi!.attachmentKey).toBe(ATTACHMENT);
      }),
  );

  it.effect(
    "reuses one render for an API request followed by a database request",
    () =>
      Effect.gen(function* () {
        const db = yield* fixtureDb();
        const fromApi = (yield* excerptRequest({
          annotation,
          source: apiSource,
          reads: db.reads,
          paths,
        }))!;
        const fromDatabase = (yield* excerptRequest({
          annotation,
          source: databaseSource,
          reads: db.reads,
          paths,
        }))!;
        const bytes = new Uint8Array([1, 2, 3]);
        const entries = new Map<string, ExcerptEntry>();
        const render = vi.fn(async () => ({ bytes, format: PNG_FORMAT }));
        const cache = { reads: 0, hits: 0, writes: 0 };
        const service = yield* serviceOf({
          stamp: async () => ({ size: 100, mtimeMs: 10 }),
          render,
          cache: {
            get: async (key) => {
              cache.reads++;
              const entry = entries.get(key);
              if (entry) cache.hits++;
              return entry;
            },
            put: (key, entry) =>
              Effect.sync(() => {
                cache.writes++;
                entries.set(key, entry);
              }),
          },
        });
        const rendered = yield* Effect.promise(() => service.resolve(fromApi));
        expect(rendered).toMatchObject({
          provenance: "rendered",
          bytes,
        });
        const cached = yield* Effect.promise(() =>
          service.resolve(fromDatabase),
        );
        expect(cached).toMatchObject({
          provenance: "cache",
          bytes,
          identity: {
            key: excerptKey(fromApi, fakeReaderEngine),
            pdf: { size: 100, mtimeMs: 10 },
          },
        });
        expect(render).toHaveBeenCalledTimes(1);
        expect(cache).toEqual({ reads: 2, hits: 1, writes: 1 });
      }),
  );

  it.effect("isolates an identical key in another Library", () =>
    Effect.gen(function* () {
      const db = yield* fixtureDb();
      const group = (yield* excerptRequest({
        annotation: groupRecord,
        source: apiSource,
        reads: db.reads,
        paths,
      }))!;
      const user = (yield* excerptRequest({
        annotation,
        source: apiSource,
        reads: db.reads,
        paths,
      }))!;
      const bytes = new Uint8Array([1, 2, 3]);
      const entries = new Map<string, ExcerptEntry>();
      const render = vi.fn(async () => ({ bytes, format: PNG_FORMAT }));
      const service = yield* serviceOf({
        stamp: async () => ({ size: 100, mtimeMs: 10 }),
        render,
        cache: {
          get: async (key) => entries.get(key),
          put: (key, entry) =>
            Effect.sync(() => {
              entries.set(key, entry);
            }),
        },
      });
      yield* Effect.promise(() => service.resolve(user));
      const rendered = yield* Effect.promise(() => service.resolve(group));
      expect(rendered).toMatchObject({
        provenance: "rendered",
      });
      expect(render).toHaveBeenCalledTimes(2);
    }),
  );

  it.effect("keeps a database with no Server ID on a local identity", () =>
    Effect.gen(function* () {
      const db = yield* fixtureDb(null);
      const standalone = {
        annotation,
        source: {
          ...databaseSource,
          database: { ...databaseSource.database, serverID: null },
        },
        reads: db.reads,
        paths,
      };
      const request = yield* excerptRequest(standalone);
      expect(request).not.toBeNull();
      const otherServerRequest = yield* excerptRequest({
        ...standalone,
        source: apiSource,
      });
      expect(otherServerRequest).toBeNull();
      expect(excerptKey(request!, fakeReaderEngine)).not.toBe(
        excerptKey(
          (yield* excerptRequest({
            ...standalone,
            paths: { ...paths, dataDir: "/copied-zotero" },
          }))!,
          fakeReaderEngine,
        ),
      );
    }),
  );

  it.effect("refuses a source that names another database or Library", () =>
    Effect.gen(function* () {
      const db = yield* fixtureDb();
      const options = {
        annotation,
        source: databaseSource,
        reads: db.reads,
        paths,
      };
      const otherServerRequest = yield* excerptRequest({
        ...options,
        source: { ...apiSource, serverID: "OTHER1234567" },
      });
      expect(otherServerRequest).toBeNull();
      for (const database of [
        { ...databaseSource.database, serverID: "OTHER1234567" },
        { ...databaseSource.database, serverID: null },
        { ...databaseSource.database, localUserKey: "OTHER" },
        { ...databaseSource.database, userID: null },
      ]) {
        const otherDatabaseRequest = yield* excerptRequest({
          ...options,
          source: { ...databaseSource, database },
        });
        expect(otherDatabaseRequest).toBeNull();
      }
      const otherLibraryRequest = yield* excerptRequest({
        ...options,
        source: { ...databaseSource, libraryID: 2 },
      });
      expect(otherLibraryRequest).toBeNull();
      const otherAnnotationRequest = yield* excerptRequest({
        ...options,
        annotation: { ...annotation, key: "ANNOT001" },
      });
      expect(otherAnnotationRequest).toBeNull();
    }),
  );
});

describe("Excerpt request for an Indexed Key", () => {
  const dataDir = "/zotero";
  const keyPaths = { dataDir, baseAttachmentPath: "/linked" };

  const scenarioReads = (wrap?: InProcessReadsOptions["wrap"]) =>
    Effect.acquireDisposable(
      Effect.promise(async () => {
        await using stack = new AsyncDisposableStack();
        const scenario = stack.use(
          openScenarioDatabase(connectClient, { annotations: true }),
        );
        const zoteroReads = stack.use(
          inProcessReadsService(sharedClientOpener(scenario.db), { wrap }),
        );
        const lease = stack.use(await zoteroReads.acquireRead());
        return Object.assign(stack.move(), { reads: lease.reads });
      }),
    );

  it.effect.each([
    ["ANN2IMAG", "file-unavailable"],
    ["ANN2HGHT", "not-an-image-annotation"],
    ["ZZZZZZZZ", "annotation-not-found"],
  ] as const)(
    "names the true cause when no local Zotero data directory holds the files (%s)",
    ([key, code]) =>
      Effect.gen(function* () {
        const db = yield* scenarioReads();
        const noFiles = { dataDir: null, baseAttachmentPath: null };
        const answerAnnotationImageResult = yield* answerAnnotationImage(
          cliInput({ key }),
          {
            read: (key) =>
              excerptRequestForKey({ reads: db.reads, key, paths: noFiles }),
            resolve: () => {
              throw new Error("No file source, so nothing is resolved");
            },
            publish: () => {
              throw new Error("No file source, so nothing is published");
            },
            exists: () => {
              throw new Error("No file source, so no file is read");
            },
          },
        );
        const answer: unknown = JSON.parse(answerAnnotationImageResult);
        expect(answer).toMatchObject({ ok: false, diagnostic: { code } });
        if (code === "file-unavailable")
          expect(answer).toMatchObject({
            diagnostic: {
              hint: stringContaining(
                "select Zotero on this computer as the library source",
              ),
            },
          });
      }),
  );

  it.effect(
    "builds the request of an image Annotation from its row and Attachment",
    () =>
      Effect.gen(function* () {
        const db = yield* scenarioReads();

        const request = yield* excerptRequestForKey({
          reads: db.reads,
          key: "ANN2IMAG",
          paths: keyPaths,
        });

        expect(request).toMatchObject({
          annotation: {
            key: "ANN2IMAG",
            parentKey: "PDF2LIVE",
            type: "image",
            color: "#ffd400",
            pageLabel: "iv",
            sortIndex: "00000|000003|00000",
            lock: null,
          },
          source: { kind: "zotero-db", libraryID: 1 },
          sourceScope: dataDir,
          attachmentKey: "PDF2LIVE",
          libraryID: 1,
          pdfPath: posix.join(dataDir, "storage", "PDF2LIVE", "exact.pdf"),
          zoteroPngPath: posix.join(
            dataDir,
            "cache",
            "library",
            "ANN2IMAG.png",
          ),
        });
      }),
  );

  it.effect(
    "builds the request of a non-image Annotation, which the image command rejects",
    () =>
      Effect.gen(function* () {
        const db = yield* scenarioReads();

        const request = yield* excerptRequestForKey({
          reads: db.reads,
          key: "ANN2HGHT",
          paths: keyPaths,
        });

        expect(request).toMatchObject({
          annotation: { key: "ANN2HGHT", type: "highlight" },
          zoteroPngPath: null,
        });
        const answerAnnotationImageResult = yield* answerAnnotationImage(
          cliInput({ key: "ANN2HGHT" }),
          {
            read: (key) =>
              excerptRequestForKey({ reads: db.reads, key, paths: keyPaths }),
            resolve: () => {
              throw new Error("A non-image Annotation is never resolved");
            },
            publish: () => {
              throw new Error("A non-image Annotation is never published");
            },
            exists: () => Effect.succeed(false),
          },
        );
        const answer: unknown = JSON.parse(answerAnnotationImageResult);
        expect(answer).toMatchObject({
          ok: false,
          diagnostic: { code: "not-an-image-annotation" },
        });
      }),
  );

  it.effect.each([
    ["no Annotation has the key", "ZZZZZZZZ"],
    ["the source holds no Library of the key", "ANN2IMAGg9999"],
  ] as const)("resolves to nothing where %s", ([, key]) =>
    Effect.gen(function* () {
      const db = yield* scenarioReads();

      const excerptRequestForKeyResult = yield* excerptRequestForKey({
        reads: db.reads,
        key,
        paths: keyPaths,
      });
      expect(excerptRequestForKeyResult).toBeNull();
    }),
  );

  it.effect("fails with the reader's own message where a read fails", () =>
    Effect.gen(function* () {
      const db = yield* scenarioReads((client) => ({
        ...client,
        AnnotationSources: (() =>
          Effect.fail(
            DbUnavailable.make({ message: "database disk is locked" }),
          )) as typeof client.AnnotationSources,
      }));

      const failure = yield* Effect.flip(
        excerptRequestForKey({
          reads: db.reads,
          key: "ANN2IMAG",
          paths: keyPaths,
        }),
      );

      expect(failure).toBeInstanceOf(ExcerptSourceUnavailable);
      expect(failure).toMatchObject({ message: "database disk is locked" });
    }),
  );
});

describe("savedExcerptRequestFor", () => {
  const resolve = (snapshot: Effect.Effect<never, DbUnavailable>) =>
    savedExcerptRequestFor({ annotation, source: databaseSource }).pipe(
      Effect.provideService(
        ZoteroReads,
        stubService<ZoteroReads["Service"]>("ZoteroReads", { snapshot }),
      ),
      Effect.provideService(
        ZoteroPref,
        stubService<ZoteroPref["Service"]>("ZoteroPref", {
          current: Effect.succeed(
            stubService<ZoteroPrefSnapshot>("ZoteroPrefSnapshot", paths),
          ),
        }),
      ),
    );

  it.effect("answers null where the database cannot answer", () =>
    Effect.gen(function* () {
      const rendered = yield* resolve(
        Effect.fail(DbUnavailable.make({ message: "database disk is locked" })),
      );
      expect(rendered).toBeNull();
    }),
  );

  it.effect("lets an interrupt through rather than answering null", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(resolve(Effect.interrupt));
      expect(Exit.hasInterrupts(exit)).toBe(true);
    }),
  );
});
