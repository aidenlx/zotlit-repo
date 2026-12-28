import { isDeepStrictEqual } from "node:util";

import {
  Clock,
  Context,
  DateTime,
  Deferred,
  Effect,
  Exit,
  Layer,
  PubSub,
  Queue,
  Schema,
  Scope,
  Stream,
} from "effect";
import type { Duration } from "effect";
import { TestClock } from "effect/testing";
import { expect, vi } from "vitest";

import { createFixtureSchema } from "@zotlit/db-testing";
import { createClient } from "@zotlit/db/__fixtures__/client";
import type { NodeDatabaseClient } from "@zotlit/db/client/node";
import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { AbortError } from "@zotlit/plugin-kernel/abort-error.ts";
import { effectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { toInstant } from "@zotlit/plugin-kernel/worker/effect-clock.ts";
import { buildRuntime } from "@zotlit/plugin-kernel/effect-layer.ts";
import { yieldToMain } from "@zotlit/plugin-kernel/yield-to-main.ts";
import {
  layerQueryClients,
  QueryClients,
} from "@zotlit/plugin-services/core/query-client/service.ts";
import type { WireTag } from "@zotlit/plugin-services/core/zotero-local-api/wire.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import type { ZoteroPrefSnapshot } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import {
  annotationItem,
  annotationPage,
  createAccepted,
  createRefused,
  createUnchanged,
  localApiClient,
  notFound,
  rootOk,
  ROUGIER_ANNOTATIONS,
  SERVER_ID,
  testClockAtNow,
  staleVersion,
  staleVersionPatch,
  unreachable,
  writeAccepted,
} from "@zotlit/plugin-services/obsidian/zotero-local-api/__fixtures__.ts";
import type {
  ClientOptions,
  WireAnnotation,
  ZoteroAnswers,
  ZoteroRequest,
} from "@zotlit/plugin-services/obsidian/zotero-local-api/__fixtures__.ts";
import { ZoteroLocalApi } from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";
import { normalizeText } from "@zotlit/zotero-compat";
import {
  inProcessReadsService,
  sharedClientOpener,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type {
  ZoteroReadLease,
  ZoteroReadsApi,
  ZoteroReadsEvent,
} from "@zotlit/zotero-reads/client/service.ts";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/rpc.ts";
import { formatIndexedKey, parseIndexedKey } from "@zotlit/zotero-types/keys";

import { deviceDisk } from "./device-disk.ts";
import { sharedRepository } from "./send-target/shared-repository.ts";

import type { NewAnnotationKey } from "#core/unsent-annotation/new-key.ts";
import type { UnsentAnnotation } from "#core/unsent-annotation/model.ts";
import { nextStep } from "#core/unsent-annotation/model.ts";
import { ExcerptImageService } from "#obsidian/excerpt-image/service.ts";
import type { AvailableExcerpt } from "#obsidian/excerpt-image/service.ts";

import type {
  AnnotationList,
  AnnotationRecord,
  AnnotationSource,
} from "#obsidian/annotation-repository/service.ts";
import {
  AnnotationRepository,
  DatabaseChangeRounds,
  layerAnnotationRepository,
} from "#obsidian/annotation-repository/service.ts";
import type { TextFieldDraft } from "#obsidian/annotation-repository/core/model.ts";
import type { GeometryEdit, TextField } from "#obsidian/annotation-repository/write.ts";

export const NOW = toInstant(DateTime.makeUnsafe("2026-09-16T15:52:21Z"));

export const FIXTURE_ROWS = `
  insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key)
    values
      (46, 1, '2025-02-04 12:00:00', '2025-02-04 12:00:00', 1, 'RUGIER24'),
      (47, 2, '2025-02-04 12:00:00', '2025-02-04 12:00:00', 1, 'RGRPDF24'),
      (48, 4, '2026-08-23 16:17:50', '2026-08-23 16:17:50', 1, 'PUPR5FG5'),
      (49, 4, '2026-08-23 16:18:01', '2026-08-23 16:18:01', 1, 'FDRFQ7C2'),
      (50, 4, '2026-08-23 16:18:11', '2026-08-23 16:18:11', 1, 'K3JRFLFQ'),
      (51, 4, '2026-08-23 16:18:18', '2026-08-23 16:19:07', 1, 'HRK7BG32'),
      (52, 4, '2026-08-23 16:19:19', '2026-08-23 16:19:30', 1, 'C94NJNYG'),
      (55, 4, '2026-08-23 16:20:09', '2026-08-23 16:20:21', 1, 'TYY6Z6ZF'),
      (56, 4, '2026-08-23 16:20:12', '2026-08-23 16:20:18', 1, '4PE492KU'),
      (70, 2, '2025-02-19 12:00:00', '2025-02-19 12:00:00', 1, 'EPUBBKS2'),
      (71, 4, '2025-02-19 12:00:00', '2025-02-19 12:00:00', 1, 'EPUBMRK2');

  insert into itemAttachments (itemID, parentItemID, linkMode, contentType, path)
    values
      (47, 46, 2, 'application/pdf', 'attachments/rougier-2014.pdf'),
      (70, null, 0, 'application/epub+zip', 'storage:reader.epub');

  insert into itemAnnotations
    (itemID, parentItemID, type, text, comment, color, pageLabel, sortIndex, position, isExternal)
    values
      (48, 47, 1, 'Identify Your Message', null, '#2ea8e5', '1',
        '00000|002041|00170',
        '{"pageIndex":0,"rects":[[265.833,611.202,374.503,620.019]]}', 0),
      (49, 47, 3, null, null, '#ffd400', '2',
        '00001|001860|00047',
        '{"pageIndex":1,"rects":[[48.75,395.509,570,743.723]]}', 0),
      (50, 47, 5,
        'Scientific visualization is classically defined as the process of graphically displaying scientific data.',
        null, '#ff6666', '1', '00000|000434|00180',
        '{"pageIndex":0,"rects":[[67.011,612.638,211.485,620.77],[58.054,601.98,211.489,610.112],[58.054,591.321,153.781,599.454]]}', 0),
      (51, 47, 6, null, 'Making figures is hard :(', '#a28ae5', '1',
        '00000|000191|00088',
        '{"pageIndex":0,"fontSize":14,"rotation":0,"rects":[[398.804,685.107,560.804,702.107]]}', 0),
      (52, 47, 2, null, 'some text comment', '#ffd400', '1',
        '00000|003354|00170',
        '{"pageIndex":0,"rects":[[566.901,598.393,588.901,620.393]]}', 0),
      (55, 47, 4, null, null, '#5fb236', '1', '00000|000040|00100',
        '{"pageIndex":0,"width":2,"paths":[[66.964,674.348,66.629,673.26,66.629,672.214]]}', 0),
      (56, 47, 4, null, null, '#f19837', '1', '00000|000067|00104',
        '{"pageIndex":0,"width":2,"paths":[[203.571,673.009,204.45,672.256,205.266,671.628]]}', 0),
      (71, 70, 1, 'A paragraph in a reflowable book', null, '#ffd400', null,
        '00000|000000|00000',
        '{"type":"FragmentSelector","value":"epubcfi(/6/4!/4/2)"}', 0);
`;

export const REMEMBERED_KEY = "XmplApiKey0000000000000000000001";

export const sentBody = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

export async function writable(
  stack: AsyncDisposableStack,
  answers: ZoteroAnswers = {},
  options: {
    key?: string;
    newKey?: (attachmentKey: string) => NewAnnotationKey;
    external?: readonly string[];
    shared?: boolean;
    disk?: ReturnType<typeof deviceDisk>;
  } = {},
) {
  const { newKey, external, shared, disk } = options;
  const key = "key" in options ? options.key : REMEMBERED_KEY;
  const harness = await setup(
    stack,
    {
      children: () => annotationPage(ROUGIER_ANNOTATIONS),
      item: () => annotationItem(afterWrite("PUPR5FG5", { color: "#ff6666" })),
      ...answers,
    },
    { key, newKey, external, shared, disk },
  );
  const held = stack.use(harness.repository.hold(["RGRPDF24"]));
  await switchToLocalApi(harness.repository);
  await harness.repository.read("RGRPDF24");
  return { ...harness, held };
}

export function afterWrite(
  key: string,
  patch: Partial<WireAnnotation>,
): WireAnnotation {
  const record = ROUGIER_ANNOTATIONS.find((entry) => entry.key === key);
  if (!record) throw new Error(`No fixture annotation ${key}`);
  return { ...record, ...patch };
}

export async function switchToLocalApi(
  repository: RepositoryClient,
): Promise<void> {
  const announced = nextChange(repository);
  const list = await repository.read("RGRPDF24");
  if (list?.source.kind !== "zotero-local-api") await announced;
}

export async function setup(
  stack: AsyncDisposableStack,
  answers: ZoteroAnswers = { root: unreachable },
  options: ClientOptions & {
    newKey?: (attachmentKey: string) => NewAnnotationKey;
    persistedExcerpt?: (
      annotation: AnnotationRecord,
      source: AnnotationSource,
    ) => Promise<string | null>;
    external?: readonly string[];
    group?: GroupLibrary;
    shared?: boolean;
    disk?: ReturnType<typeof deviceDisk>;
  } = {},
) {
  const {
    shared = false,
    disk = deviceDisk(),
    newKey = madeKeys(),
    persistedExcerpt,
    external = [],
    group,
    ...clientOptions
  } = options;
  const client = createClient(":memory:");
  stack.defer(() => client.sqlite.close());
  createFixtureSchema(client.sqlite);
  client.sqlite.exec(FIXTURE_ROWS);
  for (const key of external) markExternal(client, key);
  client.sqlite.exec(
    `insert into version (schema, version) values ('userdata', 129), ('compatibility', 9);
     insert into libraries (libraryID, type, version, clientVersion) values (1, 'user', 0, 37);
     update items set version = 0, clientVersion = 29 where itemID = 48;
     insert into settings (setting, key, value) values ('localAPI', 'serverID', '${SERVER_ID}');`,
  );
  if (group) moveToGroup(client, group);

  const reads = stack.use(inProcessReadsService(sharedClientOpener(client)));
  const acquireRead = vi.fn(() => reads.acquireRead());
  const refresh = vi.fn(() => Promise.resolve());
  const dbBus = Effect.runSync(PubSub.unbounded<ZoteroReadsEvent>());
  stack.defer(() => Effect.runSync(PubSub.shutdown(dbBus)));
  const dbEvents = {
    emit: (_event: "changed") => {
      PubSub.publishUnsafe(dbBus, { _tag: "changed" });
    },
  };
  const unavailable = (error: unknown) =>
    Schema.is(DbUnavailable)(error)
      ? error
      : DbUnavailable.make({
          message: error instanceof Error ? error.message : String(error),
        });
  const snapshot = Effect.acquireDisposable(
    Effect.tryPromise({
      try: () => acquireRead(),
      catch: unavailable,
    }),
  ).pipe(Effect.map((lease) => lease.reads));
  const readsService = stubService<ZoteroReads["Service"]>("ZoteroReads", {
    snapshot,
    reads: stubService<ZoteroReads["Service"]["reads"]>("ZoteroReads.reads", {
      AnnotationLockFacts: ((
        ...args: Parameters<ZoteroReadsApi["AnnotationLockFacts"]>
      ) =>
        Effect.scoped(
          Effect.flatMap(snapshot, (reads) =>
            reads.AnnotationLockFacts(...args),
          ),
        )) as ZoteroReadsApi["AnnotationLockFacts"],
    }),
    refresh: Effect.tryPromise({
      try: () => refresh(),
      catch: unavailable,
    }),
    events: Stream.fromPubSub(dbBus),
  });

  const {
    disposable: localApiDisposable,
    service: localApiService,
    bridge: localApiBridge,
    requests,
    prefEvents,
  } = await localApiClient(answers, clientOptions);
  stack.use(localApiDisposable);
  const pref = Layer.succeed(
    ZoteroPref,
    stubService<ZoteroPref["Service"]>("ZoteroPref", {
      current: Effect.succeed({
        dataDir: "/Zotero",
        baseAttachmentPath: null,
      } as ZoteroPrefSnapshot),
    }),
  );
  const excerptBaselines = vi.fn();
  const excerptImages = stubService<ExcerptImageService["Service"]>(
    "ExcerptImageService",
    {
      stored: ({ annotation, source }) =>
        Effect.promise(async () => {
          excerptBaselines();
          if (!persistedExcerpt) return null;
          const fingerprint = await persistedExcerpt(annotation, source);
          return fingerprint === null
            ? null
            : ({ identity: { fingerprint } } as AvailableExcerpt);
        }),
    },
  );

  const runtime = buildRuntime(
    Layer.mergeAll(
      Layer.succeed(ZoteroReads, readsService),
      layerQueryClients,
      Layer.succeed(ZoteroLocalApi, localApiService),
      Layer.succeed(ExcerptImageService, excerptImages),
      pref,
    ).pipe(Layer.provideMerge(testClockAtNow)),
    stack,
  );
  const dependencies = await runtime.context();
  const repositoryScope = Scope.forkUnsafe(runtime.scope, "parallel");
  const closeRepository = () =>
    runtime.runPromise(Scope.close(repositoryScope, Exit.void));
  stack.defer(closeRepository);
  const notices = testNotifier();
  let changesHandled = 0;
  const handledWaiters = new Set<() => void>();
  const repositoryContext = await runtime.runPromise(
    Layer.buildWithScope(
      (shared
        ? sharedRepository(disk, notices.layer)
        : layerAnnotationRepository({ newKey })
      ).pipe(
        Layer.provide(
          Layer.succeedContext(
            Context.add(dependencies, DatabaseChangeRounds, {
              handled: () => {
                changesHandled += 1;
                for (const waiter of handledWaiters) waiter();
              },
            }),
          ),
        ),
      ),
      repositoryScope,
    ),
  );
  const databaseChangesHandled = (count: number): Promise<void> =>
    new Promise((resolve) => {
      const waiter = () => {
        if (changesHandled < count) return;
        handledWaiters.delete(waiter);
        resolve();
      };
      handledWaiters.add(waiter);
      waiter();
    });
  const layerClock = Context.get(dependencies, Clock.Clock);
  const built = Context.get(repositoryContext, AnnotationRepository);
  const service = shared ? onClock(built, layerClock) : built;
  const bridge = effectBridge(runtime);
  const repository = repositoryClient(service, bridge, closeRepository);
  const queryClient = Object.assign(runtime.runSync(QueryClients), {
    bridge,
    runtime,
  });
  const adjustLayerClock = (duration: Duration.Input) =>
    TestClock.adjust(duration).pipe(
      Effect.provideService(Clock.Clock, layerClock),
    );
  const arrived = Effect.gen(function* () {
    if (!shared) return;
    for (let ticks = 0; ticks < ARRIVES_WITHIN_TICKS; ticks++) {
      yield* adjustLayerClock("1 second");
      yield* Effect.promise(() => yieldToMain());
      if (!disk.records().some(isUnsent)) return;
    }
    expect.fail("The change did not arrive in Zotero");
  });
  return {
    repository,
    service,
    runtime,
    adjustLayerClock,
    arrived,
    client,
    db: { acquireRead, refresh },
    dbEvents,
    databaseChangesHandled,
    acquireRead,
    excerptBaselines,
    queryClient,
    localApiService,
    localApiBridge,
    bridge,
    requests,
    prefEvents,
    disk,
    notices,
    closeRepository,
  };
}

const isEffect = (value: unknown): value is Effect.Effect<unknown> =>
  Effect.isEffect(value);

const onClock = (
  service: AnnotationRepository["Service"],
  clock: Clock.Clock,
): AnnotationRepository["Service"] => {
  const timed = (value: unknown): unknown => {
    if (typeof value === "function")
      return (...args: unknown[]) => timed(Reflect.apply(value, service, args));
    return isEffect(value)
      ? Effect.provideService(value, Clock.Clock, clock)
      : value;
  };
  return new Proxy(service, {
    get: (target, property) => timed(Reflect.get(target, property)),
  });
};

const ARRIVES_WITHIN_TICKS = 200;
const isUnsent = (record: UnsentAnnotation) => nextStep(record) !== null;

const desktopWith = (shared: boolean) => ({
  shared,
  setup: (
    stack: AsyncDisposableStack,
    answers?: ZoteroAnswers,
    options?: Parameters<typeof setup>[2],
  ) => setup(stack, answers, { ...options, shared }),
  writable: (
    stack: AsyncDisposableStack,
    answers?: ZoteroAnswers,
    options?: Parameters<typeof writable>[2],
  ) => writable(stack, answers, { ...options, shared }),
});

export const OLD_DESKTOP = desktopWith(false);
export const NEW_DESKTOP = desktopWith(true);
export const DESKTOPS = [
  ["old writer", OLD_DESKTOP],
  ["shared service", NEW_DESKTOP],
] as const;

export const scopedStack = Effect.acquireRelease(
  Effect.sync(() => new AsyncDisposableStack()),
  (stack) => Effect.promise(() => stack.disposeAsync()),
);

export function draftUntil(
  service: AnnotationRepository["Service"],
  { field, annotationKey }: { field: TextField; annotationKey: string },
  done: (draft: TextFieldDraft | null) => boolean,
): Effect.Effect<TextFieldDraft | null> {
  return Effect.scoped(
    Effect.gen(function* () {
      const changed = yield* Queue.unbounded<void>();
      yield* Stream.runForEach(service.annotationChanged, (key) =>
        key === annotationKey ? Queue.offer(changed, undefined) : Effect.void,
      ).pipe(Effect.forkScoped({ startImmediately: true }));
      let draft = yield* service.textDraftFor(field, annotationKey);
      while (!done(draft)) {
        yield* Queue.take(changed);
        draft = yield* service.textDraftFor(field, annotationKey);
      }
      return draft;
    }),
  );
}

export function listUntil(
  service: AnnotationRepository["Service"],
  attachmentKey: string,
  done: (list: AnnotationList) => boolean,
): Effect.Effect<AnnotationList> {
  return Effect.scoped(
    Effect.gen(function* () {
      const changed = yield* Queue.unbounded<string>();
      yield* Stream.runForEach(service.annotationsChanged, (key) =>
        Queue.offer(changed, key),
      ).pipe(Effect.forkScoped({ startImmediately: true }));
      for (;;) {
        const list = (yield* service.peek(attachmentKey))?.value;
        if (list && done(list)) return list;
        yield* Queue.take(changed);
      }
    }),
  );
}

export function settledDraft(
  service: AnnotationRepository["Service"],
  field: TextField,
  annotationKey = "PUPR5FG5",
) {
  return draftUntil(service, { field, annotationKey }, (draft) => !draft);
}

type FixtureEvents = {
  "annotations-changed": (attachmentKey: string) => void;
  "excerpt-pixels-changed": (
    record: AnnotationRecord,
    source: AnnotationSource,
  ) => void;
  "capability-changed": () => void;
  "annotation-changed": (annotationKey: string) => void;
  "history-changed": (attachmentKey: string) => void;
  "write-conflict": (annotationKey: string, attachmentKey: string) => void;
};

type PromiseMember =
  | "createAnnotation"
  | "deleteAnnotation"
  | "deleteAnnotations"
  | "keepBothComments"
  | "patchColor"
  | "patchColors"
  | "patchComment"
  | "patchGeometry"
  | "read"
  | "redo"
  | "refresh"
  | "retryTextDraft"
  | "retryWrite"
  | "submitTags"
  | "submitTextField"
  | "undo";

type Shape = AnnotationRepository["Service"];

type PlainMembers = {
  [K in Exclude<keyof Shape, "capability" | "probe">]: Shape[K] extends (
    ...args: infer P
  ) => Effect.Effect<infer A, unknown>
    ? (...args: P) => K extends PromiseMember ? Promise<A> : A
    : never;
} & {
  readonly capability: Effect.Success<Shape["capability"]>;
  probe(): Promise<void>;
};

export type RepositoryClient = PlainMembers & {
  listen<K extends keyof FixtureEvents>(
    event: K,
    callback: FixtureEvents[K],
  ): () => void;
} & AsyncDisposable;

const PROMISE_MEMBERS = new Set<PropertyKey>([
  "createAnnotation",
  "deleteAnnotation",
  "deleteAnnotations",
  "keepBothComments",
  "patchColor",
  "patchColors",
  "patchComment",
  "patchGeometry",
  "probe",
  "read",
  "redo",
  "refresh",
  "retryTextDraft",
  "retryWrite",
  "submitTags",
  "submitTextField",
  "undo",
]);

export function repositoryClient(
  service: AnnotationRepository["Service"],
  bridge: EffectBridge,
  dispose: () => Promise<void>,
): RepositoryClient {
  return new Proxy({} as RepositoryClient, {
    get(_target, property) {
      if (property === Symbol.asyncDispose) return dispose;
      if (property === "listen") {
        return <K extends keyof FixtureEvents>(
          event: K,
          callback: FixtureEvents[K],
        ): (() => void) => {
          switch (event) {
            case "annotations-changed":
              return bridge.subscribe(service.annotationsChanged, (key) =>
                (callback as FixtureEvents["annotations-changed"])(key),
              );
            case "excerpt-pixels-changed":
              return bridge.subscribe(
                service.excerptPixelsChanged,
                ({ record, source }) =>
                  (callback as FixtureEvents["excerpt-pixels-changed"])(
                    record,
                    source,
                  ),
              );
            case "capability-changed":
              return bridge.subscribe(service.capabilityChanges, () =>
                (callback as FixtureEvents["capability-changed"])(),
              );
            case "annotation-changed":
              return bridge.subscribe(service.annotationChanged, (key) =>
                (callback as FixtureEvents["annotation-changed"])(key),
              );
            case "history-changed":
              return bridge.subscribe(service.historyChanged, (key) =>
                (callback as FixtureEvents["history-changed"])(key),
              );
            case "write-conflict":
              return bridge.subscribe(service.writeConflicts, (conflict) =>
                (callback as FixtureEvents["write-conflict"])(
                  conflict.annotationKey,
                  conflict.attachmentKey,
                ),
              );
          }
        };
      }
      if (property === "capability") return bridge.runSync(service.capability);
      if (property === "probe") return () => bridge.runPromise(service.probe);
      const member = service[property as keyof typeof service];
      if (typeof member !== "function") return member;
      return (...args: unknown[]): unknown => {
        const effect = (
          member as (...args: unknown[]) => Effect.Effect<unknown>
        )(...args);
        return PROMISE_MEMBERS.has(property)
          ? bridge.runPromise(effect)
          : bridge.runSync(effect);
      };
    },
  });
}

export function useFakeTimers(): void {
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "Date",
    ],
  });
}

