import { expect } from "vitest";

import { obRun, obRunUntil } from "./obsidian-cli.ts";
import type { BackgroundWindow } from "./page-notes-types.ts";

export async function armToolOnFirstPage(
  vaultId: string,
  {
    attachmentPath,
    tool,
    at,
  }: { attachmentPath: string; tool: string; at?: readonly [number, number] },
): Promise<void> {
  await raiseWindow(vaultId);
  await obRunUntil(
    vaultId,
    ({ page }, { attachmentPath }) => {
      const opened = page.pdfReader(attachmentPath);
      if (!opened) return false;
      void opened.reader.navigate({ pageIndex: 0 });
      return !!opened.reader
        .pageAt(0)
        ?.div.querySelector(".zt-pdf-annotation-overlay");
    },
    { attachmentPath },
    { what: "PDF first page overlay" },
  );
  if (at) {
    await obRun(
      vaultId,
      ({ page }, { attachmentPath, at }) => {
        const view = page.pdfView(attachmentPath)!;
        const point = page.clientOfFirstPage(view, at[0], at[1]);
        page.pageContainer(view).scrollTop += point.y - innerHeight / 2;
      },
      { attachmentPath, at },
    );
    await obRunUntil(
      vaultId,
      ({ page }, { attachmentPath, at }) => {
        const view = page.pdfView(attachmentPath)!;
        const point = page.clientOfFirstPage(view, at[0], at[1]);
        return (
          Math.abs(point.y - innerHeight / 2) < innerHeight / 4 &&
          view
            .reader!.pageAt(0)!
            .div.contains(document.elementFromPoint(point.x, point.y))
        );
      },
      { attachmentPath, at },
      { what: "PDF point centered" },
    );
  }
  expect(
    await obRun(
      vaultId,
      ({ page }, { attachmentPath, tool }) => {
        const button = page.toolButton(page.pdfView(attachmentPath)!, tool)!;
        if (button.getAttribute("aria-pressed") !== "true")
          page.press(button, `tool ${tool}`);
        return button.getAttribute("aria-pressed");
      },
      { attachmentPath, tool },
    ),
  ).toBe("true");
}

export async function disarmTool(
  vaultId: string,
  { attachmentPath, tool }: { attachmentPath: string; tool: string },
): Promise<void> {
  await obRun(
    vaultId,
    ({ page }, { attachmentPath, tool }) => {
      const button = page.toolButton(page.pdfView(attachmentPath)!, tool);
      if (button?.getAttribute("aria-pressed") === "true") button.click();
    },
    { attachmentPath, tool },
  );
}

export async function settledGesture(
  vaultId: string,
  attachmentPath: string,
): Promise<void> {
  await obRun(
    vaultId,
    async ({ zotlit }, { attachmentPath }) => {
      await zotlit.services.bridge
        .runSync(zotlit.services.pdfAnnotationEditor.bindings)
        .find((candidate) => candidate.filePath === attachmentPath)!.gestured;
    },
    { attachmentPath },
  );
}

export async function reopenPdfView(
  vaultId: string,
  attachmentPath: string,
): Promise<void> {
  expect(
    await obRun(
      vaultId,
      async ({ page }, { attachmentPath }) => {
        const view = page.pdfView(attachmentPath)!;
        const file = view.file!;
        await view.leaf.setViewState({ type: "empty" });
        await view.leaf.setViewState({
          type: page.reader.viewType,
          state: { file: file.path },
          active: true,
        });
        return "reopened";
      },
      { attachmentPath },
    ),
  ).toBe("reopened");
}

