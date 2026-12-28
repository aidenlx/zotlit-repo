import type { FakeReader } from "#__fixtures__/pdf-annotation-editor.ts";
import type { EditingCapability } from "#obsidian/annotation-repository/capability.ts";
import type {
  CreateOutcome,
  HistoryOutcome,
} from "#obsidian/annotation-repository/service.ts";
import { EditorView } from "@codemirror/view";
import { DateTime, Effect } from "effect";
import type { App, EventRef, View, Workspace, WorkspaceLeaf } from "obsidian";
import { Scope, TExternalFile } from "obsidian";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";

import { editorApp } from "@zotlit/obsidian-kit/__fixtures__/editor-app.ts";
import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { MemoryWorkspace } from "@zotlit/obsidian-kit/__fixtures__/obsidian-workspace.ts";
import { askToQuit } from "@zotlit/obsidian-kit/__fixtures__/quit.ts";
// @vitest-environment happy-dom
import {
  resetMockPlatform,
  setMockPlatform,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";
import { openNoteVault } from "@zotlit/plugin-services/obsidian/note-index/__fixtures__.ts";
import { NoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import type { ReaderTextSelection } from "@zotlit/reader-api";

import { forgetInterfaceFonts, interfaceFont } from "./render.ts";
import type { AttachmentResolution } from "./service.ts";

import {
  annotation,
  annotationReads,
  attachmentReads,
  capabilityGestures,
  dispatchKey,
  markGestures,
  pageView,
  pdfReader,
  readerDocument,
  readerSettings,
} from "#__fixtures__/pdf-annotation-editor.ts";
import {
  attachSourceReader,
  keptInMemory,
  openPdfEditor,
} from "#__fixtures__/pdf-annotation-editor/editor.ts";

beforeEach(() => {
  setMockPlatform({ isMacOS: false });
});

afterEach(async () => {
  resetMockPlatform();
  await noteIndexes.disposeAsync();
  noteIndexes = new AsyncDisposableStack();
});

const RESOLVED = {
  kind: "resolved",
  serverID: null,
  attachmentKey: "ABCD2345",
  itemKey: "WXYZ6789g4711",
  openable: true,
} as const satisfies AttachmentResolution;

const HIGHLIGHT = annotation("PUPR5FG5", "highlight", {
  pageIndex: 0,
  rects: [[265.833, 611.202, 374.503, 620.019]],
});
const UNDERLINE = annotation("K3JRFLFQ", "underline", {
  pageIndex: 0,
  rects: [[67.011, 612.638, 211.485, 620.77]],
});

function pdfView(path: string | null, reader: FakeReader = pdfReader()) {
  return {
    file: path === null ? null : { path },
    fake: reader,
    containerEl: document.createElement("div"),
    scope: new Scope(),
  };
}

type ReaderView = ReturnType<typeof pdfView>;

function inWindowWithoutIdleCallbacks(view: ReaderView): ReaderView {
  const missing = new Set<PropertyKey>([
    "requestIdleCallback",
    "cancelIdleCallback",
  ]);
  const win = new Proxy(view.containerEl.win, {
    has: (target, key) => !missing.has(key) && key in target,
    get: (target, key) => {
      if (missing.has(key)) return undefined;
      const value: unknown = Reflect.get(target, key);
      return typeof value === "function"
        ? (value as () => unknown).bind(target)
        : value;
    },
  });
  Object.defineProperty(view.containerEl, "win", { value: win });
  return view;
}

function asView(view: ReaderView): View {
  const members: Partial<View> = view;
  return members as View;
}

const openViews = new WeakMap<App, ReaderView[]>();

function PdfAnnotationEditor(
  options: Omit<Parameters<typeof openPdfEditor>[0], "open">,
) {
  return openPdfEditor({ ...options, open: openViews.get(options.app) ?? [] });
}

function workspace(views: { view: ReaderView }[]) {
  const offref = vi.fn<(ref: EventRef) => void>();
  const registered: EventRef[] = [];
  const handlers = new Map<string, ((leaf?: { view: unknown }) => void)[]>();
  const app = stubService<App>("App", {
    workspace: stubService<Workspace>("Workspace", {
      getLeavesOfType: () =>
        views.map(({ view }) =>
          stubService<WorkspaceLeaf>("WorkspaceLeaf", {
            view: asView(view),
          }),
        ),
      offref,
      onLayoutReady: (callback: () => void) => callback(),
      on: ((
        name: string,
        callback: (leaf?: { view: unknown }) => void,
      ): EventRef => {
        const eventHandlers = handlers.get(name) ?? [];
        eventHandlers.push(callback);
        handlers.set(name, eventHandlers);
        const ref = stubService<EventRef>("EventRef", {
          e: stubService<App["workspace"]>("WorkspaceEvents", { offref }),
        });
        registered.push(ref);
        return ref;
      }) as Workspace["on"],
    }),
  });

  openViews.set(
    app,
    views.map(({ view }) => view),
  );
  return {
    app,
    offref,
    registered,
    activate: (view: unknown) => {
      for (const handler of handlers.get("active-leaf-change") ?? []) {
        handler({ view });
      }
    },
    changeTheme: () => {
      for (const handler of handlers.get("css-change") ?? []) handler();
    },
  };
}

function affordanceIn(slot: HTMLElement): HTMLElement | null {
  return slot.querySelector<HTMLElement>(`.${themeHook.pdfCapability}`);
}

let noteIndexes = new AsyncDisposableStack();

async function emptyNoteIndex() {
  return (await openNoteVault({}, noteIndexes)).noteIndex.runtime.runSync(
    NoteIndex,
  );
}

async function standingDeps() {
  return {
    markGestures: markGestures(),
    settings: readerSettings(),
    noteIndex: await emptyNoteIndex(),
  };
}

const NOW = DateTime.makeUnsafe("2026-09-17T10:00:00Z");

function selectedKeys(page: { div: HTMLElement }): (string | undefined)[] {
  return [
    ...page.div.querySelectorAll<SVGElement>(
      "[data-zotero-annotation-key].is-selected",
    ),
  ].map((mark) => mark.dataset.zoteroAnnotationKey);
}

function markedKeys(page: { div: HTMLElement }): (string | undefined)[] {
  return [
    ...page.div.querySelectorAll<SVGElement>("[data-zotero-annotation-key]"),
  ].map((mark) => mark.dataset.zoteroAnnotationKey);
}

beforeEach(() => {
  setMockPlatform({ isMacOS: false });
});

afterEach(async () => {
  resetMockPlatform();
  await noteIndexes.disposeAsync();
  noteIndexes = new AsyncDisposableStack();
});

it("binds an open PDF view, resolves its vault path, and unbinds on unload", async () => {
  const reader = pdfReader();
  const view = pdfView("attachments/rougier-2014.pdf", reader);
  const attachments = attachmentReads(RESOLVED);
  const annotations = annotationReads();
  const { app, offref, registered } = workspace([{ view }]);
  const service = await PdfAnnotationEditor({
    app,
    attachments,
    annotations,
    capabilityGestures: capabilityGestures(),
    ...(await standingDeps()),
  });

  {
    await using _service = service;

    expect(attachments.resolveFile).toHaveBeenCalledExactlyOnceWith(view.file, {
      attachmentKey: null,
    });
    const binding = service.bindings[0]!;
    expect(binding.absolutePath).toBe("/vault/attachments/rougier-2014.pdf");
    expect(binding.attachment).toEqual(RESOLVED);
    expect(annotations.read).toHaveBeenCalledExactlyOnceWith("ABCD2345");

    reader.renderFirstPage();
    expect(affordanceIn(reader.toolbarEl)).toBeNull();
    expect(reader.toolbarEl.childElementCount).toBe(1);
    expect(reader.page.div.childElementCount).toBe(0);
    expect(registered.length).toBeGreaterThan(0);
    expect(offref).not.toHaveBeenCalled();
  }

  expect(reader.toolbarEl.childElementCount).toBe(0);
  expect(reader.listening).toBe(0);
  const released = offref.mock.calls.map(([ref]) => ref);
  expect(released).toHaveLength(registered.length);
  for (const ref of registered)
    expect(released.filter((releasedRef) => releasedRef === ref)).toHaveLength(
      1,
    );
});

it("refreshes the repository when an open PDF leaf becomes active", async () => {
  const view = pdfView("attachments/rougier-2014.pdf");
  const annotations = annotationReads();
  const harness = workspace([{ view }]);
  await using _service = await PdfAnnotationEditor({
    app: harness.app,
    attachments: attachmentReads(RESOLVED),
    annotations,
    capabilityGestures: capabilityGestures(),
    ...(await standingDeps()),
  });

  harness.activate(view);

  expect(annotations.refresh).toHaveBeenCalledExactlyOnceWith("ABCD2345");
});

it("reads the interface font again after a theme change", async () => {
  const view = pdfView("attachments/rougier-2014.pdf");
  const harness = workspace([{ view }]);
  await using _service = await PdfAnnotationEditor({
    app: harness.app,
    attachments: attachmentReads(RESOLVED),
    annotations: annotationReads(),
    capabilityGestures: capabilityGestures(),
    ...(await standingDeps()),
  });
  interfaceFont(window);

  document.body.style.fontFamily = "Lora";
  harness.changeTheme();

  expect(interfaceFont(window).family).toBe("Lora");
  document.body.style.fontFamily = "";
  forgetInterfaceFonts();
});

it("rebuilds the marks from data after PDF.js recycles the page", async () => {
  const reader = pdfReader();
  const view = pdfView("attachments/rougier-2014.pdf", reader);
  const annotations = annotationReads([HIGHLIGHT]);
  const { app } = workspace([{ view }]);

  await using service = await PdfAnnotationEditor({
    app,
    attachments: attachmentReads(RESOLVED),
    annotations,
    capabilityGestures: capabilityGestures(),
    ...(await standingDeps()),
  });
  await service.bindings[0]!.refreshed;

  reader.page.div.replaceChildren();
  reader.renderFirstPage();

  expect(markedKeys(reader.page)).toEqual(["PUPR5FG5"]);
  expect(annotations.read).toHaveBeenCalledOnce();
});

function paintedPage(textSelection?: ReaderTextSelection) {
  const page = pageView();
  const box = {
    left: 0,
    top: 0,
    right: 918,
    bottom: 1188,
    width: 918,
    height: 1188,
  };
  page.div.getBoundingClientRect = () => box as never;
  const textLayer = page.div.createDiv({ cls: "textLayer", text: "E" });
  const reader = pdfReader(page, textSelection);
  reader.paintBeforeReady();
  const view = pdfView("attachments/rougier-2014.pdf", reader);
  view.containerEl.getBoundingClientRect = () => box as never;
  reader.container.getBoundingClientRect = () => box as never;
  view.containerEl.append(reader.container);
  reader.container.append(page.div);
  document.body.append(view.containerEl);
  return {
    page,
    reader,
    view,
    dragAcrossGlyph: async () => {
      const range = document.createRange();
      range.selectNodeContents(textLayer);
      vi.spyOn(Range.prototype, "getClientRects").mockReturnValue([
        { left: 87, top: 81, right: 96, bottom: 98 },
      ] as never);
      vi.spyOn(window, "getSelection").mockReturnValue(
        stubService<Selection>("Selection", {
          rangeCount: 1,
          isCollapsed: false,
          anchorNode: textLayer,
          anchorOffset: 0,
          focusNode: textLayer,
          focusOffset: 1,
          getRangeAt: () => range,
          removeAllRanges: () => undefined,
          toString: () => "E",
        }),
      );
      page.div.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          clientX: 100,
          clientY: 260,
        }),
      );
      document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
      await vi.waitFor(() => expect(createPopup()).not.toBeNull());
      vi.restoreAllMocks();
    },
    cleanup: () => {
      view.containerEl.remove();
      document.body.querySelector(".zt-pdf-mark-popup")?.remove();
    },
  };
}