export function leaseOver(
  stack: AsyncDisposableStack,
  client: ReturnType<typeof createClient>,
): Promise<ZoteroReadLease> {
  return stack
    .use(inProcessReadsService(sharedClientOpener(client)))
    .acquireRead();
}

export function markExternal(
  client: ReturnType<typeof createClient>,
  key: string,
): void {
  client.sqlite
    .prepare(
      "update itemAnnotations set isExternal = 1 where itemID = (select itemID from items where key = ?)",
    )
    .run(key);
}

export const GROUP_ID = 4711;

export const GROUP_ATTACHMENT = `RGRPDF24g${GROUP_ID}`;

export interface GroupLibrary {
  createdBy: Readonly<Record<string, number | null>>;
  userID?: number;
}

export function moveToGroup(
  client: ReturnType<typeof createClient>,
  { createdBy, userID }: GroupLibrary,
): void {
  const db = client.sqlite;
  db.exec(
    `insert into libraries (libraryID, type, version, clientVersion) values (2, 'group', 0, 37);
     insert into groups (groupID, libraryID) values (${GROUP_ID}, 2);
     update items set libraryID = 2 where itemID between 46 and 56;`,
  );
  const users = new Set(
    [...Object.values(createdBy), userID].filter((id) => id != null),
  );
  for (const id of users)
    db.prepare("insert into users (userID, name) values (?, ?)").run(
      id,
      `user-${id}`,
    );
  for (const [key, creator] of Object.entries(createdBy))
    db.prepare(
      "insert into groupItems (itemID, createdByUserID) values ((select itemID from items where key = ?), ?)",
    ).run(key, creator);
  if (userID !== undefined)
    db.prepare(
      "insert into settings (setting, key, value) values ('account', 'userID', ?)",
    ).run(userID);
}

