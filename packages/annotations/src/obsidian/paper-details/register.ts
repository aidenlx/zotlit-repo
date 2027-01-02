import type { PdfAnnotationEditor } from "#obsidian/pdf-annotation-editor/service.ts";
import type { App, EventRef, Plugin } from "obsidian";
import { View } from "obsidian";

import * as m from "@zotlit/plugin-messages/messages.ts";

import type { PaperDetailsModalDeps } from "./modal.tsx";
import { PaperDetailsModal } from "./modal.tsx";

export function registerPaperDetails(
  plugin: Pick<Plugin, "app" | "addCommand" | "registerEvent">,
  stack: AsyncDisposableStack,
  {
    editor,
    ...deps
  }: PaperDetailsModalDeps & {
    readonly editor: Pick<
      PdfAnnotationEditor["Service"],
      "sessionFor" | "sessions"
    >;
  },
): void {
  const { app } = plugin;
  const { bridge, details } = deps;
  plugin.registerEvent(
    app.workspace.on("zotlit:complete-paper-details", ({ attachmentKey }) =>
      new PaperDetailsModal(app, attachmentKey, deps).open(),
    ),
  );
  let withPaper: ReadonlySet<string> = new Set();
  stack.defer(
    bridge.subscribe(details.openWithPaper(editor.sessions), (keys) => {
      withPaper = keys;
    }),
  );
  const offeredKey = () => {
    const view = app.workspace.getActiveViewOfType(View);
    const target = bridge.runSync(editor.sessionFor(view))?.target;
    if (!target) return null;
    const { attachmentKey, itemKey } = target;
    const isOffered =
      (itemKey === null && !withPaper.has(attachmentKey)) ||
      bridge.runSync(details.hasResult(attachmentKey));
    return isOffered ? attachmentKey : null;
  };
  plugin.addCommand({
    id: "complete-paper-details",
    name: m.command_complete_paper_details_name(),
    checkCallback(checking) {
      const attachmentKey = offeredKey();
      if (attachmentKey === null) return false;
      if (!checking) openPaperDetails(app, attachmentKey);
      return true;
    },
  });
}

export function openPaperDetails(
  { workspace }: App,
  attachmentKey: string,
): void {
  workspace.trigger("zotlit:complete-paper-details", { attachmentKey });
}

declare module "obsidian" {
  interface Workspace {
    on(
      name: "zotlit:complete-paper-details",
      callback: (request: { attachmentKey: string }) => void,
      ctx?: unknown,
    ): EventRef;
  }
}