function createPopup(): Element | null {
  return document.querySelector(".zt-pdf-mark-popup [data-zt-verb]");
}

type PaintedPage = ReturnType<typeof paintedPage>;

const STOPPED = {
  kind: "read-only",
  reason: "zotero-unavailable",
} as const satisfies EditingCapability;

const textArea = () =>
  document.querySelector<HTMLTextAreaElement>(`.${themeHook.pdfTextDraft}`);

const commentView = () => {
  const editor = document.querySelector<HTMLElement>(".cm-editor");
  return editor && EditorView.findFromDOM(editor);
};

const TYPING = {
  comment: {
    type: async ({ dragAcrossGlyph }: PaintedPage) => {
      await dragAcrossGlyph();
      document.querySelector<HTMLElement>("[data-zt-verb='comment']")!.click();
      commentView()!.dispatch({ changes: { from: 0, insert: "Typed words" } });
    },
    shown: () => commentView()?.state.doc.toString() ?? null,
  },
  "text annotation": {
    type: async ({ reader, page }: PaintedPage) => {
      reader.toolbarEl
        .querySelector<HTMLElement>("[data-zt-tool='text']")!
        .click();
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
        stubService<CanvasRenderingContext2D>("CanvasRenderingContext2D", {
          font: "",
          measureText: (text) =>
            stubService<TextMetrics>("TextMetrics", { width: text.length * 7 }),
        }),
      );
      for (const type of ["pointerdown", "pointerup"])
        page.div.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            cancelable: true,
            clientX: 300,
            clientY: 300,
          }),
        );
      textArea()!.value = "Typed words";
      textArea()!.dispatchEvent(new Event("input"));
      await new Promise((resolve) => setImmediate(resolve));
    },
    shown: () => textArea()?.value ?? null,
  },
};