export function collect<A>(
  stream: Stream.Stream<A>,
  push: (value: A) => Effect.Effect<unknown>,
) {
  return Effect.forkChild(
    Stream.runForEach(stream, (value) => push(value)),
    {
      startImmediately: true,
    },
  );
}

export function nextChange(
  repository: RepositoryClient,
  expected = 1,
): Promise<readonly string[]> {
  return new Promise((resolve) => {
    const announced: string[] = [];
    const off = repository.listen("annotations-changed", (key) => {
      announced.push(key);
      if (announced.length < expected) return;
      off();
      resolve(announced);
    });
  });
}

export function nextChangeOf(
  service: Shape,
  expected = 1,
): Effect.Effect<Effect.Effect<readonly string[]>> {
  const announced: string[] = [];
  return Effect.flatMap(Deferred.make<void>(), (reached) =>
    collect(service.annotationsChanged, (key) =>
      Effect.suspend(() => {
        announced.push(key);
        return announced.length < expected
          ? Effect.void
          : Deferred.succeed(reached, undefined);
      }),
    ).pipe(
      Effect.as(
        Deferred.await(reached).pipe(
          Effect.map((): readonly string[] => announced),
        ),
      ),
    ),
  );
}

export const switchServiceToLocalApi = Effect.fnUntraced(function* (
  service: Shape,
  attachmentKey: string = "RGRPDF24",
) {
  const announced = yield* nextChangeOf(service);
  const list = yield* service.read(attachmentKey);
  if (list?.source.kind !== "zotero-local-api") yield* announced;
});

