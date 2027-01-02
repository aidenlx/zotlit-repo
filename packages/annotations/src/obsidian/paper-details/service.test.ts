import type { Screen, Way } from "#core/paper-details/model.ts";
import { expect, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Layer, Option, PubSub, Stream } from "effect";

import { MemoryDeviceStorage } from "@zotlit/obsidian-kit/__fixtures__/obsidian-device-storage.ts";
import { layerDeviceStorageFrom } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import type {
  PaperLinkResult,
  PaperUndoResult,
} from "@zotlit/plugin-services/core/zotero-writes/paper-link.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import { ZoteroPaperDetails } from "@zotlit/plugin-services/obsidian/zotero-files/paper-details.ts";
import type { WriteAuthorizationState } from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";
import { ZoteroLocalApi } from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";
import { PaperLinks } from "@zotlit/plugin-services/obsidian/zotero-writes/paper-links.ts";
import type {
  CompletePaperDetailsResponse,
  UndoPaperDetailsResponse,
} from "@zotlit/protocol";
import { readsStub } from "@zotlit/zotero-reads/__fixtures__/reads.ts";
import type { ZoteroReadsEvent } from "@zotlit/zotero-reads/client/service.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { layerPaperDetails, PaperDetails } from "./service.ts";

const FILE = "PDF2SLNE";
const PAPER = "PAPR2345";

const LINKED: PaperLinkResult = {
  _tag: "Done",
  paperKey: PAPER,
  title: "On Widgets",
  attachmentVersion: 2,
  link: {
    target: "server",
    attachmentKey: FILE,
    paperKey: PAPER,
    fileCollections: [],
    paper: { _tag: "New", version: 1 },
  },
};
const RECOGNIZED: CompletePaperDetailsResponse = {
  status: "done",
  attachmentKey: FILE,
  filename: "Lovelace - On Widgets.pdf",
  renamed: true,
  canUndo: true,
  parent: {
    key: PAPER,
    itemType: "journalArticle",
    title: "On Widgets",
    creators: [
      { firstName: "Ada", lastName: "Lovelace", creatorType: "author" },
    ],
    date: "2020",
    publicationTitle: "Widget Letters",
  },
};

interface Answers {
  complete?: Effect.Effect<CompletePaperDetailsResponse>;
  undoInZotero?: UndoPaperDetailsResponse;
  link?: PaperLinkResult;
  unlink?: PaperUndoResult;
}