async function openPainted(annotations: ReturnType<typeof annotationReads>) {
  const { app } = workspace([]);
  const obsidian = new MemoryWorkspace();
  const gestures = capabilityGestures();
  const service = await PdfAnnotationEditor({
    app,
    workspace: obsidian,
    attachments: attachmentReads(RESOLVED),
    annotations,
    capabilityGestures: gestures,
    ...(await standingDeps()),
  });
  return {
    gestures,
    async open(textSelection?: ReaderTextSelection) {
      const painted = paintedPage(textSelection);
      onTestFinished(painted.cleanup);
      service.attach(Object.assign(painted.view, { app: editorApp() }));
      await service.bindingFor(painted.view)!.refreshed;
      return {
        ...painted,
        close() {
          service.detach(painted.view);
          painted.cleanup();
        },
      };
    },
    quit() {
      let ended = false;
      const waits = askToQuit((tasks) => obsidian.trigger("quit", tasks));
      return {
        end: Promise.all(waits).then(() => {
          ended = true;
        }),
        get ended() {
          return ended;
        },
      };
    },
    [Symbol.asyncDispose]: () => service[Symbol.asyncDispose](),
  };
}

function refusesLate(annotations: ReturnType<typeof annotationReads>) {
  const answer = Promise.withResolvers<CreateOutcome>();
  annotations.createAnnotation.mockReturnValueOnce(
    Effect.promise(() => answer.promise),
  );
  return () =>
    answer.resolve({ kind: "failed", failure: { kind: "not-stored" } });
}

it.each(["comment", "text annotation"] as const)(
  "shows the %s that was in typing when the PDF closed with Zotero stopped, once the PDF opens again, and does not save it by itself",
  async (kind) => {
    const { type, shown } = TYPING[kind];
    const annotations = annotationReads();
    await using editor = await openPainted(annotations);
    const first = await editor.open();
    await type(first);
    annotations.setCapability(STOPPED);
    first.close();
    expect(shown()).toBeNull();

    annotations.setCapability({ kind: "writable" });
    await editor.open();

    expect(shown()).toBe("Typed words");
    expect(annotations.createAnnotation).not.toHaveBeenCalled();
  },
);

it("keeps the words of a closed PDF for the database they were typed for, when another one holds the same attachment key", async () => {
  const { type, shown } = TYPING["text annotation"];
  const annotations = annotationReads();
  annotations.readFrom("XmplSrv00Id1");
  await using editor = await openPainted(annotations);
  const first = await editor.open();
  await type(first);
  annotations.setCapability(STOPPED);
  first.close();

  annotations.readFrom("Zzzz11119999");
  const other = await editor.open();
  expect(shown()).toBeNull();
  other.close();

  annotations.readFrom("XmplSrv00Id1");
  await editor.open();
  expect(shown()).toBe("Typed words");
});

it("shows the words of a closed PDF again when Zotero gave its database an ID after they were typed", async () => {
  const { type, shown } = TYPING["text annotation"];
  const annotations = annotationReads();
  annotations.readFrom(null);
  await using editor = await openPainted(annotations);
  const first = await editor.open();
  await type(first);
  annotations.setCapability(STOPPED);
  first.close();

  annotations.readFrom("XmplSrv00Id1");
  await editor.open();
  expect(shown()).toBe("Typed words");
});

it("shows a text annotation that was refused before the PDF closed, once the PDF opens again", async () => {
  const { type, shown } = TYPING["text annotation"];
  const annotations = annotationReads();
  await using editor = await openPainted(annotations);
  const first = await editor.open();
  await type(first);
  annotations.setCapability(STOPPED);
  textArea()!.blur();
  await Promise.resolve();
  first.close();

  await editor.open();

  expect(shown()).toBe("Typed words");
});

it.each(["comment", "text annotation"] as const)(
  "shows the %s that Zotero refused after the PDF closed, once the PDF opens again",
  async (kind) => {
    const { type, shown } = TYPING[kind];
    const annotations = annotationReads();
    const refuse = refusesLate(annotations);
    await using editor = await openPainted(annotations);
    const first = await editor.open();
    await type(first);
    first.close();
    await vi.waitFor(() =>
      expect(annotations.createAnnotation).toHaveBeenCalledOnce(),
    );
    refuse();
    await new Promise((resolve) => setImmediate(resolve));

    await editor.open();

    expect(shown()).toBe("Typed words");
    expect(annotations.createAnnotation).toHaveBeenCalledOnce();
  },
);

it("tells what became of the first comment of a new highlight when its field closes", async () => {
  const annotations = annotationReads();
  await using editor = await openPainted(annotations);
  const first = await editor.open();
  await TYPING.comment.type(first);

  first.close();

  const { tellClosedEdit } = editor.gestures;
  await vi.waitFor(() => expect(tellClosedEdit).toHaveBeenCalled());
  expect(tellClosedEdit).toHaveBeenCalledExactlyOnceWith("MADE2345", {
    kind: "saved",
  });
});

it("shows words that Zotero refuses after their view closed in a view of the PDF that is open already", async () => {
  const { type, shown } = TYPING["text annotation"];
  const annotations = annotationReads();
  const refuse = refusesLate(annotations);
  await using editor = await openPainted(annotations);
  const first = await editor.open();
  await type(first);
  first.close();
  await editor.open();
  await vi.waitFor(() =>
    expect(annotations.createAnnotation).toHaveBeenCalledOnce(),
  );
  expect(shown()).toBeNull();

  refuse();

  await vi.waitFor(() => expect(shown()).toBe("Typed words"));
});

const createdComments = (annotations: ReturnType<typeof annotationReads>) =>
  annotations.createAnnotation.mock.calls.map(([, { comment }]) => comment);

it.each<
  [string, keyof typeof TYPING, (painted: { close: () => void }) => void]
>([
  ["comment in typing", "comment", () => undefined],
  ["text annotation in typing", "text annotation", () => undefined],
  ["comment of a PDF that just closed", "comment", ({ close }) => close()],
])(
  "saves the %s when Obsidian quits, and holds the quit until Zotero answers",
  async (_, kind, beforeQuit) => {
    const annotations = annotationReads();
    const answer = Promise.withResolvers<CreateOutcome>();
    annotations.createAnnotation.mockReturnValueOnce(
      Effect.promise(() => answer.promise),
    );
    await using editor = await openPainted(annotations);
    const painted = await editor.open();
    await TYPING[kind].type(painted);
    beforeQuit(painted);

    const quit = editor.quit();
    await new Promise((resolve) => setImmediate(resolve));
    const endedBeforeAnswer = quit.ended;
    answer.resolve({ kind: "created", annotationKey: "MADE2345" });
    await quit.end;

    expect(createdComments(annotations)).toEqual(["Typed words"]);
    expect(endedBeforeAnswer).toBe(false);
  },
);

