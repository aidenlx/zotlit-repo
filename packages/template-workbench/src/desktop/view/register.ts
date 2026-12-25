import "./style.css";
import type { WorkbenchActionDeps } from "#desktop/editor/actions.ts";
import type { DefaultProfileTarget } from "#desktop/view/customize.ts";
import type { App, Plugin, TFile, WorkspaceLeaf } from "obsidian";
import { MarkdownView } from "obsidian";

import {
  profileRegistryAtom,
  fileProfileValueAtom,
} from "@zotlit/notes/obsidian/profile/atoms.ts";
import { templateFolderAtom } from "@zotlit/notes/obsidian/template/atoms.ts";
import { Platform } from "@zotlit/obsidian-kit/platform.ts";
import type { RunningVersion } from "@zotlit/obsidian-kit/plugin-host.ts";
import { profileRecoveryNotice } from "@zotlit/obsidian-kit/profile-recovery.ts";
import { unknownProfileDiagnostic } from "@zotlit/obsidian-kit/profile-stamp.ts";
import { MENU_SECTION } from "@zotlit/plugin-kernel/menu-section.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { FileMenuSegment } from "@zotlit/plugin-services/obsidian/file-menu.ts";
import { itemKeyFromFrontmatter } from "@zotlit/plugin-services/obsidian/note-index/parse.ts";

import type { WorkbenchOpen } from "./open.ts";
import type { WorkbenchOpenOptions } from "./open.ts";
import { openTemplateWorkbench } from "./open.ts";
import type { TemplateWorkbenchDeps } from "./view.tsx";
import {
  TEMPLATE_WORKBENCH_VIEW_TYPE,
  TemplateWorkbenchView,
} from "./view.tsx";

import {
  explainNoOpen,
  startTemplateWorkbenchAction,
} from "#desktop/editor/actions.ts";
import { templateDocumentKind } from "#obsidian/view/document-kind.ts";
import { noteEmbedPlaceholders } from "#obsidian/view/embed-placeholder.ts";

type RegistrationDeps = TemplateWorkbenchDeps &
  WorkbenchActionDeps & {
    defaultProfile: DefaultProfileTarget;
  };

function workbenchTargets(app: App, deps: RegistrationDeps) {
  const registry = () => deps.registry.get(profileRegistryAtom);
  const isPlainDocument = (file: TFile | null): file is TFile =>
    file !== null &&
    templateDocumentKind(file, deps.registry.get(templateFolderAtom)) !==
      "profile";
  const isProfile = (file: TFile | null): file is TFile =>
    file !== null &&
    file.extension === "md" &&
    (file.path === registry()?.defaultDocumentPath ||
      (registry()?.profiles ?? []).some(
        (profile) => profile.path === file.path,
      ) ||
      file.basename.startsWith("zotlit-profile."));
  const noteProfile = (file: TFile | null) => {
    if (!file || !itemKeyFromFrontmatter(app.metadataCache.getFileCache(file)))
      return null;
    const resolved = deps.registry.get(fileProfileValueAtom(file.path));
    if (!resolved) return null;
    if (!resolved.ok)
      return {
        kind: "unknown" as const,
        diagnostic: unknownProfileDiagnostic(resolved.stamped.stamp, {
          path: file.path,
        }),
      };
    if (resolved.profile.selector === "default")
      return { kind: "open" as const, target: deps.defaultProfile };
    const profile = (registry()?.profiles ?? []).find(
      (entry) => entry.id === resolved.profile.selector,
    );
    const target = profile ? app.vault.getFileByPath(profile.path) : null;
    return target ? { kind: "open" as const, target } : null;
  };
  const workbenchOpen = (
    file: TFile | null,
    leaf?: WorkspaceLeaf,
  ): WorkbenchOpen | null => {
    if (isPlainDocument(file) || isProfile(file)) {
      const options: WorkbenchOpenOptions = leaf
        ? { from: { leaf, place: "replace" } }
        : {};
      return openTemplateWorkbench(file, options);
    }
    const note = noteProfile(file);
    if (!note || file === null) return null;
    if (note.kind === "unknown")
      return explainNoOpen(profileRecoveryNotice(app, note.diagnostic));
    const itemIndexedKey = itemKeyFromFrontmatter(
      app.metadataCache.getFileCache(file),
    );
    return openTemplateWorkbench(note.target, {
      ...(itemIndexedKey ? { itemIndexedKey } : {}),
      originatingNote: file,
      customize: true,
    });
  };
  return { isPlainDocument, isProfile, workbenchOpen };
}

