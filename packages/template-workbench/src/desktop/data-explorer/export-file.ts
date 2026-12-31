import type { TemplateRoot } from "#obsidian/workbench-ui/index.tsx";
import { Clock, Effect } from "effect";

import { exportTimestamp } from "@zotlit/host-files/core/export-timestamp.ts";
import { HostFiles } from "@zotlit/host-files/obsidian/service.ts";
import type { TemplateDataLoadResult } from "@zotlit/notes/obsidian/template/data.ts";
import { BaseNotice } from "@zotlit/obsidian-kit/notice.ts";
import {
  logServices,
  withLogCategory,
} from "@zotlit/plugin-kernel/effect-log.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { buildTemplateDataExport } from "#core/data-explorer/export.ts";
import { getSampleItem } from "#core/workbench-ui/selection-data.ts";

export interface TemplateDataExportTarget {
  indexedKey: string;
  root: TemplateRoot;
}

export function exportTarget(
  item: { readonly id: string } | null,
  root: TemplateRoot,
  annotation: string | null,
): TemplateDataExportTarget | null {
  if (!item || getSampleItem(item.id)) return null;
  if (root !== "annotation") return { indexedKey: item.id, root };
  return annotation
    ? { indexedKey: annotation, root }
    : { indexedKey: item.id, root: "note" };
}

export function exportedData(
  shownRoot: TemplateRoot,
  target: TemplateDataExportTarget | null,
): "paper-of-annotation" | "shown-root" {
  return shownRoot === "annotation" && target?.root === "note"
    ? "paper-of-annotation"
    : "shown-root";
}

const EXPORT_LABEL = {
  "paper-of-annotation": m.template_data_explorer_export_selected_paper,
  "shown-root": m.template_data_explorer_menu_export_json,
};

export const exportTargetLabel = (
  shownRoot: TemplateRoot,
  target: TemplateDataExportTarget | null,
): string => EXPORT_LABEL[exportedData(shownRoot, target)]();

export const saveTemplateDataExport = Effect.fnUntraced(
  function* (
    result: TemplateDataLoadResult,
    {
      indexedKey,
      root,
      pluginVersion,
    }: TemplateDataExportTarget & { pluginVersion: string },
  ) {
    if (result.kind !== "data") {
      yield* Effect.logError(
        "No template data to export for {indexedKey}: {reason}",
      ).pipe(Effect.annotateLogs({ indexedKey, root, reason: result.kind }));
      new BaseNotice(m.template_data_explorer_export_failed());
      return;
    }
    const now = yield* Clock.currentTimeMillis;
    const { filename, json } = buildTemplateDataExport({
      root: result.data,
      contractRoot: root,
      indexedKey,
      pluginVersion,
      timestamp: exportTimestamp(now),
    });
    const outcome = yield* (yield* HostFiles).save({
      name: filename,
      type: "application/json",
      bytes: new TextEncoder().encode(json),
    });
    if (outcome)
      yield* Effect.logDebug("Exported template data to {filename}").pipe(
        Effect.annotateLogs({ filename, root }),
      );
  },
  withLogCategory("views", "template-data-explorer"),
);

declare module "@zotlit/obsidian-kit/view-atoms.ts" {
  interface ViewServiceRegistry {
    HostFiles: HostFiles;
  }
}

export function failTemplateDataExport(
  { indexedKey, root }: TemplateDataExportTarget,
  error: unknown,
): void {
  Effect.runSyncWith(logServices)(
    Effect.logError("Failed to export template data for {indexedKey}").pipe(
      Effect.annotateLogs({
        indexedKey,
        root,
        error,
      }),
      withLogCategory("views", "template-data-explorer"),
    ),
  );
  new BaseNotice(m.template_data_explorer_export_failed());
}
