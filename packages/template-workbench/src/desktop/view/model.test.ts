import type { WorkbenchHostDeps } from "#__fixtures__/view.ts";
import { expect, it } from "@effect/vitest";
import { Deferred, Effect, Queue, Stream, SubscriptionRef } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { TestClock } from "effect/testing";
import type { App } from "obsidian";
import { TFile } from "obsidian";
import { vi } from "vitest";

import { defaults } from "@zotlit/notes/__fixtures__/settings.ts";
import { fileProfileAtom } from "@zotlit/notes/obsidian/profile/atoms.ts";
import { defaultBindingsAtom } from "@zotlit/notes/obsidian/profile/atoms.ts";
import {
  partialDocumentsAtom,
  partialNamesAtom,
  templateRevisionAtom,
} from "@zotlit/notes/obsidian/template/atoms.ts";
import type { MetadataEvent } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { noteSourceAtom } from "@zotlit/plugin-services/obsidian/note-index/atoms.ts";
import type {
  NoteIndex,
  NoteIndexChange,
} from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import { zoteroStateAtom } from "@zotlit/zotero-reads/client/atoms.ts";
import type { ItemSnapshot } from "@zotlit/zotero-reads/contract/snapshot/types.ts";

import {
  holdTemplateWorkbenchModel,
  makeTemplateWorkbenchModel,
  readEphemeralWorkbench,
  readSavedWorkbench,
  savedWorkbench,
} from "./model.ts";

import { whenAtom } from "#__fixtures__/atoms.ts";
import { makeWorkbenchHost } from "#__fixtures__/view.ts";
import { WorkbenchDocumentController } from "#core/document/index.ts";
import { DEFAULT_PROFILE_SOURCE, SAMPLE_ITEMS } from "#core/render/index.ts";
import { fakeHost } from "#obsidian/workbench-ui/__fixtures__/test-host.tsx";
import {
  chooseItem,
  createWorkbenchEditor,
  INITIAL_CHOICES,
  INITIAL_VIEW,
  setAdvanced,
  setTab,
} from "#obsidian/workbench-ui/index.tsx";

const reach = <A>(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<A>,
  done: (value: A) => boolean,
) =>
  Effect.acquireUseRelease(
    Effect.gen(function* () {
      const values = yield* Queue.unbounded<A>();
      const release = registry.subscribe(
        atom,
        (value) => Queue.offerUnsafe(values, value),
        { immediate: true },
      );
      return { values, release };
    }),
    ({ values }) =>
      Effect.gen(function* () {
        for (;;) {
          const item = yield* Queue.take(values);
          if (done(item)) break;
        }
      }),
    ({ release }) => Effect.sync(release),
  );

const FIRST = "FIRST234";
const LATER = "LATER234";
const SNAPSHOT: ItemSnapshot = SAMPLE_ITEMS[0]!;

