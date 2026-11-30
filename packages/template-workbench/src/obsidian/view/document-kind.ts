import type { WorkbenchDocumentKind } from "#core/document/index.ts";
import type { TFile } from "obsidian";

import {
  classifyTemplateFolderFile,
  inTemplateFolder,
} from "@zotlit/notes/core/template/defaults.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

export function templateDocumentKind(
  file: TFile | null,
  folder: string,
): WorkbenchDocumentKind {
  const path = file?.path ?? "";
  if (!inTemplateFolder(path, folder)) return "profile";
  const kind = classifyTemplateFolderFile(path)?.kind;
  return kind === "citation" || kind === "partial" ? kind : "profile";
}

export function templatePartialName(
  path: string,
  folder: string,
): string | null {
  if (!inTemplateFolder(path, folder)) return null;
  const classified = classifyTemplateFolderFile(path);
  return classified?.kind === "partial" ? classified.name : null;
}

export function templateWorkbenchTitle(
  kind: WorkbenchDocumentKind,
  profileLabel: string | null,
  partialName: string | null,
): string {
  if (kind === "citation") return m.template_workbench_title_citation();
  if (kind === "partial" && partialName !== null)
    return m.template_workbench_title_partial({ name: partialName });
  return profileLabel === null
    ? m.template_workbench_name()
    : m.template_workbench_title_profile({ label: profileLabel });
}

export function isDefaultProfileDocument({
  draft,
  filePath,
  defaultPath,
}: {
  readonly draft: boolean;
  readonly filePath: string | null;
  readonly defaultPath: string;
}): boolean {
  return draft || filePath === defaultPath;
}