export function madeKeys() {
  let made = 2345;
  return (attachmentKey: string): NewAnnotationKey => {
    const group = parseIndexedKey(attachmentKey)?.groupID ?? null;
    return formatIndexedKey(`MADE${made++}`, group) as NewAnnotationKey;
  };
}

interface SentAnnotation {
  key: string;
  version: number;
  annotationType?: string;
  annotationText?: string;
  annotationComment?: string;
  annotationColor?: string;
  annotationPageLabel?: string;
  annotationSortIndex?: string;
  annotationPosition?: string;
  tags?: Required<WireTag>[];
}

const writtenTo = (
  standing: WireAnnotation,
  sent: SentAnnotation,
): WireAnnotation => {
  const { annotationComment: comment, annotationPosition: position } = sent;
  const fields = {
    type: sent.annotationType,
    text: sent.annotationText,
    comment: comment === undefined ? undefined : normalizeText(comment),
    color: sent.annotationColor,
    pageLabel: sent.annotationPageLabel,
    sortIndex: sent.annotationSortIndex,
    position:
      position === undefined ? undefined : (JSON.parse(position) as unknown),
    tags: sent.tags?.map(({ tag, type }) => (type === 0 ? tag : { tag, type })),
  };
  const given = Object.entries(fields).filter(([, to]) => to !== undefined);
  return { ...standing, ...Object.fromEntries(given) };
};