const makeHost = Effect.fnUntraced(function* (answers: Answers) {
  const storage = new MemoryDeviceStorage();
  const events = yield* PubSub.unbounded<ZoteroReadsEvent>();
  const zotero = { hasPaper: false };
  const calls: string[] = [];
  let read = { ...zotero };
  const gives = <A>(call: string, answer: A, hasPaper: boolean | null) =>
    Effect.sync(() => {
      calls.push(call);
      if (hasPaper !== null) zotero.hasPaper = hasPaper;
      return answer;
    });

  const reads = readsStub({
    AttachmentSources: () =>
      Effect.sync(() => ({
        attachments: [
          {
            itemID: 7,
            key: FILE,
            libraryID: 1,
            groupID: null,
            path: "storage:draft.pdf",
            parentItemID: read.hasPaper ? 8 : null,
          },
        ],
        parentItems: read.hasPaper
          ? [{ itemID: 8, indexedKey: PAPER, fields: { title: "On Widgets" } }]
          : [],
      })),
    DisplayRefs: () => Stream.succeed([{ ref: { title: "draft.pdf" } }]),
  });
  const services = Layer.mergeAll(
    layerDeviceStorageFrom(storage),
    Layer.mock(ZoteroReads, {
      reads,
      snapshot: Effect.succeed(reads),
      events: Stream.fromPubSub(events),
      refresh: Effect.gen(function* () {
        calls.push("refresh");
        read = { ...zotero };
        yield* PubSub.publish(events, { _tag: "changed" } as ZoteroReadsEvent);
      }),
    }),
    Layer.succeed(
      LibrarySource,
      stubService<LibrarySource["Service"]>("LibrarySource", {
        active: "file",
        accessChanges: Stream.never,
      }),
    ),
    Layer.mock(ZoteroPref, { companionInstalled: Effect.succeed(true) }),
    Layer.mock(ZoteroLocalApi, {
      state: Effect.succeed({ kind: "probing" } as const),
      writeStateFor: () =>
        Effect.succeed(
          stubService<WriteAuthorizationState>("WriteAuthorizationState", {
            libraryReadOnly: false,
          }),
        ),
      changes: Stream.never,
      capabilityChanges: Stream.never,
    }),
    Layer.mock(PaperLinks, {
      attach: (_, paperKey) =>
        gives(
          `attach ${paperKey}`,
          answers.link ?? LINKED,
          answers.link ? null : true,
        ),
      attachToNew: (_, title) =>
        gives(
          `new ${title}`,
          answers.link ?? LINKED,
          answers.link ? null : true,
        ),
      undo: () =>
        gives(
          "unlink",
          answers.unlink ?? { _tag: "Undone", attachmentVersion: 3 },
          answers.unlink ? null : false,
        ),
    }),
    Layer.succeed(
      ZoteroPaperDetails,
      Option.some({
        complete: (_, from) =>
          Effect.andThen(
            gives(`complete ${from.source}`, null, true),
            answers.complete ?? Effect.succeed(RECOGNIZED),
          ),
        undo: () =>
          gives(
            "undo in Zotero",
            answers.undoInZotero ??
              ({
                status: "undone",
                attachmentKey: FILE,
                filename: "draft.pdf",
              } satisfies UndoPaperDetailsResponse),
            answers.undoInZotero ? null : false,
          ),
      }),
    ),
  );
  return {
    zotero,
    calls,
    session: <A, E>(run: Effect.Effect<A, E, PaperDetails | ZoteroReads>) =>
      Effect.provide(run, Layer.provideMerge(layerPaperDetails, services)),
  };
});

const settled = (isReady: (screen: Screen) => boolean) =>
  PaperDetails.use((details) =>
    details.screen(FILE).pipe(
      Stream.filter((screen) => isReady(screen)),
      Stream.runHead,
      Effect.map((screen) => Option.getOrThrow(screen)),
    ),
  );
const submit = (way: Way) =>
  PaperDetails.use((details) => details.submit(FILE, way));
const undo = PaperDetails.use((details) => details.undo(FILE));
const open = PaperDetails.use((details) => details.open(FILE));
const close = PaperDetails.use((details) => details.close(FILE));
const screenNow = settled(({ _tag }) => _tag !== "Loading");

it.effect.each<[Way, string]>([
  [{ name: "recognize" }, "complete file"],
  [{ name: "identifier", text: "10.1/x" }, "complete identifier"],
  [{ name: "existing", paperKey: PAPER }, `attach ${PAPER}`],
  [{ name: "title", title: "Mine" }, "new Mine"],
])("shows the paper of %o, then takes it back", ([way, call]) =>
  Effect.gen(function* () {
    const host = yield* makeHost({});
    yield* host.session(
      Effect.gen(function* () {
        const before = yield* screenNow;
        expect(before).toMatchObject({
          _tag: "Form",
          file: { title: "draft" },
          run: null,
        });
        yield* submit(way);
        expect(host.calls).toEqual([call, "refresh"]);
        const given = yield* screenNow;
        expect(given).toMatchObject({
          _tag: "Result",
          given: { way: way.name, paper: { key: PAPER, title: "On Widgets" } },
          undo: "ready",
        });
        yield* undo;
        const undone = yield* settled((screen) => screen._tag === "Form");
        expect(undone).toMatchObject({ run: { _tag: "Undone" } });
      }),
    );
  }),
);

