import {
  Effect,
  FiberSet,
  FileSystem,
  Layer,
  Option,
  Scope,
  Stream,
} from "effect";
import { isAbsolute } from "node:path";

import { PdfOutliner } from "@zotlit/annotations/desktop/pdf-text/outliner.ts";
import { createCommentRenderer } from "@zotlit/annotations/obsidian/annot-view/comment-render.ts";
import type { InsertRunner } from "@zotlit/annotations/obsidian/annot-view/insert-run.ts";
import { AnnotationNoteActions } from "@zotlit/annotations/obsidian/annot-view/note-actions.ts";
import { AnnotationViewReveal } from "@zotlit/annotations/obsidian/annot-view/view-reveal.ts";
import { addAnnotationHistoryActions } from "@zotlit/annotations/obsidian/annotation-repository/actions.ts";
import type { HistorySurface } from "@zotlit/annotations/obsidian/annotation-repository/actions.ts";
import { AnnotationRepository } from "@zotlit/annotations/obsidian/annotation-repository/service.ts";
import { PdfTargetReader } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import { PdfAnnotationEditor } from "@zotlit/annotations/obsidian/pdf-annotation-editor/service.ts";
import { ZotlitPdfReader } from "@zotlit/annotations/obsidian/pdf-reader/service.ts";
import { PdfTextReading } from "@zotlit/annotations/obsidian/pdf-text/service.ts";
import { NoteFeature } from "@zotlit/notes/desktop/note-feature/service.ts";
import { interactiveCreation } from "@zotlit/notes/desktop/profile/dialogs.ts";
import { BaseNotice } from "@zotlit/obsidian-kit/notice.ts";
import { VaultDiskOption } from "@zotlit/obsidian-kit/obsidian-vault-disk.ts";
import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { ANNOTATION_SUGGESTER_ENABLED } from "@zotlit/plugin-kernel/constants.ts";
import { filterTag } from "@zotlit/plugin-kernel/effect-stream.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { AttachmentResolver } from "@zotlit/plugin-services/obsidian/attachment-resolver/service.ts";
import { bindItemLookup } from "@zotlit/plugin-services/obsidian/item-lookup/handle.ts";
import { ItemLookup } from "@zotlit/plugin-services/obsidian/item-lookup/service.ts";
import { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import { UseLedger } from "@zotlit/plugin-services/obsidian/use-ledger/service.ts";
import {
  extendFeature,
  registration,
  serviceGroup,
} from "@zotlit/plugin-shell/obsidian/feature.ts";
import { workbenchActionsOf } from "@zotlit/template-workbench/desktop/feature.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { pdfReader } from "./annot-view/pdf-reader.ts";
import {
  annotationCardShown,
  registerAnnotView,
  revealAnnotationInView,
  showItemInAnnotView,
} from "./annot-view/register.ts";
import { AnnotationView } from "./annot-view/view.tsx";
import { registerAnnotationSuggest } from "./annotation-suggest/register.ts";
import { layerQueryCli } from "./item-query/cli.ts";
import { nodeExportFiles } from "./item-query/export-files-node.ts";
import { layerQueryMeasureCli } from "./item-query/measure.ts";
import { layerLocalMcp, LocalMcp } from "./mcp/service.ts";
import { mcpPage } from "./mcp/settings.ts";
import { registerPdfNote } from "./pdf-note/register.ts";
import { layerPdfReadCli } from "./pdf-read/cli.ts";
import {
  layerLiteratureNoteNavigation,
  layerNoteReplacedKeys,
} from "./query-view/note-ports.ts";

import { AnnotationViewLink } from "#obsidian/annot-view/annotation-view-link.ts";
import { queryViews as obsidianQueryViews } from "#obsidian/feature.ts";
import { bindQuery } from "#obsidian/item-query/handle.ts";
import {
  layerQueryService,
  QueryService,
} from "#obsidian/item-query/service.ts";
import { QueryFileView } from "#obsidian/query-view/file-view.ts";
import {
  LiteratureNoteNavigation,
  NoteReplacedKeys,
} from "#obsidian/query-view/note-ports.ts";

export const queryViews = extendFeature(obsidianQueryViews, {
  services: [
    serviceGroup(
      "QueryService",
      {
        provides: [QueryService],
        requires: [
          FileSystem.FileSystem,
          LibraryScope,
          UseLedger,
          VaultDiskOption,
          ZoteroPref,
          ZoteroReads,
        ],
      },
      Layer.unwrap(
        Effect.gen(function* () {
          const host = yield* PluginHost;
          const fileSystem = yield* FileSystem.FileSystem;
          return layerQueryService({
            pluginVersion: host.version,
            exports: {
              files: nodeExportFiles(fileSystem),
              isPath: isAbsolute,
            },
          });
        }),
      ),
    ),
    serviceGroup(
      "LocalMcp",
      {
        provides: [LocalMcp],
        requires: [
          AttachmentResolver,
          PdfOutliner,
          PdfTextReading,
          QueryService,
          VaultDiskOption,
          ZoteroReads,
        ],
      },
      layerLocalMcp,
    ),
    serviceGroup(
      "AnnotationViewReveal",
      { provides: [AnnotationViewReveal] },
      Layer.unwrap(
        Effect.map(PluginHost, (host) =>
          Layer.succeed(AnnotationViewReveal, {
            cardShown: (annotationKey) =>
              annotationCardShown(host.app, annotationKey),
            revealAnnotation: (annotationKey, paper) =>
              void revealAnnotationInView(host, annotationKey, paper),
          }),
        ),
      ),
    ),
    serviceGroup(
      "LiteratureNoteNavigation",
      { provides: [LiteratureNoteNavigation] },
      Layer.unwrap(
        Effect.map(PluginHost, (host) =>
          layerLiteratureNoteNavigation(interactiveCreation(host.app)),
        ),
      ),
    ),
    serviceGroup(
      "NoteReplacedKeys",
      { provides: [NoteReplacedKeys], requires: [NoteFeature] },
      layerNoteReplacedKeys,
    ),
    serviceGroup(
      "AnnotationViewLink",
      { provides: [AnnotationViewLink] },
      Layer.unwrap(
        Effect.map(PluginHost, (host) =>
          Layer.succeed(
            AnnotationViewLink,
            AnnotationViewLink.of({
              showItem: Option.some(
                (indexedKey: string) =>
                  void showItemInAnnotView(host.app, indexedKey),
              ),
            }),
          ),
        ),
      ),
    ),
    serviceGroup(
      "PdfTargetReader",
      {
        provides: [PdfTargetReader],
        requires: [ZotlitPdfReader, Vault, ZoteroReads],
      },
      Layer.effect(PdfTargetReader, pdfReader),
    ),
  ],
  settingTab: {
    entries: { "local-mcp": mcpPage },
    rebuild: [Effect.map(LocalMcp, (mcp) => Stream.drop(mcp.changes, 1))],
  },
  registrations: [
    registration("QueryCli", layerQueryCli),
    registration("PdfReadCli", layerPdfReadCli),
    ...(__DEV__ ? [registration("QueryMeasureCli", layerQueryMeasureCli)] : []),
  ],
  handles: (ctx) => {
    const { bridge, runtime, read } = ctx;
    const annotationNotes = read(AnnotationNoteActions);
    const annotationInsertRunner: InsertRunner<never> = {
      execute: (request) => annotationNotes.insert(request),
      run: runtime.runSync(
        FiberSet.make().pipe(
          Effect.flatMap((fibers) => FiberSet.runtime(fibers)<never>()),
          Scope.provide(runtime.scope),
        ),
      ),
    };
    return {
      query: bindQuery(bridge, read(QueryService)),
      annotationInsertRunner,
    };
  },
  onload: (ctx) => {
    const { plugin, app, bridge, read } = ctx;
    const {
      query,
      annotationInsertRunner,
      queryViewDeps: deps,
    } = ctx.handlesOf(queryViews);
    const settings = read(PluginSettings);
    const workspace = read(Workspace);
    const itemLookup = bindItemLookup(bridge, read(ItemLookup));
    if (ANNOTATION_SUGGESTER_ENABLED) {
      registerAnnotationSuggest(plugin, {
        app,
        activeEditor: () => bridge.runSync(workspace.activeEditor),
        watchChanges: (validate) =>
          bridge.subscribe(
            filterTag(workspace.changes, "active-leaf-change", "layout-change"),
            validate,
          ),
        query,
        bridge,
        runner: annotationInsertRunner,
        settings,
        notify: (message) => {
          new BaseNotice(message);
        },
        commentRenderer: (owner, sourcePath) =>
          createCommentRenderer({
            app,
            component: owner,
            getSourcePath: () => sourcePath,
          }),
      });
    }
    registerAnnotView(plugin, {
      ...deps,
      bridge,
      itemLookup,
      settings,
      explorer: workbenchActionsOf(ctx),
    });
    const pdfAnnotationEditor = read(PdfAnnotationEditor);
    const pdfNoteFileMenu = registerPdfNote(plugin, {
      app,
      bridge,
      sessions: pdfAnnotationEditor.sessions,
      literatureNotes: deps.literatureNotes,
      registry: deps.registry,
      creation: interactiveCreation(app),
    });
    addAnnotationHistoryActions(plugin, {
      annotations: read(AnnotationRepository),
      bridge,
      activeSurface: (): HistorySurface | null => {
        const view = bridge.runSync(workspace.activeView);
        if (view instanceof AnnotationView) return view;
        if (view instanceof QueryFileView) return view.shownQuery;
        return (
          (view && deps.cardFocus.surfaceIn(view.containerEl)) ??
          bridge.runSync(pdfAnnotationEditor.bindingFor(view))
        );
      },
    });
    return { fileMenu: { "pdf-note": pdfNoteFileMenu } };
  },
});