export function zoteroLibrary(
  seed: readonly WireAnnotation[] = ROUGIER_ANNOTATIONS,
) {
  const held = new Map<string, WireAnnotation>(
    seed.map((entry) => [entry.key, { ...entry }]),
  );
  let libraryVersion = 37;
  let next: ((request: ZoteroRequest) => Promise<Response> | Response) | null =
    null;
  let hold: Promise<void> | null = null;
  let running = true;
  const keyOf = ({ url }: ZoteroRequest): string =>
    url.pathname.split("/").at(-1) ?? "";
  const keep = (record: WireAnnotation): WireAnnotation => {
    libraryVersion += 1;
    const kept = { ...record, version: libraryVersion };
    held.set(record.key, kept);
    return kept;
  };
  const erase = (key: string): void => {
    if (held.delete(key)) libraryVersion += 1;
  };
  const post = (request: ZoteroRequest): Response => {
    const [sent] = JSON.parse(request.body ?? "[]") as SentAnnotation[];
    if (!sent) return createRefused();
    const { key, version } = sent;
    const standing = held.get(key);
    if ((standing?.version ?? 0) !== version)
      return createRefused(
        412,
        `item version mismatch: expected ${version}, found ${standing?.version}`,
      );
    const [, , library, groupID] = request.url.pathname.split("/");
    const written = writtenTo(
      standing ?? {
        key,
        ...(library === "groups" && { groupID: Number(groupID) }),
        version: 0,
        type: "",
        sortIndex: "",
        position: null,
      },
      sent,
    );
    return standing && isDeepStrictEqual(written, standing)
      ? createUnchanged(key)
      : createAccepted(keep(written));
  };
  const patch = (request: ZoteroRequest): Response => {
    const standing = held.get(keyOf(request));
    if (!standing) return notFound();
    const sent = JSON.parse(request.body ?? "{}") as SentAnnotation;
    if (sent.version !== standing.version) return staleVersionPatch();
    keep(writtenTo(standing, sent));
    return writeAccepted(libraryVersion);
  };
  return {
    answers: {
      root: () => (running ? rootOk() : unreachable()),
      children: () =>
        running
          ? annotationPage([...held.values()], { libraryVersion })
          : unreachable(),
      item: (request) => {
        if (!running) return unreachable();
        const entry = held.get(keyOf(request));
        return entry ? annotationItem(entry) : notFound();
      },
      items: () =>
        running ? annotationPage([], { libraryVersion }) : unreachable(),
      write: async (request) => {
        if (!running) return unreachable();
        if (hold) await hold;
        const answer = next;
        next = null;
        if (answer) return await answer(request);
        if (request.method === "POST") return post(request);
        if (request.method === "DELETE") {
          const key = keyOf(request);
          if (!held.has(key)) return notFound();
          erase(key);
          return writeAccepted(libraryVersion);
        }
        return patch(request);
      },
    } satisfies ZoteroAnswers,
    at(key: string): WireAnnotation | null {
      return held.get(key) ?? null;
    },
    changeInZotero(key: string, patch: Partial<WireAnnotation>): void {
      const entry = held.get(key);
      if (entry) keep({ ...entry, ...patch });
    },
    eraseInZotero(key: string): void {
      erase(key);
    },
    added(): readonly WireAnnotation[] {
      return [...held.values()].filter(
        ({ key }) => !seed.some((entry) => entry.key === key),
      );
    },
    quit(): void {
      running = false;
    },
    start(): void {
      running = true;
    },
    restoreInZotero(key: string): void {
      const entry = seed.find((candidate) => candidate.key === key);
      if (entry) keep(entry);
    },
    closeAfterNextCreate(): void {
      next = (request) => {
        post(request);
        running = false;
        return Promise.reject(new AbortError("Zotero closed"));
      };
    },
    open(): void {
      running = true;
    },
    answerNextWrite(
      answer: (request: ZoteroRequest) => Promise<Response> | Response,
    ): void {
      next = answer;
    },
    holdWrites(): () => void {
      const { promise, resolve } = Promise.withResolvers<void>();
      hold = promise;
      return () => {
        hold = null;
        resolve();
      };
    },
  };
}