export async function openPdfWithAnnotationView(
  vaultId: string,
  {
    attachmentPath,
    cleanup,
  }: {
    attachmentPath: string;
    cleanup: AsyncDisposableStack;
  },
): Promise<void> {
  const layout = await obRun(
    vaultId,
    async ({ app }) => {
      return JSON.stringify(app.workspace.getLayout());
    },
    undefined,
  );
  cleanup.defer(async () => {
    await obRun(
      vaultId,
      async ({ app }, { layout }) => {
        await app.workspace.changeLayout(JSON.parse(layout));
      },
      { layout },
    );
  });
  await obRun(
    vaultId,
    async ({ app, zotlit }, { attachmentPath }) => {
      const file = app.vault.getFileByPath(attachmentPath)!;
      const s = zotlit.services;
      await s.bridge.runPromise(
        s.pdfReader.open(file, { subpath: "", pane: "tab" }),
      );
    },
    { attachmentPath },
  );
  await obRunUntil(
    vaultId,
    async ({ zotlit }, { attachmentPath }) => {
      return !!zotlit.services.bridge
        .runSync(zotlit.services.pdfAnnotationEditor.bindings)
        .find((b) => b.filePath === attachmentPath)?.session;
    },
    { attachmentPath },
    {
      what: "the PDF annotation editor binding for the attachment to open a session",
    },
  );
  await obRun(
    vaultId,
    async ({ app }) => {
      app.commands.executeCommandById("zotlit:open-annot-view");
    },
    undefined,
  );
  await obRun(
    vaultId,
    async ({ app }) => {
      app.commands.executeCommandById("zotlit:annot-view-follow-active-tab");
    },
    undefined,
  );
}

export async function raiseWindow(vaultId: string): Promise<void> {
  await obRunUntil(
    vaultId,
    ({ page }) => {
      const electronWindow = (
        require("@electron/remote") as {
          getCurrentWindow(): BackgroundWindow & {
            isVisible(): boolean;
          };
        }
      ).getCurrentWindow();
      if (!electronWindow.isVisible() || electronWindow.isMinimized())
        page.showBehind(electronWindow);
      return document.visibilityState;
    },
    undefined,
    { what: "visible vault window", ready: (state) => state === "visible" },
  );
}

export async function recomputedSortIndex(
  vaultId: string,
  { attachmentPath, position }: { attachmentPath: string; position: string },
): Promise<string> {
  return obRun(
    vaultId,
    async ({ zotlit }, { attachmentPath, position }) => {
      const binding = zotlit.services.bridge
        .runSync(zotlit.services.pdfAnnotationEditor.bindings)
        .find((candidate) => candidate.filePath === attachmentPath)!;
      return (await binding.sortIndex(position))!;
    },
    {
      attachmentPath,
      position: JSON.parse(position) as Parameters<
        import("@zotlit/annotations/obsidian/pdf-annotation-editor/service.ts").PdfViewBinding["sortIndex"]
      >[0],
    },
  );
}

export async function savedInZotero(
  vaultId: string,
  ...annotationKeys: string[]
): Promise<void> {
  await obRunUntil(
    vaultId,
    ({ zotlit }, { annotationKeys }) => {
      const { annotationRepository, bridge } = zotlit.services;
      return annotationKeys.map(
        (key) =>
          bridge.runSync(annotationRepository.annotationState(key)).unsent,
      );
    },
    { annotationKeys },
    {
      ready: (unsent) => unsent.every((status) => status === null),
      what: `Zotero to have the changes of ${annotationKeys.join(", ")}`,
    },
  );
}

export async function watchExcerptPixels(
  vaultId: string,
): Promise<AsyncDisposable & { keys(): Promise<string[]> }> {
  await obRun(
    vaultId,
    async ({ zotlit, page }) => {
      page.scratch.pixelsOff?.();
      page.scratch.pixels = [];
      page.scratch.pixelsOff = zotlit.services.bridge.subscribe(
        zotlit.services.annotationRepository.excerptPixelsChanged,
        ({ record }) => page.scratch.pixels!.push(record.key),
      );
    },
    undefined,
  );
  return {
    async keys() {
      return (await obRun(
        vaultId,
        async ({ page }) => {
          return page.scratch.pixels;
        },
        undefined,
      )) as string[];
    },
    async [Symbol.asyncDispose]() {
      await obRun(
        vaultId,
        async ({ page }) => {
          page.scratch.pixelsOff?.();
          delete page.scratch.pixelsOff;
          delete page.scratch.pixels;
        },
        undefined,
      );
    },
  };
}