it("tries a text annotation that Zotero refused one more time when Obsidian quits", async () => {
  const annotations = annotationReads();
  await using editor = await openPainted(annotations);
  await TYPING["text annotation"].type(await editor.open());
  annotations.setCapability(STOPPED);
  textArea()!.blur();
  await Promise.resolve();
  annotations.setCapability({ kind: "writable" });

  await editor.quit().end;

  expect(createdComments(annotations)).toEqual(["Typed words"]);
});

it("reads the text structure of a document the reader opened after the binding attached", async () => {
  const painted = paintedPage();
  const { app } = workspace([]);
  await using service = await PdfAnnotationEditor({
    app,
    attachments: attachmentReads(RESOLVED),
    annotations: annotationReads(),
    capabilityGestures: capabilityGestures(),
    ...(await standingDeps()),
  });
  service.attach(painted.view, { opened: false });
  await service.bindings[0]!.refreshed;

  painted.reader.openDocument();
  painted.reader.renderFirstPage();
  await painted.dragAcrossGlyph();

  expect(createPopup()).not.toBeNull();
  painted.cleanup();
});

it("reads the page labels of a view in a window without idle callbacks", async () => {
  const reader = pdfReader();
  const view = inWindowWithoutIdleCallbacks(
    pdfView("attachments/rougier-2014.pdf", reader),
  );
  const { app } = workspace([]);
  await using service = await PdfAnnotationEditor({
    app,
    attachments: attachmentReads(RESOLVED),
    annotations: annotationReads(),
    capabilityGestures: capabilityGestures(),
    ...(await standingDeps()),
  });

  service.attach(view);
  const labels = vi.spyOn(reader.document!.proxy, "getPageLabels");

  await vi.waitFor(() => {
    expect(labels).toHaveBeenCalledOnce();
  });
});

it("reads the text structure again once the view reopened its document", async () => {
  const painted = paintedPage();
  const { app } = workspace([{ view: painted.view }]);
  await using service = await PdfAnnotationEditor({
    app,
    attachments: attachmentReads(RESOLVED),
    annotations: annotationReads(),
    capabilityGestures: capabilityGestures(),
    ...(await standingDeps()),
  });
  await service.bindings[0]!.refreshed;
  await painted.dragAcrossGlyph();
  const readsOfOld = painted.page.pdfPage.getTextContent.mock.calls.length;

  const reopened = pageView();
  painted.reader.reloadDocument(readerDocument(reopened));
  painted.reader.renderFirstPage();
  await painted.dragAcrossGlyph();

  expect(reopened.pdfPage.getTextContent).toHaveBeenCalledOnce();
  expect(painted.page.pdfPage.getTextContent).toHaveBeenCalledTimes(readsOfOld);
  painted.cleanup();
});

it("binds a vault PDF without a path on disk where the vault has no folder on disk", async () => {
  const view = pdfView("attachments/rougier-2014.pdf", pdfReader());
  const attachments = attachmentReads(RESOLVED);
  const { app } = workspace([{ view }]);

  await using service = await PdfAnnotationEditor({
    app,
    attachments,
    annotations: annotationReads(),
    capabilityGestures: capabilityGestures(),
    withoutVaultDisk: true,
    ...(await standingDeps()),
  });

  expect(service.bindings[0]!.absolutePath).toBeNull();
});

it("reads an external file's absolute path from the file itself", async () => {
  const attachments = attachmentReads(RESOLVED);
  const file = new TExternalFile();
  file.path = "file:/Users/reader/Zotero/storage/ABCD2345/paper.pdf";
  const view = { ...pdfView(null), file };
  const { app } = workspace([{ view }]);

  await using service = await PdfAnnotationEditor({
    app,
    attachments,
    annotations: annotationReads(),
    capabilityGestures: capabilityGestures(),
    ...(await standingDeps()),
  });

  expect(attachments.resolveFile).toHaveBeenCalledExactlyOnceWith(file, {
    attachmentKey: null,
  });
  expect(service.bindings[0]!.absolutePath).toBe(
    "/Users/reader/Zotero/storage/ABCD2345/paper.pdf",
  );
});

it("leaves a PDF Zotero does not know exactly as Obsidian opened it", async () => {
  const reader = pdfReader();
  const view = pdfView("attachments/holiday-snaps.pdf", reader);
  const attachments = attachmentReads({ kind: "unresolved" });
  const annotations = annotationReads([HIGHLIGHT]);
  const { app } = workspace([{ view }]);

  await using service = await PdfAnnotationEditor({
    app,
    attachments,
    annotations,
    capabilityGestures: capabilityGestures(),
    ...(await standingDeps()),
  });
  const binding = service.bindings[0]!;
  reader.renderFirstPage();
  await binding.refreshed;

  attachments.answer(RESOLVED);
  attachments.answer(RESOLVED);
  await binding.refreshed;

  expect(attachments.resolveFile).toHaveBeenCalledOnce();
  expect(binding.attachment).toEqual({ kind: "unresolved" });
  expect(annotations.read).not.toHaveBeenCalled();
  expect(reader.toolbarEl.childElementCount).toBe(0);
  expect(reader.page.div.childElementCount).toBe(0);
});

it("paints a view bound while the resolver could not answer yet", async () => {
  const reader = pdfReader();
  const view = pdfView("attachments/rougier-2014.pdf", reader);
  const attachments = attachmentReads();
  const annotations = annotationReads([HIGHLIGHT]);
  const { app } = workspace([{ view }]);

  await using service = await PdfAnnotationEditor({
    app,
    attachments,
    annotations,
    capabilityGestures: capabilityGestures(),
    ...(await standingDeps()),
  });
  const binding = service.bindings[0]!;
  reader.renderFirstPage();
  await binding.refreshed;

  expect(binding.attachment).toEqual({ kind: "pending" });
  expect(annotations.read).not.toHaveBeenCalled();
  expect(reader.page.div.childElementCount).toBe(0);

  attachments.answer(RESOLVED);
  await binding.refreshed;

  expect(binding.attachment).toEqual(RESOLVED);
  expect(markedKeys(reader.page)).toEqual(["PUPR5FG5"]);
});

it("unbinds a view whose reader closed its document first", async () => {
  const reader = pdfReader();
  const view = pdfView("attachments/rougier-2014.pdf", reader);
  const { app } = workspace([{ view }]);

  await using service = await PdfAnnotationEditor({
    app,
    attachments: attachmentReads(RESOLVED),
    annotations: annotationReads([HIGHLIGHT]),
    capabilityGestures: capabilityGestures(),
    ...(await standingDeps()),
  });
  await service.bindings[0]!.refreshed;

  expect(markedKeys(reader.page)).toEqual(["PUPR5FG5"]);

  reader.closeDocument();

  expect(() => service.detach(view)).not.toThrow();
  expect(service.bindings).toEqual([]);
  expect(reader.listening).toBe(0);
});