type ReadCounters = Pick<
  Awaited<ReturnType<typeof setup>>,
  "acquireRead" | "excerptBaselines"
>;

export function clearReads(counters: ReadCounters): void {
  counters.acquireRead.mockClear();
  counters.excerptBaselines.mockClear();
}

export function batchReads(counters: ReadCounters): number {
  return (
    counters.acquireRead.mock.calls.length -
    counters.excerptBaselines.mock.calls.length
  );
}

const READING_ORDER = [
  ["TYY6Z6ZF", "ink"],
  ["4PE492KU", "ink"],
  ["HRK7BG32", "text"],
  ["K3JRFLFQ", "underline"],
  ["PUPR5FG5", "highlight"],
  ["C94NJNYG", "note"],
  ["FDRFQ7C2", "image"],
];

const DATABASE_SOURCE = {
  kind: "zotero-db",
  database: { userID: null, localUserKey: null, serverID: SERVER_ID },
  libraryID: 1,
  libraryRevision: 37,
} as const;

const DRAFT = {
  type: "highlight",
  color: "#FFD400",
  comment: "",
  text: "Identify Your Message",
  pageLabel: "1",
  sortIndex: "00000|002041|00170",
  position: {
    pageIndex: 0,
    rects: [[265.833_4, 611.202_4, 374.503_4, 620.019_4]],
  },
} as const;