const itemHost = Effect.fn(function* (
  answer: "held" | "paper" | "child" | "missing" = "held",
  noteIndex?: Partial<NoteIndex["Service"]>,
) {
  const started = yield* Queue.unbounded<string>();
  const interrupted = new Map<string, Deferred.Deferred<void>>();
  const snapshots: string[] = [];
  const stopped = (key: string) => {
    let signal = interrupted.get(key);
    if (!signal) interrupted.set(key, (signal = Deferred.makeUnsafe<void>()));
    return signal;
  };
  const itemOf = (key: string, itemType: string) =>
    new Map([
      [
        key,
        {
          key,
          creators: [],
          primaryCreatorType: null,
          fields: { itemType, title: key },
        },
      ],
    ]) as never;
  const zoteroReads = stubService<WorkbenchHostDeps["zoteroReads"]>(
    "ZoteroReads",
    {
      state: "ready",
      reads: stubService<WorkbenchHostDeps["zoteroReads"]["reads"]>(
        "ZoteroReadsApi",
        {
          ItemsByIndexedKeys: ({ indexedKeys }) => {
            const key = indexedKeys[0]!;
            Queue.offerUnsafe(started, key);
            if (answer === "held")
              return Effect.callback<never>(() =>
                Deferred.succeed(stopped(key), undefined),
              );
            return Effect.succeed(
              answer === "missing"
                ? (new Map() as never)
                : itemOf(key, answer === "child" ? "attachment" : "book"),
            );
          },
        },
      ),
      acquireRead: () =>
        Promise.resolve(
          stubService<
            Awaited<ReturnType<WorkbenchHostDeps["zoteroReads"]["acquireRead"]>>
          >("ZoteroReadLease", {
            reads: stubService<WorkbenchHostDeps["zoteroReads"]["reads"]>(
              "ZoteroReadsApi",
              {
                ItemSnapshot: (({
                  selection,
                }: {
                  selection: { key: string };
                }) =>
                  Effect.sync(() => {
                    snapshots.push(selection.key);
                    return SNAPSHOT;
                  })) as never,
              },
            ),
            [Symbol.asyncDispose]: () => Promise.resolve(),
          }),
        ),
    },
  );
  const host = makeWorkbenchHost({ zoteroReads }, noteIndex && { noteIndex });
  const model = makeTemplateWorkbenchModel();
  const choose = (id: string) =>
    host.registry.update(model.view, chooseItem({ id, title: id }));
  const hold = (): Disposable => ({
    [Symbol.dispose]: holdTemplateWorkbenchModel(host.registry, model),
  });
  const settled = Effect.exit(
    AtomRegistry.getResult(host.registry, model.chosen, {
      suspendOnWaiting: true,
    }),
  );
  const interruptedOf = (key: string) => Deferred.await(stopped(key));
  return {
    ...host,
    model,
    hold,
    choose,
    started,
    interruptedOf,
    snapshots,
    settled,
  };
});

it.effect("interrupts the older Item read when a newer choice is made", () =>
  Effect.gen(function* () {
    const host = yield* itemHost();
    using _held = host.hold();
    host.choose(FIRST);
    const item = yield* Queue.take(host.started);
    expect(item).toBe(FIRST);
    host.choose(LATER);
    const startedLater = yield* Queue.take(host.started);
    expect(startedLater).toBe(LATER);
    yield* host.interruptedOf(FIRST);
    expect(host.registry.get(host.model.read).status).toBe("loading");
    expect(host.registry.get(host.model.item)).toEqual({
      id: LATER,
      title: LATER,
    });
    expect(host.registry.get(host.model.title)).toBe(LATER);
  }),
);

it.effect("reads the chosen Item once for every surface that shows it", () =>
  Effect.gen(function* () {
    const host = yield* itemHost("paper");
    using _held = host.hold();
    host.choose(FIRST);
    yield* host.settled;
    expect(host.registry.get(host.model.read)).toMatchObject({
      status: "ready",
      snapshot: SNAPSHOT,
    });
    expect(host.registry.get(host.model.title)).toBe(FIRST);
    host.registry.update(host.model.view, setTab("annotation"));
    const items = yield* Queue.takeAll(host.started);
    expect(items).toEqual([FIRST]);
    expect(host.snapshots).toEqual([FIRST]);
  }),
);

it.effect(
  "renders the preview again when the chosen Item gets a Literature Note",
  () =>
    Effect.gen(function* () {
      const notes: TFile[] = [];
      const changes = yield* Queue.unbounded<NoteIndexChange>();
      const { registry, model, ...host } = yield* itemHost("paper", {
        changes: Stream.fromQueue(changes),
        getNotesByItemKey: () => Effect.succeed(notes),
      });
      using _held = host.hold();
      const preview = fakeHost();
      const runtime = Atom.runtime(TestClock.layer());
      using editor = createWorkbenchEditor({
        host: preview,
        controller: new WorkbenchDocumentController(DEFAULT_PROFILE_SOURCE),
        registry,
        runtime,
        view: model.view,
        itemData: model.itemData,
      });
      const { itemData, scheduler } = editor.model;
      const clock = AsyncResult.getOrThrow(registry.get(runtime));
      const quietTime = TestClock.adjust(300).pipe(
        Effect.provideContext(clock),
      );
      host.choose(FIRST);
      yield* host.settled;
      yield* quietTime;
      const first = yield* Queue.take(preview.started);
      first.answer({ creationBody: "New note" });
      yield* Effect.promise(() =>
        whenAtom(registry, scheduler.state, ({ result }) => result !== null),
      );

      const file = Object.assign(new TFile(), { path: "notes/paper.md" });
      notes.push(file);
      yield* Queue.offer(changes, { type: "changed", file });
      yield* Effect.promise(() =>
        whenAtom(registry, noteSourceAtom(FIRST), (path) => path === file.path),
      );
      yield* quietTime;
      expect(registry.get(itemData)).toMatchObject({
        literatureNotePath: file.path,
      });
      expect(preview.renders).toHaveLength(2);
    }),
);