it("rebinds a leaf that opened another PDF and unbinds a closed leaf", async () => {
  const first = pdfReader();
  const second = pdfReader();
  const view = pdfView("attachments/first.pdf", first);
  const attachments = attachmentReads(RESOLVED);
  const { app } = workspace([{ view }]);

  await using service = await PdfAnnotationEditor({
    app,
    attachments,
    annotations: annotationReads(),
    capabilityGestures: capabilityGestures(),
    ...(await standingDeps()),
  });

  service.detach(view);
  const switched = Object.assign(view, {
    file: { path: "attachments/second.pdf" },
    fake: second,
  });
  service.attach(switched);

  expect(first.listening).toBe(0);
  expect(attachments.resolveFile).toHaveBeenLastCalledWith(
    expect.objectContaining({ path: "attachments/second.pdf" }),
    { attachmentKey: null },
  );
  expect(second.listening).toBeGreaterThan(0);

  service.detach(switched);

  expect(service.bindings).toEqual([]);
  expect(second.listening).toBe(0);
});

it("exposes each open PDF view as a Reader Session of its own", async () => {
  const reader = pdfReader();
  const view = pdfView("attachments/rougier-2014.pdf", reader);
  const other = pdfView("attachments/other.pdf");
  const { app } = workspace([{ view }]);

  await using service = await PdfAnnotationEditor({
    app,
    attachments: attachmentReads(RESOLVED),
    annotations: annotationReads([HIGHLIGHT]),
    capabilityGestures: capabilityGestures(),
    ...(await standingDeps()),
  });

  const session = service.sessionFor(view);
  expect(session).toBe(service.bindings[0]!.session);
  expect(session!.source).toBe("obsidian-pdf");
  expect(session!.target).toEqual({
    attachmentKey: "ABCD2345",
    itemKey: "WXYZ6789g4711",
  });
  expect(service.sessionFor(other)).toBeNull();
});

it("announces a late PDF session after its resolved target is available", async () => {
  const view = pdfView("attachments/rougier-2014.pdf");
  const { app } = workspace([]);

  await using service = await PdfAnnotationEditor({
    app,
    attachments: attachmentReads(RESOLVED),
    annotations: annotationReads([HIGHLIGHT]),
    capabilityGestures: capabilityGestures(),
    ...(await standingDeps()),
  });
  const announced: unknown[] = [];
  service.subscribe((filePath) => {
    announced.push({
      filePath,
      target: service.sessionFor(view)?.target,
    });
  });

  service.attach(view);

  expect(announced).toEqual([
    {
      filePath: "attachments/rougier-2014.pdf",
      target: { attachmentKey: "ABCD2345", itemKey: "WXYZ6789g4711" },
    },
  ]);
});

it("names a standalone attachment in its session, with no parent Item", async () => {
  const view = pdfView("attachments/loose.pdf");
  const { app } = workspace([{ view }]);

  await using service = await PdfAnnotationEditor({
    app,
    attachments: attachmentReads({
      kind: "resolved",
      serverID: null,
      attachmentKey: "LSTAND23",
      itemKey: null,
      openable: true,
    }),
    annotations: annotationReads(),
    capabilityGestures: capabilityGestures(),
    ...(await standingDeps()),
  });

  expect(service.sessionFor(view)!.target).toEqual({
    attachmentKey: "LSTAND23",
    itemKey: null,
  });
});

it("paints the mark a consumer selected, and drops one the read retired", async () => {
  const reader = pdfReader();
  const view = pdfView("attachments/rougier-2014.pdf", reader);
  const annotations = annotationReads([HIGHLIGHT, UNDERLINE]);
  const { app } = workspace([{ view }]);

  await using service = await PdfAnnotationEditor({
    app,
    attachments: attachmentReads(RESOLVED),
    annotations,
    capabilityGestures: capabilityGestures(),
    ...(await standingDeps()),
  });
  const binding = service.bindings[0]!;
  await binding.refreshed;
  reader.renderFirstPage();

  binding.session.setSelectedAnnotations(["PUPR5FG5"]);
  expect(selectedKeys(reader.page)).toEqual(["PUPR5FG5"]);

  annotations.replace("ABCD2345", [UNDERLINE]);
  await binding.refreshed;

  expect(selectedKeys(reader.page)).toEqual([]);
  expect(binding.session.selected).toEqual([]);
});

it("lands on the mark a card click names, on a page the reader moves to first", async () => {
  const reader = pdfReader();
  const view = pdfView("attachments/rougier-2014.pdf", reader);
  const { app } = workspace([{ view }]);

  await using service = await PdfAnnotationEditor({
    app,
    attachments: attachmentReads(RESOLVED),
    annotations: annotationReads([HIGHLIGHT]),
    capabilityGestures: capabilityGestures(),
    ...(await standingDeps()),
  });
  const binding = service.bindings[0]!;
  await binding.refreshed;

  binding.session.setSelectedAnnotations(["PUPR5FG5"]);
  binding.session.navigateToAnnotation("PUPR5FG5");
  await binding.refreshed;
  expect(reader.navigate).toHaveBeenCalledWith({ pageIndex: 0 });

  reader.renderFirstPage();
  expect(selectedKeys(reader.page)).toEqual(["PUPR5FG5"]);
  expect(binding.session.selected).toEqual(["PUPR5FG5"]);

  reader.navigate.mockClear();
  binding.session.navigateToAnnotation("K3JRFLFQ");
  await binding.refreshed;
  expect(reader.navigate).not.toHaveBeenCalled();
});

it("drops a Landing still waiting on its page when a consumer clears the selection", async () => {
  const reader = pdfReader();
  const view = pdfView("attachments/rougier-2014.pdf", reader);
  const { app } = workspace([{ view }]);

  await using service = await PdfAnnotationEditor({
    app,
    attachments: attachmentReads(RESOLVED),
    annotations: annotationReads([HIGHLIGHT]),
    capabilityGestures: capabilityGestures(),
    ...(await standingDeps()),
  });
  const binding = service.bindings[0]!;
  await binding.refreshed;

  binding.session.setSelectedAnnotations(["PUPR5FG5"]);
  binding.session.navigateToAnnotation("PUPR5FG5");
  await binding.refreshed;
  binding.session.setSelectedAnnotations([]);

  reader.renderFirstPage();
  expect(selectedKeys(reader.page)).toEqual([]);
  expect(binding.session.selected).toEqual([]);
});