export function registerTemplateWorkbenchView(
  plugin: Plugin & RunningVersion,
  deps: RegistrationDeps,
): void {
  if (!Platform.isDesktopApp) return;
  const { isPlainDocument, isProfile, workbenchOpen } = workbenchTargets(
    plugin.app,
    deps,
  );
  plugin.registerView(
    TEMPLATE_WORKBENCH_VIEW_TYPE,
    (leaf) =>
      new TemplateWorkbenchView(leaf, {
        ...deps,
        pluginVersion: plugin.version,
      }),
  );
  plugin.registerMarkdownPostProcessor(noteEmbedPlaceholders(plugin.app));
  plugin.addCommand({
    id: "open-template-workbench",
    name: m.template_workbench_open_layout(),
    checkCallback(checking) {
      const { workspace } = plugin.app;
      const editor = workspace.getActiveViewOfType(TemplateWorkbenchView);
      const active = workspace.getActiveFile();
      const open =
        editor && !editor.file && editor.isDefaultDraft
          ? openTemplateWorkbench(deps.defaultProfile)
          : workbenchOpen(active, activeLeafFor(plugin.app, active));
      if (!open) return false;
      if (!checking) startTemplateWorkbenchAction(deps, "open-workbench", open);
      return true;
    },
  });
  plugin.registerEvent(
    plugin.app.workspace.on("zotlit:open-template-workbench", (request) => {
      const { document, problem } = request;
      const file = document ? plugin.app.vault.getFileByPath(document) : null;
      startTemplateWorkbenchAction(
        deps,
        "open-workbench",
        openTemplateWorkbench(
          file ?? deps.defaultProfile,
          problem ? { problem } : {},
        ),
      );
    }),
  );
  const actions = new Map<MarkdownView, HTMLElement>();
  function refreshActions() {
    const open = new Set(
      plugin.app.workspace
        .getLeavesOfType("markdown")
        .map((leaf) => leaf.view)
        .filter(
          (view): view is MarkdownView =>
            view instanceof MarkdownView &&
            (isProfile(view.file) || isPlainDocument(view.file)),
        ),
    );
    for (const [view, action] of actions)
      if (!open.has(view)) {
        action.remove();
        actions.delete(view);
      }
    for (const view of open)
      if (!actions.has(view))
        actions.set(
          view,
          view.addAction(
            "file-pen-line",
            m.template_workbench_open_layout(),
            () => {
              const opening = workbenchOpen(view.file, view.leaf);
              if (opening)
                startTemplateWorkbenchAction(deps, "open-workbench", opening);
            },
          ),
        );
  }
  plugin.registerEvent(
    plugin.app.workspace.on("layout-change", refreshActions),
  );
  plugin.registerEvent(plugin.app.workspace.on("file-open", refreshActions));
  plugin.register(() => {
    for (const action of actions.values()) action.remove();
    actions.clear();
  });
  plugin.app.workspace.onLayoutReady(refreshActions);
}

export function templateWorkbenchFileMenu(
  app: App,
  deps: RegistrationDeps,
): FileMenuSegment {
  if (!Platform.isDesktopApp) return () => {};
  const { workbenchOpen } = workbenchTargets(app, deps);
  return (menu, { file, leaf: menuLeaf }) => {
    if (menuLeaf?.view instanceof TemplateWorkbenchView) return;
    const open = workbenchOpen(file, activeLeafFor(app, file));
    if (open)
      menu.addItem((item) =>
        item
          .setSection(MENU_SECTION.open)
          .setTitle(m.template_workbench_open_layout())
          .setIcon("file-pen-line")
          .onClick(() =>
            startTemplateWorkbenchAction(deps, "open-workbench", open),
          ),
      );
  };
}

function activeLeafFor(
  app: App,
  file: TFile | null,
): WorkspaceLeaf | undefined {
  const view = app.workspace.getActiveViewOfType(MarkdownView);
  return view !== null && view.file === file ? view.leaf : undefined;
}