it.effect("names no Shared Partial while the template folder is loading", () =>
  Effect.gen(function* () {
    const getPartialDocuments = vi.fn(() => {
      throw new Error("the loading service cannot list partials");
    });
    const host = makeWorkbenchHost({
      templates: stubService<WorkbenchHostDeps["templates"]>("Template", {
        outcome: Effect.succeed({ state: "running" }),
        getPartialDocuments,
        "compile-status-changed": Stream.empty,
      }),
    });
    const release = host.registry.mount(partialNamesAtom);
    yield* reach(host.registry, partialDocumentsAtom, AsyncResult.isSuccess);
    expect(host.registry.get(partialNamesAtom)).toEqual([]);
    expect(getPartialDocuments).not.toHaveBeenCalled();
    release();
  }),
);

it.effect(
  "reports no database problem while a degraded source still serves a client",
  () =>
    Effect.gen(function* () {
      const host = makeWorkbenchHost({
        zoteroReads: stubService<WorkbenchHostDeps["zoteroReads"]>(
          "ZoteroReads",
          { state: "degraded", served: true },
        ),
      });
      const model = makeTemplateWorkbenchModel();
      using _held: Disposable = {
        [Symbol.dispose]: holdTemplateWorkbenchModel(host.registry, model),
      };
      yield* reach(
        host.registry,
        zoteroStateAtom,
        (reads) => reads.state === "degraded",
      );
      expect(host.registry.get(model.unavailable)).toEqual([]);
    }),
);

it.effect(
  "keeps authoring state available while the database is degraded",
  () =>
    Effect.gen(function* () {
      const host = makeWorkbenchHost({
        zoteroReads: stubService<WorkbenchHostDeps["zoteroReads"]>(
          "ZoteroReads",
          { state: "degraded" },
        ),
      });
      const model = makeTemplateWorkbenchModel();
      using _held: Disposable = {
        [Symbol.dispose]: holdTemplateWorkbenchModel(host.registry, model),
      };
      host.registry.update(model.view, (view) =>
        chooseItem({ id: FIRST, title: "Offline paper" })(
          setAdvanced(true)(view),
        ),
      );
      yield* reach(
        host.registry,
        model.unavailable,
        (messages) => messages.length === 1,
      );
      expect(host.registry.get(model.view)).toMatchObject({
        advanced: true,
        item: { id: FIRST, title: "Offline paper" },
      });
      expect(host.registry.get(model.unavailable)).toHaveLength(1);
    }),
);

it.effect.each(["child", "missing"] as const)(
  "fails the read of a chosen Item that is a %s Item",
  (answer) =>
    Effect.gen(function* () {
      const host = yield* itemHost(answer);
      using _held = host.hold();
      host.choose(FIRST);
      yield* host.settled;
      expect(host.registry.get(host.model.read)).toMatchObject({
        status: "error",
        snapshot: null,
      });
      expect(host.snapshots).toEqual([]);
    }),
);

it.effect(
  "interrupts the Item read and the open chooser when the leaf closes",
  () =>
    Effect.gen(function* () {
      const host = yield* itemHost();
      const closed = Deferred.makeUnsafe<void>();
      const held = host.hold();
      host.choose(FIRST);
      host.registry.set(
        host.model.chooseItem,
        Effect.never.pipe(
          Effect.onInterrupt(() => Deferred.succeed(closed, undefined)),
        ),
      );
      const item = yield* Queue.take(host.started);
      expect(item).toBe(FIRST);
      held[Symbol.dispose]();
      yield* host.interruptedOf(FIRST);
      yield* Deferred.await(closed);
    }),
);