it("drops the scroll to a landed mark when a plain page link opens before the next frame", async () => {
  const reader = pdfReader();
  const view = pdfView("attachments/rougier-2014.pdf", reader);
  const { app } = workspace([{ view }]);
  vi.useFakeTimers({
    toFake: ["requestAnimationFrame", "cancelAnimationFrame"],
  });
  const scrolled = vi.spyOn(Element.prototype, "scrollIntoView");
  onTestFinished(() => {
    vi.useRealTimers();
    scrolled.mockRestore();
  });

  await using service = await PdfAnnotationEditor({
    app,
    attachments: attachmentReads(RESOLVED),
    annotations: annotationReads([HIGHLIGHT]),
    capabilityGestures: capabilityGestures(),
    ...(await standingDeps()),
  });
  const binding = service.bindings[0]!;
  await binding.refreshed;
  reader.renderFirstPage();

  reader.navigateTo("#page=1&zt-annotation=PUPR5FG5");
  await binding.refreshed;
  expect(selectedKeys(reader.page)).toEqual(["PUPR5FG5"]);
  expect(vi.getTimerCount()).toBe(1);

  reader.navigateTo("#page=1");
  vi.advanceTimersToNextFrame();
  expect(scrolled).not.toHaveBeenCalled();
});

it("drops a Landing still waiting on its page when a plain page link opens", async () => {
  const reader = pdfReader();
  const view = pdfView("attachments/rougier-2014.pdf", reader);
  const { app } = workspace([{ view }]);

  await using service = await PdfAnnotationEditor({
    app,
    attachments: attachmentReads(RESOLVED),
    annotations: annotationReads([HIGHLIGHT]),
    capabilityGestures: capabilityGestures(),
    ...(await standingDeps()),
  });
  const binding = service.bindings[0]!;
  await binding.refreshed;

  reader.navigateTo("#page=1&zt-annotation=PUPR5FG5");
  await binding.refreshed;
  expect(reader.navigate).toHaveBeenCalledWith({ pageIndex: 0 });

  reader.navigateTo("#page=2");
  reader.renderFirstPage();
  expect(selectedKeys(reader.page)).toEqual([]);
});

it("probes before a blocked keystroke is answered, and stays out of the way otherwise", async () => {
  const reader = pdfReader();
  const view = pdfView("attachments/rougier-2014.pdf", reader);
  const annotations = annotationReads([], {
    kind: "read-only",
    reason: "zotero-unavailable",
  });
  const gestures = capabilityGestures();
  const { app } = workspace([{ view }]);

  await using service = await PdfAnnotationEditor({
    app,
    attachments: attachmentReads(RESOLVED),
    annotations,
    capabilityGestures: gestures,
    ...(await standingDeps()),
  });

  const press = async (key: string): Promise<void> => {
    view.containerEl.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true }),
    );
    await service.bindings[0]!.gestured;
  };

  await press("h");
  expect(annotations.probeRuns).toHaveBeenCalledOnce();
  expect(gestures.reportBlockedGesture).toHaveBeenCalledExactlyOnceWith(
    "ABCD2345",
  );

  await press("Escape");
  expect(annotations.probeRuns).toHaveBeenCalledOnce();

  annotations.setCapability({ kind: "writable" });
  await press("u");
  expect(annotations.probeRuns).toHaveBeenCalledOnce();
  expect(gestures.reportBlockedGesture).toHaveBeenCalledOnce();

  annotations.setCapability({ kind: "authorization-required" });
  await press("h");
  expect(annotations.probeRuns).toHaveBeenCalledTimes(2);
  expect(gestures.reportBlockedGesture).toHaveBeenCalledTimes(2);
});

it("interrupts a blocked keystroke's probe when its PDF view closes, and says nothing", async () => {
  const view = pdfView("attachments/rougier-2014.pdf", pdfReader());
  const annotations = annotationReads([], {
    kind: "read-only",
    reason: "zotero-unavailable",
  });
  const interrupted = vi.fn<() => void>();
  annotations.probeRuns.mockReturnValueOnce(
    Effect.never.pipe(Effect.onInterrupt(() => Effect.sync(interrupted))),
  );
  const gestures = capabilityGestures();
  const { app } = workspace([{ view }]);

  await using service = await PdfAnnotationEditor({
    app,
    attachments: attachmentReads(RESOLVED),
    annotations,
    capabilityGestures: gestures,
    ...(await standingDeps()),
  });
  const binding = service.bindings[0]!;
  view.containerEl.dispatchEvent(
    new KeyboardEvent("keydown", { key: "h", bubbles: true }),
  );
  expect(annotations.probeRuns).toHaveBeenCalledOnce();

  service.detach(view);
  await binding.gestured;

  expect(interrupted).toHaveBeenCalledOnce();
  expect(gestures.reportBlockedGesture).not.toHaveBeenCalled();
});

it("opens one Annotation History per Attachment and ends it with the last view", async () => {
  const first = pdfView("attachments/rougier-2014.pdf");
  const second = pdfView("attachments/rougier-2014.pdf");
  const annotations = annotationReads();
  const { app } = workspace([{ view: first }, { view: second }]);
  const service = await PdfAnnotationEditor({
    app,
    attachments: attachmentReads(RESOLVED),
    annotations,
    capabilityGestures: capabilityGestures(),
    ...(await standingDeps()),
  });

  {
    await using _service = service;

    expect(annotations.histories).toEqual(new Map([["ABCD2345", 2]]));

    service.detach(second);
    expect(annotations.histories).toEqual(new Map([["ABCD2345", 1]]));
  }

  expect(annotations.histories).toEqual(new Map());
});

it("lands on the Annotation an undo changed, and reports one Zotero moved", async () => {
  const reader = pdfReader();
  const view = pdfView("attachments/rougier-2014.pdf", reader);
  const annotations = annotationReads([HIGHLIGHT]);
  const gestures = capabilityGestures();
  const { app } = workspace([{ view }]);

  await using service = await PdfAnnotationEditor({
    app,
    attachments: attachmentReads(RESOLVED),
    annotations,
    capabilityGestures: gestures,
    ...(await standingDeps()),
  });
  const binding = service.bindings[0]!;
  await binding.refreshed;
  reader.renderFirstPage();

  annotations.undo.mockReturnValueOnce(
    Effect.succeed({
      kind: "stepped",
      annotationKey: "PUPR5FG5",
    }),
  );
  dispatchKey(view.scope, { key: "z", ctrlKey: true }, view.containerEl);
  await binding.stepped;

  expect(annotations.undo).toHaveBeenCalledExactlyOnceWith("ABCD2345");
  expect(selectedKeys(reader.page)).toEqual(["PUPR5FG5"]);

  annotations.redo.mockReturnValueOnce(Effect.succeed({ kind: "blocked" }));
  annotations.setCapability({
    kind: "read-only",
    reason: "local-api-disabled",
  });
  dispatchKey(view.scope, { key: "y", ctrlKey: true }, view.containerEl);
  await binding.stepped;
  await binding.gestured;

  expect(annotations.redo).toHaveBeenCalledExactlyOnceWith("ABCD2345");
  expect(gestures.reportBlockedGesture).toHaveBeenCalledExactlyOnceWith(
    "ABCD2345",
  );
});

