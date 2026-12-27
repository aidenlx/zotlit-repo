// @vitest-environment happy-dom
import { it } from "@effect/vitest";
import {
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Scope,
  Stream,
} from "effect";
import type { App, TFile } from "obsidian";
import { Scope as ObsidianScope } from "obsidian";
import { beforeEach, afterEach, expect } from "vitest";

import {
  Menu,
  resetMockPlatform,
  setMockPlatform,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import type { PdfReaderView } from "@zotlit/pdf-reader/obsidian";
beforeEach(() => setMockPlatform({ isMacOS: false }));
afterEach(() => resetMockPlatform());

import type { OpenReaderView } from "#__fixtures__/pdf-annotation-editor/editor.ts";
import type { AnnotationRepository } from "#obsidian/annotation-repository/service.ts";

import { MemoryWorkspace } from "@zotlit/obsidian-kit/__fixtures__/obsidian-workspace.ts";
import { askToQuit } from "@zotlit/obsidian-kit/__fixtures__/quit.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import { PdfAnnotationEditor } from "./service.ts";

import {
  scopedStack,
  writable,
  zoteroLibrary,
} from "#__fixtures__/annotation-repository.ts";
import { onlineRepository } from "#__fixtures__/online-annotations.ts";
import {
  annotationReads,
  attachmentReads,
  capabilityGestures,
  markGestures,
  pdfReader,
  readerSettings,
} from "#__fixtures__/pdf-annotation-editor.ts";
import {
  attachReader,
  attachSourceReader,
  editorFixtureLayer,
} from "#__fixtures__/pdf-annotation-editor/editor.ts";

const host = () => {
  const workspace = new MemoryWorkspace();
  const reader = pdfReader();
  const view = stubService<PdfReaderView & OpenReaderView>("PdfReaderView", {
    file: stubService<TFile>("TFile", {
      path: "attachments/rougier-2014.pdf",
    }),
    leaf: undefined,
    app: stubService<App>("App", {}),
    fake: reader,
    containerEl: document.createElement("div"),
    scope: new ObsidianScope(),
  });
  const app = stubService<App>("App", {});
  return { workspace, reader, view, app };
};

it.effect(
  "ends the session Stream and withdraws bindings when its layer closes",
  () =>
    Effect.gen(function* () {
      const h = host();
      const scope = yield* Effect.acquireRelease(Scope.make(), (scope) =>
        Scope.close(scope, Exit.void),
      );
      const layer = editorFixtureLayer({
        app: h.app,
        workspace: h.workspace,
        attachments: attachmentReads(),
        annotations: annotationReads(),
        capabilityGestures: capabilityGestures(),
        markGestures: markGestures(),
        noteIndex: { getNotesByItemKey: () => Effect.succeed([]) },
        settings: readerSettings(),
      });
      const context = yield* Layer.build(layer).pipe(
        Effect.provideService(Scope.Scope, scope),
      );
      const editor = Context.get(context, PdfAnnotationEditor);
      const announced = yield* Stream.runCollect(editor.sessionAdded).pipe(
        Effect.forkScoped({ startImmediately: true }),
      );
      const attached = attachReader(editor, h.view);
      h.workspace.layoutReady();
      const bindings = yield* editor.bindings;
      expect(bindings).toHaveLength(1);
      yield* Scope.close(scope, Exit.succeed(undefined));
      const closedBindings = yield* editor.bindings;
      expect(closedBindings).toEqual([]);
      const announcedResult = yield* Fiber.join(announced);
      expect(announcedResult).toEqual(["attachments/rougier-2014.pdf"]);
      h.reader.navigateTo("#page=1&zt-annotation=PUPR5FG5");
      attached?.[Symbol.dispose]();
      const detachedBindings = yield* editor.bindings;
      expect(detachedBindings).toEqual([]);
    }),
);

it.effect(
  "leaves a delayed layout callback and a late attach inert after scope close",
  () =>
    Effect.gen(function* () {
      const h = host();
      const scope = yield* Effect.acquireRelease(Scope.make(), (scope) =>
        Scope.close(scope, Exit.void),
      );
      const context = yield* Layer.build(
        editorFixtureLayer({
          app: h.app,
          workspace: h.workspace,
          attachments: attachmentReads(),
          annotations: annotationReads(),
          capabilityGestures: capabilityGestures(),
          markGestures: markGestures(),
          noteIndex: { getNotesByItemKey: () => Effect.succeed([]) },
          settings: readerSettings(),
        }),
      ).pipe(Effect.provideService(Scope.Scope, scope));
      const editor = Context.get(context, PdfAnnotationEditor);
      yield* Scope.close(scope, Exit.succeed(undefined));
      h.workspace.layoutReady();
      expect(attachReader(editor, h.view)).toBeUndefined();
      const bindings = yield* editor.bindings;
      expect(bindings).toEqual([]);
    }),
);

it.effect(
  "interrupts a pending annotation read when the editor scope closes",
  () =>
    Effect.gen(function* () {
      const h = host();
      const started = yield* Deferred.make<void>();
      const stopped = yield* Deferred.make<void>();
      const scope = yield* Effect.acquireRelease(Scope.make(), (scope) =>
        Scope.close(scope, Exit.void),
      );
      const annotations = annotationReads();
      annotations.read.mockImplementation(() =>
        Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Effect.never),
          Effect.onInterrupt(() => Deferred.succeed(stopped, undefined)),
        ),
      );
      const context = yield* Layer.build(
        editorFixtureLayer({
          app: h.app,
          workspace: h.workspace,
          attachments: attachmentReads({
            kind: "resolved",
            attachmentKey: "RGRPDF24",
            itemKey: "ROUG2014",
            serverID: null,
            openable: true,
          }),
          annotations,
          capabilityGestures: capabilityGestures(),
          markGestures: markGestures(),
          noteIndex: { getNotesByItemKey: () => Effect.succeed([]) },
          settings: readerSettings(),
        }),
      ).pipe(Effect.provideService(Scope.Scope, scope));
      const editor = Context.get(context, PdfAnnotationEditor);
      attachReader(editor, h.view);
      h.workspace.layoutReady();
      expect(annotations.read).toHaveBeenCalledOnce();
      yield* Deferred.await(started);
      const binding = (yield* editor.bindings)[0]!;
      yield* Scope.close(scope, Exit.succeed(undefined));
      yield* Deferred.await(stopped);
      yield* Effect.promise(() => binding.refreshed);
      const bindings = yield* editor.bindings;
      expect(bindings).toEqual([]);
    }),
);