it("round-trips the saved and ephemeral state through Schema", () => {
  const view = {
    ...INITIAL_VIEW,
    tab: "properties" as const,
    root: "annotation" as const,
    advanced: true,
    item: { id: FIRST, title: "First" },
  };
  const saved = JSON.parse(
    JSON.stringify(
      savedWorkbench({
        defaultDraft: false,
        view,
        choices: {
          ...INITIAL_CHOICES,
          annotationId: "note-1",
          variant: "alt",
          citationExample: null,
          preview: {
            mode: "update",
            live: false,
            showMarkdown: true,
            showManaged: false,
          },
        },
        panels: {
          fields: { pinned: true, hidden: true, width: 360 },
          preview: { shown: true, width: 520, height: 55 },
        },
        partial: { context: "citation", profile: "books" },
      }),
    ),
  ) as unknown;
  expect(readSavedWorkbench(saved)).toEqual({
    defaultDraft: false,
    tab: "properties",
    root: null,
    advanced: true,
    itemIndexedKey: FIRST,
    annotationId: "note-1",
    partialContext: "citation",
    partialProfile: "books",
    panels: {
      fields: { pinned: true, hidden: true, width: 360 },
      preview: { shown: true, width: 520, height: 55 },
    },
    preview: {
      mode: "update",
      live: false,
      showMarkdown: true,
      showManaged: false,
    },
    citation: { variant: "alt", citationExample: null },
  });
  expect(
    readSavedWorkbench({ variant: "sideways", citationExample: "two-items" })
      ?.citation,
  ).toEqual({ citationExample: "two-items" });
  expect(
    readSavedWorkbench({ preview: { mode: "draft", live: false } })?.preview,
  ).toEqual({ live: false });
  expect(
    readSavedWorkbench({
      panels: {
        fields: { shown: "yes", width: 300 },
        preview: { shown: true, width: 100 },
      },
    })?.panels,
  ).toEqual({ preview: { shown: true, width: 240 } });
  expect(
    readSavedWorkbench({
      panels: {
        fields: { shown: true, width: 5000 },
        preview: { shown: true, width: 1400 },
      },
    })?.panels,
  ).toEqual({
    preview: { shown: true, width: 1400 },
  });
  expect(
    readSavedWorkbench({
      panels: {
        fields: { pinned: true, hidden: false, width: 900 },
        preview: { shown: false, width: 400 },
      },
    })?.panels,
  ).toEqual({
    fields: { pinned: true, hidden: false, width: 480 },
    preview: { shown: false, width: 400 },
  });
  expect(
    readSavedWorkbench({
      panels: { fields: { pinned: "yes", hidden: false, width: 300 } },
    })?.panels,
  ).toEqual({});
  expect(
    readSavedWorkbench({
      panels: {
        fields: { shown: true, width: 300, height: 30 },
        preview: { shown: true, width: 400, height: 95 },
      },
    })?.panels,
  ).toEqual({
    preview: { shown: true, width: 400, height: 80 },
  });
  expect(
    readSavedWorkbench({
      panels: { preview: { shown: true, width: 400, height: "tall" } },
    })?.panels,
  ).toEqual({});
  expect(
    readSavedWorkbench({
      tab: "nowhere",
      advanced: "yes",
      itemIndexedKey: null,
    }),
  ).toMatchObject({ tab: null, advanced: null, itemIndexedKey: null });
  expect(readSavedWorkbench({})?.itemIndexedKey).toBeUndefined();
  const ephemeral = {
    zotlitTemplateWorkbench: {
      context: '["a.md",null]',
      selection: { slice: "note", range: { from: 1, to: 4 } },
      selected: 2,
      field: "title",
      scroll: { note: { top: 10, left: -5 }, bad: { top: "x" } },
    },
    focus: true,
  };
  expect(readEphemeralWorkbench(JSON.parse(JSON.stringify(ephemeral)))).toEqual(
    {
      context: '["a.md",null]',
      focus: true,
      selection: { slice: "note", range: { from: 1, to: 4 } },
      selected: 2,
      field: "title",
      scroll: { note: { top: 10, left: 0 } },
    },
  );
  expect(readEphemeralWorkbench({ zotlitTemplateWorkbench: {} })).toBeNull();
});