function heldStep() {
  const { promise, resolve } = Promise.withResolvers<HistoryOutcome>();
  const interrupted = vi.fn<() => void>();
  return {
    step: Effect.promise(() => promise).pipe(
      Effect.onInterrupt(() => Effect.sync(interrupted)),
    ),
    answer: resolve,
    interrupted,
  };
}

const LOST: HistoryOutcome = {
  kind: "failed",
  failure: { kind: "unknown-outcome" },
};

it("lets an undo finish when its PDF view closes, and says nothing of it", async () => {
  const view = pdfView("attachments/rougier-2014.pdf", pdfReader());
  const annotations = annotationReads([HIGHLIGHT]);
  const notifier = testNotifier();
  const { app } = workspace([{ view }]);
  const held = heldStep();
  annotations.undo.mockReturnValueOnce(held.step);

  const service = await PdfAnnotationEditor({
    app,
    attachments: attachmentReads(RESOLVED),
    annotations,
    capabilityGestures: capabilityGestures(),
    notifier,
    ...(await standingDeps()),
  });
  const binding = service.bindings[0]!;
  binding.stepHistory("undo");

  service.detach(view);
  const unloaded = service[Symbol.asyncDispose]();
  held.answer(LOST);
  await unloaded;
  await binding.stepped;

  expect(held.interrupted).not.toHaveBeenCalled();
  expect(notifier.notices).toEqual([]);
});

it("answers two fast Annotation History presses one after the other, in order", async () => {
  const view = pdfView("attachments/rougier-2014.pdf", pdfReader());
  const annotations = annotationReads([HIGHLIGHT]);
  const { app } = workspace([{ view }]);
  const held = heldStep();
  annotations.undo.mockReturnValueOnce(held.step);

  await using service = await PdfAnnotationEditor({
    app,
    attachments: attachmentReads(RESOLVED),
    annotations,
    capabilityGestures: capabilityGestures(),
    ...(await standingDeps()),
  });
  const binding = service.bindings[0]!;
  binding.stepHistory("undo");
  binding.stepHistory("redo");

  expect(annotations.undo).toHaveBeenCalledOnce();
  expect(annotations.redo).not.toHaveBeenCalled();

  held.answer({ kind: "idle" });
  await binding.stepped;
  expect(annotations.redo).toHaveBeenCalledExactlyOnceWith("ABCD2345");
});

it("records a read of the other Attachment an open names in a restored tab", async () => {
  const SHARED = { ...RESOLVED, attachmentKey: "SHRDKEY2" } as const;
  const view = pdfView("attachments/rougier-2014.pdf");
  const { app } = workspace([{ view }]);
  let layoutReady = () => {};
  Object.assign((app as { workspace: object }).workspace, {
    onLayoutReady: (callback: () => void) => {
      layoutReady = callback;
    },
  });
  const attachments = attachmentReads(RESOLVED);
  attachments.resolveFile.mockImplementation((_file, named) =>
    Effect.succeed(
      named?.attachmentKey === SHARED.attachmentKey ? SHARED : RESOLVED,
    ),
  );
  const recordRead = vi.fn<(itemKey: string) => void>();

  await using service = await PdfAnnotationEditor({
    app,
    attachments,
    annotations: annotationReads(),
    capabilityGestures: capabilityGestures(),
    recordUse: recordRead,
    now: () => NOW,
    ...(await standingDeps()),
  });
  layoutReady();
  expect(recordRead).not.toHaveBeenCalled();

  const subpath = `#zt-attachment=${SHARED.attachmentKey}`;
  view.fake.navigateTo(subpath);

  expect(service.bindings[0]!.attachment).toMatchObject({
    attachmentKey: SHARED.attachmentKey,
  });
  expect(recordRead.mock.calls.map(([itemKey]) => itemKey)).toEqual([
    RESOLVED.itemKey,
    SHARED.itemKey,
  ]);
});

it("binds a restored tab to the Attachment it kept, and keeps the Attachment of a new tab", async () => {
  const SHARED = { ...RESOLVED, attachmentKey: "SHRDKEY2" } as const;
  const { app } = workspace([]);
  const attachments = attachmentReads(RESOLVED);
  attachments.resolveFile.mockImplementation((_file, named) =>
    Effect.succeed(
      named?.attachmentKey === SHARED.attachmentKey ? SHARED : RESOLVED,
    ),
  );
  await using editor = await openPdfEditor({
    app,
    attachments,
    annotations: annotationReads(),
    capabilityGestures: capabilityGestures(),
    ...(await standingDeps()),
  });

  const restored = pdfView("attachments/rougier-2014.pdf");
  const restoredKept = new Map([["zotlit-attachment", SHARED.attachmentKey]]);
  editor.attach(restored, {
    restored: true,
    kept: keptInMemory(restoredKept),
  });
  const opened = pdfView("attachments/rougier-2014.pdf");
  const openedKept = new Map<string, string>();
  editor.attach(opened, { kept: keptInMemory(openedKept) });

  expect(
    editor.bindings.map(({ attachment }) =>
      attachment.kind === "resolved" ? attachment.attachmentKey : null,
    ),
  ).toEqual([SHARED.attachmentKey, RESOLVED.attachmentKey]);
  expect(restoredKept.get("zotlit-attachment")).toBe(SHARED.attachmentKey);
  expect(openedKept.get("zotlit-attachment")).toBe(RESOLVED.attachmentKey);
});

async function restoredTab(reader: FakeReader) {
  const view = pdfView("attachments/rougier-2014.pdf", reader);
  const { app } = workspace([{ view }]);
  let layoutReady = () => {};
  Object.assign((app as { workspace: object }).workspace, {
    onLayoutReady: (callback: () => void) => {
      layoutReady = callback;
    },
  });
  const recordRead = vi.fn();
  const service = await PdfAnnotationEditor({
    app,
    attachments: attachmentReads(RESOLVED),
    annotations: annotationReads(),
    capabilityGestures: capabilityGestures(),
    recordUse: recordRead,
    now: () => NOW,
    ...(await standingDeps()),
  });
  layoutReady();
  return { service, recordRead };
}

it("records no read for the page a restored reader reopens at", async () => {
  const reader = pdfReader();
  const { service, recordRead } = await restoredTab(reader);
  await using _ = service;

  reader.turnPage("restore");

  expect(recordRead).not.toHaveBeenCalled();
});

it("records a read for a page turn after the restored reader's initial view", async () => {
  const reader = pdfReader();
  const { service, recordRead } = await restoredTab(reader);
  await using _ = service;
  reader.turnPage("restore");

  reader.turnPage("user");

  expect(recordRead).toHaveBeenCalledExactlyOnceWith(RESOLVED.itemKey);
});