const MADE: WireAnnotation = {
  key: "MADE2345",
  version: 42,
  type: "highlight",
  text: "Identify Your Message",
  color: "#ffd400",
  pageLabel: "1",
  sortIndex: "00000|002041|00170",
  position: { pageIndex: 0, rects: [[265.833, 611.202, 374.503, 620.019]] },
};

function colorOf(list: AnnotationList | null, key: string): string | null {
  return list?.annotations.find((record) => record.key === key)?.color ?? null;
}

function annotationRows(client: NodeDatabaseClient): unknown[] {
  return client.sqlite
    .prepare("select * from itemAnnotations order by itemID")
    .all();
}

function zoteroHolding(annotationKey: string) {
  const library = zoteroLibrary();
  if (!library.at(annotationKey))
    throw new Error(`No fixture annotation ${annotationKey}`);
  return {
    answers: library.answers,
    get held(): WireAnnotation | null {
      return library.at(annotationKey);
    },
    heldOf: (key: string) => library.at(key),
    changeInZotero(patch: Partial<WireAnnotation>): void {
      library.changeInZotero(annotationKey, patch);
    },
    eraseInZotero(): void {
      library.eraseInZotero(annotationKey);
    },
    refuseNextWrite(): void {
      library.answerNextWrite(() => staleVersion());
    },
  };
}