it.effect(
  "offers Undo in More options of a PDF of the online library after a delete",
  () =>
    Effect.gen(function* () {
      const h = host();
      const { service: annotations } = yield* onlineRepository();
      const context = yield* Layer.build(
        editorFixtureLayer({
          app: h.app,
          workspace: h.workspace,
          attachments: attachmentReads(),
          annotations,
          capabilityGestures: capabilityGestures(),
          markGestures: markGestures(),
          noteIndex: { getNotesByItemKey: () => Effect.succeed([]) },
          settings: readerSettings(),
        }),
      );
      const editor = Context.get(context, PdfAnnotationEditor);
      attachSourceReader(editor, h.view, {
        key: "RGRPDF24",
        owner: "zotlit-attachment",
      });
      h.reader.openDocument();
      const binding = (yield* editor.bindings)[0]!;
      yield* Effect.promise(() => binding.refreshed);
      const moreOptions = () => {
        const menu = new Menu();
        h.workspace.trigger("leaf-menu", menu, { view: h.view });
        return menu.items;
      };
      expect(moreOptions().map(({ disabled }) => disabled)).toEqual([
        true,
        true,
      ]);

      yield* annotations.deleteAnnotation("PUPR5FG5");
      const [undo, redo] = moreOptions();
      expect(undo!.disabled).toBe(false);
      expect(redo!.disabled).toBe(true);
      undo!.click();
      yield* Effect.promise(() => binding.stepped);

      const held = yield* annotations.peek("RGRPDF24");
      expect(held!.value.annotations.map(({ key }) => key)).toContain(
        "PUPR5FG5",
      );
    }),
);

const quitWith = Effect.fnUntraced(function* (
  annotations: AnnotationRepository["Service"],
) {
  const h = host();
  yield* Layer.build(
    editorFixtureLayer({
      app: h.app,
      workspace: h.workspace,
      attachments: attachmentReads(),
      annotations,
      capabilityGestures: capabilityGestures(),
      markGestures: markGestures(),
      noteIndex: { getNotesByItemKey: () => Effect.succeed([]) },
      settings: readerSettings(),
    }),
  );
  yield* Effect.forEach(
    askToQuit((tasks) => h.workspace.trigger("quit", tasks)),
    (wait) => Effect.promise(() => wait),
    { concurrency: "unbounded" },
  );
});

it.effect.each<
  [
    string,
    (service: AnnotationRepository["Service"]) => Effect.Effect<unknown>,
    object,
  ]
>([
  [
    "comment",
    (service) => service.editTextField("comment", "PUPR5FG5", "Typed words"),
    { comment: "Typed words" },
  ],
  [
    "tag",
    (service) => service.editTags("PUPR5FG5", ["figure"]),
    { tags: ["figure"] },
  ],
])(
  "gives Zotero the %s typed less than a second before Obsidian quits",
  ([, type, stored]) =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroLibrary();
      const { service } = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      yield* type(service);

      yield* quitWith(service);

      expect(zotero.at("PUPR5FG5")).toMatchObject(stored);
    }),
);

it.effect(
  "stores a comment on the online library typed less than half a second before Obsidian quits",
  () =>
    Effect.gen(function* () {
      const { service, disk } = yield* onlineRepository();
      yield* service.hold(["RGRPDF24"]);
      yield* service.read("RGRPDF24");
      yield* service.editTextField("comment", "PUPR5FG5", "Typed words");
      const before = disk.records();

      yield* quitWith(service);

      expect(before).toEqual([]);
      expect(disk.records()).toMatchObject([
        { wish: { changes: { comment: { to: "Typed words" } } } },
      ]);
    }),
);