it("records no read for the page a reader reopens at after its document reloads in place", async () => {
  const reader = pdfReader();
  const { service, recordRead } = await restoredTab(reader);
  await using _ = service;

  reader.reloadDocument();
  reader.turnPage("restore");

  expect(recordRead).not.toHaveBeenCalled();
});

it("records a read for a link turn away from a restored reader's reopen position", async () => {
  const reader = pdfReader();
  const { service, recordRead } = await restoredTab(reader);
  await using _ = service;
  reader.turnPage("restore");

  reader.turnPage("navigate");

  expect(recordRead).toHaveBeenCalledExactlyOnceWith(RESOLVED.itemKey);
});

const GROUP_READ_ONLY = {
  kind: "read-only",
  reason: "group-read-only",
} as const satisfies EditingCapability;

async function onlineReader(
  source: { key: string; owner: string | null },
  capability: EditingCapability = GROUP_READ_ONLY,
) {
  const reader = pdfReader();
  const view = pdfView(null, reader);
  const attachments = attachmentReads();
  const annotations = annotationReads([HIGHLIGHT], capability);
  const harness = workspace([]);
  const editor = await PdfAnnotationEditor({
    app: harness.app,
    attachments,
    annotations,
    capabilityGestures: capabilityGestures(),
    ...(await standingDeps()),
  });
  const attached = attachSourceReader(editor.service, view, source);
  reader.openDocument();
  reader.renderFirstPage();
  await editor.bindings[0]?.refreshed;
  return { annotations, attached, attachments, editor, harness, reader, view };
}

it("draws the marks of a PDF that ZotLit opened from the online library, and each later sync", async () => {
  const { annotations, attached, attachments, editor, reader } =
    await onlineReader({ key: "RGRPDF24", owner: "zotlit-attachment" });
  await using _editor = editor;

  expect(annotations.read).toHaveBeenCalledExactlyOnceWith("RGRPDF24");
  expect(attachments.resolveFile).not.toHaveBeenCalled();
  expect(markedKeys(reader.page)).toEqual(["PUPR5FG5"]);

  annotations.replace("RGRPDF24", [HIGHLIGHT, UNDERLINE]);
  await editor.bindings[0]!.refreshed;
  expect(markedKeys(reader.page)).toEqual(["PUPR5FG5", "K3JRFLFQ"]);

  attached?.[Symbol.dispose]();
  expect(editor.bindings).toEqual([]);
  expect(reader.listening).toBe(0);
});

it("offers no edit on a PDF of the online library, and starts no sync on focus", async () => {
  const { annotations, editor, harness, reader, view } = await onlineReader({
    key: "RGRPDF24",
    owner: "zotlit-attachment",
  });
  await using _editor = editor;

  harness.activate(view);
  view.containerEl.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  editor.bindings[0]!.session.setSelectedAnnotations(["PUPR5FG5"]);
  view.containerEl.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Delete", bubbles: true }),
  );
  await editor.bindings[0]!.gestured;

  expect(reader.toolbarEl.childElementCount).toBe(0);
  expect(annotations.histories).toEqual(new Map());
  expect(editor.bindings[0]!.historyAttachment).toBeNull();
  expect(annotations.refresh).not.toHaveBeenCalled();
  expect(annotations.probeRuns).not.toHaveBeenCalled();
  expect(annotations.deleteAnnotation).not.toHaveBeenCalled();
});

const highlightTool = (reader: FakeReader) =>
  reader.toolbarEl.querySelector<HTMLElement>("[data-zt-tool='highlight']");

it("gives the tools and the undo of an open PDF once its group can be edited", async () => {
  const { annotations, editor, reader, view } = await onlineReader({
    key: "RGRPDF24",
    owner: "zotlit-attachment",
  });
  await using _editor = editor;

  annotations.setCapability({ kind: "writable" });
  highlightTool(reader)?.click();

  expect(view.containerEl.dataset.ztArmed).toBe("highlight");
  expect(annotations.histories).toEqual(new Map([["RGRPDF24", 1]]));
});

it("offers a mark for the text that was selected when the group of its PDF can be edited", async () => {
  const annotations = annotationReads([], GROUP_READ_ONLY);
  await using editor = await openPainted(annotations);
  const text = "Scientific visualization";
  const rects = [[100, 600, 300, 620]] as const;
  await editor.open(
    stubService<ReaderTextSelection>("ReaderTextSelection", {
      get: () => ({ text, pages: [{ pageIndex: 0, text, rects }] }),
      subscribe: () => () => {},
      hideBar: () => () => {},
      clear: () => {},
    }),
  );

  annotations.setCapability({ kind: "writable" });

  await vi.waitFor(() => expect(createPopup()).not.toBeNull());
});

it("takes the tools of an open PDF away once its group is read-only, and gives them back with no tool on", async () => {
  const { annotations, editor, reader, view } = await onlineReader(
    { key: "RGRPDF24", owner: "zotlit-attachment" },
    { kind: "writable" },
  );
  await using _editor = editor;
  highlightTool(reader)!.click();

  annotations.setCapability(GROUP_READ_ONLY);
  expect(reader.toolbarEl.childElementCount).toBe(0);
  expect(view.containerEl.dataset.ztArmed).toBeUndefined();

  annotations.setCapability({ kind: "writable" });
  expect(highlightTool(reader)!.getAttribute("aria-pressed")).toBe("false");
  expect(annotations.histories).toEqual(new Map([["RGRPDF24", 1]]));
});

it("leaves the text annotation in typing on the page when the group of its PDF becomes read-only", async () => {
  const annotations = annotationReads();
  await using editor = await openPainted(annotations);
  const { type, shown } = TYPING["text annotation"];
  await type(await editor.open());

  annotations.setCapability(GROUP_READ_ONLY);

  expect(shown()).toBe("Typed words");
});

it("stands the tools of an open PDF down while Zotero refuses its library, and up again after", async () => {
  const annotations = annotationReads();
  await using editor = await openPainted(annotations);
  const { reader, view } = await editor.open();

  annotations.setCapability({
    kind: "read-only",
    reason: "library-read-only",
  });
  expect(highlightTool(reader)!.getAttribute("aria-disabled")).toBe("true");

  annotations.setCapability({ kind: "writable" });
  highlightTool(reader)!.click();
  expect(view.containerEl.dataset.ztArmed).toBe("highlight");
});

it.each([null, "another-plugin"])(
  "leaves a document source of the owner %s alone",
  async (owner) => {
    const { attached, editor } = await onlineReader({ key: "RGRPDF24", owner });
    await using _editor = editor;

    expect(attached).toBeUndefined();
    expect(editor.bindings).toEqual([]);
  },
);