const MOVES: Readonly<Record<string, readonly GeometryEdit[]>> = {
  PUPR5FG5: [
    {
      position: { pageIndex: 0, rects: [[265.833, 610.202, 374.503, 619.019]] },
      sortIndex: "00000|002042|00170",
    },
    {
      position: { pageIndex: 0, rects: [[265.833, 609.202, 374.503, 618.019]] },
      sortIndex: "00000|002043|00170",
    },
  ],
  K3JRFLFQ: [
    {
      position: {
        pageIndex: 0,
        rects: [
          [67.011, 611.638, 211.485, 619.77],
          [58.054, 600.98, 211.489, 609.112],
          [58.054, 590.321, 153.781, 598.454],
        ],
      },
      sortIndex: "00000|000435|00180",
    },
  ],
};

function moved(annotationKey: string, step = 0): GeometryEdit {
  const edit = MOVES[annotationKey]?.[step];
  if (!edit) throw new Error(`No move ${step} for ${annotationKey}`);
  return edit;
}

type SentTag = Required<WireTag>;

function zoteroTagging(
  annotationKey: string,
  tags: NonNullable<WireAnnotation["tags"]>,
) {
  const library = zoteroLibrary(
    ROUGIER_ANNOTATIONS.map((entry) =>
      entry.key === annotationKey ? { ...entry, tags } : entry,
    ),
  );
  const patches: { version: number; tags: SentTag[] }[] = [];
  const patchWaiters: { count: number; reached: () => void }[] = [];
  const stored = () => library.at(annotationKey)!;
  return {
    answers: {
      ...library.answers,
      write: (request) => {
        const body = JSON.parse(request.body ?? "{}") as
          | SentAnnotation
          | SentAnnotation[];
        const sent = Array.isArray(body) ? body[0] : body;
        if (sent?.tags) {
          patches.push({ version: sent.version, tags: sent.tags });
          for (const waiter of patchWaiters)
            if (patches.length >= waiter.count) waiter.reached();
        }
        return library.answers.write(request);
      },
    } satisfies ZoteroAnswers,
    patches,
    patched(count: number): Promise<void> {
      const { promise, resolve } = Promise.withResolvers<void>();
      patchWaiters.push({ count, reached: resolve });
      if (patches.length >= count) resolve();
      return promise;
    },
    get tags() {
      return stored().tags;
    },
    get comment() {
      return stored().comment;
    },
    get text() {
      return stored().text;
    },
    changeInZotero(patch: Partial<WireAnnotation>): void {
      library.changeInZotero(annotationKey, patch);
    },
    holdWrites: () => library.holdWrites(),
  };
}

const TAGGED = ["review", { tag: "nlp", type: 1 }, "todo"] as const;

export {
  READING_ORDER,
  DATABASE_SOURCE,
  DRAFT,
  MADE,
  colorOf,
  annotationRows,
  zoteroHolding,
  moved,
  zoteroTagging,
  TAGGED,
};