it.effect(
  "reloads partial names on compilation and leaves them held on local presentation changes",
  () =>
    Effect.gen(function* () {
      const revision = yield* SubscriptionRef.make(0);
      const read = vi.fn(() => []);
      const host = makeWorkbenchHost({
        templates: stubService<WorkbenchHostDeps["templates"]>("Template", {
          getPartialDocuments: read,
          "compile-status-changed": Stream.map(
            Stream.drop(SubscriptionRef.changes(revision), 1),
            () => undefined,
          ),
        }),
      });
      const release = host.registry.mount(partialDocumentsAtom);
      const ready = reach(
        host.registry,
        partialDocumentsAtom,
        (result) => AsyncResult.isSuccess(result) && !result.waiting,
      );
      yield* ready;
      const count = read.mock.calls.length;
      const model = makeTemplateWorkbenchModel();
      const releaseModel = holdTemplateWorkbenchModel(host.registry, model);
      host.registry.update(model.view, setAdvanced(true));
      expect(read).toHaveBeenCalledTimes(count);
      const before = host.registry.get(templateRevisionAtom);
      yield* SubscriptionRef.set(revision, 1);
      yield* reach(
        host.registry,
        templateRevisionAtom,
        (current) => current >= before + 1,
      );
      expect(host.registry.get(templateRevisionAtom)).toBe(before + 1);
      yield* ready;
      expect(read).toHaveBeenCalledTimes(count + 1);
      releaseModel();
      release();
    }),
);

it.effect("keeps default bindings stable when another setting changes", () =>
  Effect.gen(function* () {
    const settings = yield* SubscriptionRef.make(defaults);
    const host = makeWorkbenchHost({
      settings: {
        current: SubscriptionRef.get(settings),
        changes: SubscriptionRef.changes(settings),
      },
    });
    const values: unknown[] = [];
    const release = host.registry.subscribe(
      defaultBindingsAtom,
      (value) => values.push(value),
      { immediate: true },
    );
    const before = host.registry.get(defaultBindingsAtom);
    yield* SubscriptionRef.set(settings, {
      ...defaults,
      "template.folder": "other-templates",
    });
    const { templateFolderAtom } = yield* Effect.promise(
      () => import("@zotlit/notes/obsidian/template/atoms.ts"),
    );
    const releaseFolder = host.registry.mount(templateFolderAtom);
    yield* reach(
      host.registry,
      templateFolderAtom,
      (folder) => folder === "other-templates",
    );
    expect(host.registry.get(defaultBindingsAtom)).toBe(before);
    expect(values).toEqual([before]);
    releaseFolder();
    release();
  }),
);

it.effect("reads a note's Profile again when its metadata changes", () =>
  Effect.gen(function* () {
    const file = Object.assign(new TFile(), { path: "notes/paper.md" });
    const events = yield* SubscriptionRef.make<MetadataEvent>({
      _tag: "resolved",
    });
    const reads = yield* SubscriptionRef.make(0);
    const profileOf = vi.fn<
      NonNullable<WorkbenchHostDeps["profile"]>["profileOf"]
    >(() =>
      Effect.as(
        SubscriptionRef.update(reads, (count) => count + 1),
        {
          ok: false,
          stamped: { stamp: "old", id: undefined },
        },
      ),
    );
    const host = makeWorkbenchHost(
      {
        profile: stubService<NonNullable<WorkbenchHostDeps["profile"]>>(
          "Profile",
          { profileOf },
        ),
        app: stubService<NonNullable<WorkbenchHostDeps["app"]>>("App", {
          vault: stubService<App["vault"]>("Vault", {
            getFileByPath: () => file,
          }),
        }),
      },
      { metadata: SubscriptionRef.changes(events) },
    );
    const atom = fileProfileAtom(file.path);
    const release = host.registry.mount(atom);
    yield* reach(host.registry, atom, AsyncResult.isSuccess);
    const count = profileOf.mock.calls.length;
    yield* SubscriptionRef.set(events, {
      _tag: "changed",
      file,
      data: "",
      cache: {},
    });
    yield* SubscriptionRef.changes(reads).pipe(
      Stream.filter((read) => read >= count + 1),
      Stream.take(1),
      Stream.runDrain,
    );
    expect(profileOf).toHaveBeenCalledTimes(count + 1);
    release();
  }),
);