it.effect("keeps the undo after a close and a restart", () =>
  Effect.gen(function* () {
    const host = yield* makeHost({});
    yield* host.session(
      submit({ name: "recognize" }).pipe(Effect.andThen(close)),
    );
    yield* host.session(
      Effect.gen(function* () {
        yield* open;
        const kept = yield* screenNow;
        expect(kept).toMatchObject({
          _tag: "Result",
          given: {
            paper: { byline: "Lovelace 2020 · Widget Letters" },
            renamedTo: "Lovelace - On Widgets.pdf",
          },
          undo: "ready",
        });
      }),
    );
  }),
);

it.effect("offers the ways again after the PDF left its paper in Zotero", () =>
  Effect.gen(function* () {
    const host = yield* makeHost({});
    yield* host.session(
      Effect.gen(function* () {
        yield* submit({ name: "recognize" });
        host.zotero.hasPaper = false;
        yield* ZoteroReads.use((zotero) => zotero.refresh);
        yield* open;
        const screen = yield* screenNow;
        expect(screen).toMatchObject({ _tag: "Form", run: null });
        const isOffered = yield* PaperDetails.use((details) =>
          details.hasResult(FILE),
        );
        expect(isOffered).toBe(false);
      }),
    );
  }),
);

it.effect("keeps the paper and says why, when Zotero refuses the undo", () =>
  Effect.gen(function* () {
    const host = yield* makeHost({
      unlink: { _tag: "Failed", reason: "changed" },
    });
    yield* host.session(
      Effect.gen(function* () {
        yield* submit({ name: "title", title: "Mine" });
        yield* undo;
        const refused = yield* screenNow;
        expect(refused).toMatchObject({
          _tag: "Result",
          undo: { refused: "changed" },
        });
        yield* close;
        const closed = yield* screenNow;
        expect(closed).toEqual({ _tag: "HasPaper", title: "On Widgets" });
      }),
    );
  }),
);

it.effect(
  "reads the library again after an unclear answer, before it offers a retry",
  () =>
    Effect.gen(function* () {
      const host = yield* makeHost({
        link: { _tag: "Failed", reason: "error" },
      });
      const submitted = submit({ name: "title", title: "Mine" });
      yield* host.session(
        Effect.gen(function* () {
          yield* submitted;
          expect(host.calls).toEqual(["new Mine", "refresh"]);
          const failed = yield* screenNow;
          expect(failed).toMatchObject({
            _tag: "Form",
            run: { _tag: "Failed", reason: "error" },
          });
          host.zotero.hasPaper = true;
          yield* submitted;
          const found = yield* settled((screen) => screen._tag !== "Form");
          expect(found).toMatchObject({ _tag: "HasPaper" });
        }),
      );
    }),
);

it.effect("tells which open files have a paper", () =>
  Effect.gen(function* () {
    const host = yield* makeHost({});
    const session = { target: { attachmentKey: FILE, itemKey: null } };
    const open = PaperDetails.use((details) =>
      details.openWithPaper(Stream.succeed(new Map([[1, session]]))).pipe(
        Stream.runHead,
        Effect.map((keys) => Option.getOrThrow(keys)),
      ),
    );
    yield* host.session(
      Effect.gen(function* () {
        const before = yield* open;
        expect(before).toEqual(new Set());
        yield* submit({ name: "title", title: "Mine" });
        const after = yield* open;
        expect(after).toEqual(new Set([FILE]));
      }),
    );
  }),
);

it.effect("sends one request for a file at a time", () =>
  Effect.gen(function* () {
    const answer = yield* Deferred.make<CompletePaperDetailsResponse>();
    const host = yield* makeHost({ complete: Deferred.await(answer) });
    yield* host.session(
      Effect.gen(function* () {
        const first = yield* Effect.forkChild(submit({ name: "recognize" }), {
          startImmediately: true,
        });
        yield* submit({ name: "title", title: "Mine" });
        yield* Deferred.succeed(answer, {
          status: "failed",
          reason: "no-match",
        });
        yield* Fiber.join(first);
      }),
    );
    expect(host.calls).toEqual(["complete file"]);
  }),
);
