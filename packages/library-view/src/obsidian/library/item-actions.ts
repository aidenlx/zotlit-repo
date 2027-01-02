import type { ItemOpens } from "#obsidian/library/host-port.ts";
import type { Scope } from "effect";
import { Effect, Exit, Option, Schema } from "effect";
import type { Editor, MarkdownFileInfo, PaneType } from "obsidian";

import { captureInsertion } from "@zotlit/annotations/obsidian/annot-view/async-insert.ts";
import type { AttachmentOpenDeps } from "@zotlit/annotations/obsidian/attachment-open/actions.ts";
import { pdfPickerReader } from "@zotlit/annotations/obsidian/attachment-open/actions.ts";
import { literatureNoteAttachments } from "@zotlit/annotations/obsidian/attachment-open/literature-note.ts";
import {
  openAttachments,
  withFixedPane,
} from "@zotlit/annotations/obsidian/attachment-open/open-attachments.ts";
import { viewTargetOpener } from "@zotlit/annotations/obsidian/attachment-open/view-opener.ts";
import { openPaperDetails } from "@zotlit/annotations/obsidian/paper-details/register.ts";
import { titleOrKey } from "@zotlit/citations/core/item-title.ts";
import { CitationLookup } from "@zotlit/citations/obsidian/citation-index/lookup-service.ts";
import type { CitationTemplate } from "@zotlit/citations/obsidian/citation-suggest/template-answer.ts";
import { citationRefusalText } from "@zotlit/citations/obsidian/citation-suggest/template-answer.ts";
import type { Item } from "@zotlit/db";
import { Notifier, reportOutcome } from "@zotlit/obsidian-kit/notifier.ts";
import { VaultDiskOption } from "@zotlit/obsidian-kit/obsidian-vault-disk.ts";
import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { viewRuntime } from "@zotlit/obsidian-kit/view-atoms.ts";
import type {
  ViewRegistryHandle,
  ViewServices,
} from "@zotlit/obsidian-kit/view-atoms.ts";
import { scopedBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { recover } from "@zotlit/plugin-kernel/effect-cause.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { filterTag } from "@zotlit/plugin-kernel/effect-stream.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { isPdfAttachment } from "@zotlit/plugin-services/core/attachment-resolver/pdf-attachment.ts";
import { UseLedger } from "@zotlit/plugin-services/obsidian/use-ledger/service.ts";
import type { LiteratureNoteNavigation } from "@zotlit/query-views/obsidian/query-view/note-ports.ts";
import { readActionItem } from "@zotlit/zotero-reads/client/read-item.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import { parseIndexedKey } from "@zotlit/zotero-types/keys";
import { itemSelectUri } from "@zotlit/zotero-types/uri";

import { lastEditor } from "#obsidian/library/last-note.ts";

class ClipboardWriteFailed extends Schema.TaggedError<
  ClipboardWriteFailed,
  { readonly brand: unique symbol }
>()("ClipboardWriteFailed", {
  cause: Schema.Defect(),
}) {}

const recoverItemAction = recover(
  (error) =>
    Effect.logWarning("The Library View could not run an Item action", {
      error,
    }),
  Effect.void,
);

export const libraryItemCommand = viewRuntime.fn(
  (effect: Effect.Effect<void, never, ViewServices | Scope.Scope>) =>
    effect.pipe(Effect.scoped, withLogCategory("library-view")),
  { concurrent: true },
);

export function runItemAction<E>(
  registry: ViewRegistryHandle,
  effect: Effect.Effect<void, E, ViewServices | Scope.Scope>,
): void {
  registry.set(libraryItemCommand, recoverItemAction(effect));
}

export type ItemActionsDeps = Pick<AttachmentOpenDeps, "app" | "opener"> & {
  registry: ViewRegistryHandle;
  citationTemplate: CitationTemplate;
  navigation: Pick<LiteratureNoteNavigation["Service"], "openItem">;
  openUri?: (uri: string) => void;
  opens: Option.Option<ItemOpens>;
};

export interface CitationTarget {
  editor: Editor;
  info: MarkdownFileInfo;
  at?: number;
}

export interface ItemActions {
  openNote(indexedKey: string, pane: PaneType | boolean): void;
  openPdf(indexedKey: string, pane: PaneType | boolean): void;
  stopPdf(indexedKey: string): void;
  insertCitation(indexedKey: string, target?: CitationTarget): void;
  refuseCitation(): void;
  copyCitationKey(indexedKey: string): void;
  copyLink(link: string): void;
  completePaperDetails(attachmentKey: string): void;
  showInZotero(indexedKey: string): void;
}

class CitationRenderFailed extends Schema.TaggedError<
  CitationRenderFailed,
  { readonly brand: unique symbol }
>()("CitationRenderFailed", { cause: Schema.Defect() }) {}

const copyText = (text: string) =>
  Effect.tryPromise({
    try: () => navigator.clipboard.writeText(text),
    catch: (cause) => ClipboardWriteFailed.make({ cause }),
  });

export function itemActions(deps: ItemActionsDeps): ItemActions {
  const run = <E>(
    effect: Effect.Effect<void, E, ViewServices | Scope.Scope>,
  ): void => runItemAction(deps.registry, effect);
  const resolveCitation = (item: Item) =>
    Effect.gen(function* () {
      const citationKey =
        "citationKey" in item.fields ? item.fields.citationKey : null;
      const notice = (message: string) => ({
        kind: "notice" as const,
        message,
      });
      if (!citationKey)
        return notice(m.notice_no_citekey({ title: titleOrKey(item) }));
      const lookup = yield* CitationLookup;
      if ((yield* lookup.current).status === "pending")
        return notice(m.notice_citekey_not_ready());
      const answer = yield* lookup
        .read({ citekeys: [citationKey] })
        .pipe(Effect.option);
      if (answer._tag === "None") return notice(m.notice_citekey_not_ready());
      if (answer.value.resolve(citationKey).kind === "ambiguous")
        return notice(
          m.notice_citekey_ambiguous_insert({ citekey: citationKey }),
        );
      const rendered = yield* Effect.tryPromise({
        try: async () =>
          deps.citationTemplate.renderCitation([{ citationKey, item }], "main"),
        catch: (cause) => CitationRenderFailed.make({ cause }),
      });
      return rendered.kind === "text"
        ? { kind: "insert" as const, text: rendered.text }
        : notice(citationRefusalText(rendered));
    });
  return {
    openNote: (indexedKey, pane) =>
      run(deps.navigation.openItem(indexedKey, pane)),
    openPdf: (indexedKey, pane) => run(openItemPdf(deps, indexedKey, pane)),
    stopPdf: (indexedKey) => {
      if (Option.isSome(deps.opens)) deps.opens.value.stop(indexedKey);
    },
    insertCitation: (indexedKey, target) =>
      run(
        Effect.gen(function* () {
          const workspace = yield* Workspace;
          const bridge = yield* scopedBridge;
          const into = target ?? (yield* editorTarget(workspace));
          if (!into) {
            yield* Notifier.use((notifier) =>
              notifier.show(m.library_view_cite_no_note()),
            );
            return;
          }
          const { editor, info } = into;
          const file = info.file;
          const at = into.at;
          const insertion = yield* Effect.acquireDisposable(
            Effect.sync(() =>
              captureInsertion({
                editor,
                info,
                ...(at !== undefined && { range: { from: at, to: at } }),
                isCurrent: () => info.file === file && info.editor === editor,
                watchChanges: (validate) =>
                  bridge.subscribe(
                    filterTag(
                      workspace.changes,
                      "active-leaf-change",
                      "layout-change",
                    ),
                    validate,
                  ),
              }),
            ),
          );
          const item = yield* readActionItem(indexedKey);
          if (!item) return;
          const outcome = yield* resolveCitation(item);
          if (outcome.kind === "notice") {
            yield* Notifier.use((notifier) => notifier.show(outcome.message));
            return;
          }
          if (
            outcome.text.length > 0 &&
            insertion.commit(outcome.text, { kind: "citation" })
          )
            yield* (yield* UseLedger).record(indexedKey, "cited");
        }),
      ),
    refuseCitation: () =>
      run(
        Notifier.use((notifier) =>
          notifier.show(m.library_view_no_citation_key()),
        ),
      ),
    copyCitationKey: (indexedKey) =>
      run(
        Effect.gen(function* () {
          const item = yield* readActionItem(indexedKey);
          if (!item) return;
          const citationKey =
            "citationKey" in item.fields ? item.fields.citationKey : null;
          if (!citationKey) {
            yield* Notifier.use((notifier) =>
              notifier.show(m.notice_no_citekey({ title: titleOrKey(item) })),
            );
            return;
          }
          const copied = yield* Effect.exit(copyText(citationKey));
          yield* reportOutcome(copied, {
            success: () => m.graph_citations_citekey_copied(),
            error: () => m.graph_citations_citekey_copy_failed(),
          });
          if (Exit.isSuccess(copied))
            yield* (yield* UseLedger).record(indexedKey, "cited");
        }),
      ),
    copyLink: (link) =>
      run(
        Effect.exit(copyText(link)).pipe(
          Effect.flatMap((copied) =>
            reportOutcome(copied, {
              success: () => m.search_view_link_copied(),
              error: () => m.search_view_link_copy_failed(),
            }),
          ),
        ),
      ),
    completePaperDetails: (attachmentKey) =>
      openPaperDetails(deps.app, attachmentKey),
    showInZotero: (indexedKey) => {
      const parsed = parseIndexedKey(indexedKey);
      if (!parsed) return;
      (deps.openUri ?? ((uri) => window.open(uri)))(
        itemSelectUri(parsed.key, parsed.groupID),
      );
    },
  };
}

export const openItemPdf = Effect.fnUntraced(function* (
  deps: Pick<ItemActionsDeps, "app" | "opener" | "registry" | "opens">,
  indexedKey: string,
  pane: PaneType | boolean,
) {
  if (Option.isSome(deps.opens)) {
    yield* Effect.logDebug("Open PDF went to the open of the host").pipe(
      Effect.annotateLogs({ indexedKey }),
    );
    deps.opens.value.openOrJoin(indexedKey, pane);
    return;
  }
  const item = yield* readActionItem(indexedKey);
  const disk = yield* VaultDiskOption;
  const diskBranch = Option.isNone(disk) ? "first-pdf" : "pdf-picker";
  const branch = item === null ? "standalone-file" : diskBranch;
  yield* Effect.logDebug("Open PDF chose how to open the Item").pipe(
    Effect.annotateLogs({ branch, indexedKey }),
  );
  if (item === null) {
    yield* deps.opener.open(
      { kind: "attachment", attachmentKey: indexedKey },
      pane,
    );
    return;
  }
  if (Option.isNone(disk)) {
    const attachmentKey = yield* firstPdf(item);
    if (attachmentKey === null) {
      yield* Notifier.use((notifier) =>
        notifier.show(m.notice_no_pdf_attachment()),
      );
      return;
    }
    yield* deps.opener.open({ kind: "attachment", attachmentKey }, pane);
    return;
  }
  const pdfs = yield* literatureNoteAttachments(indexedKey);
  openAttachments(pdfs.attachments, {
    reader: withFixedPane(
      pdfPickerReader(viewTargetOpener(deps.registry, deps.opener), pdfs),
      pane,
    ),
    app: deps.app,
  });
});

const firstPdf = Effect.fnUntraced(function* (item: Item) {
  const { reads } = yield* ZoteroReads;
  const attachments = yield* reads.AttachmentsOf({ itemIDs: [item.itemID] });
  return (
    attachments.find(({ contentType, path }) =>
      isPdfAttachment(contentType, path ?? ""),
    )?.indexedKey ?? null
  );
});

const editorTarget = Effect.fnUntraced(function* (
  workspace: Workspace["Service"],
): Effect.fn.Return<CitationTarget | null> {
  let info = yield* workspace.insertionEditor;
  if (info === null) {
    const markdownViews = yield* workspace.markdownViews;
    const activeFile = yield* workspace.getActiveFile;
    const lastOpenFiles = yield* workspace.lastOpenFiles;
    info = lastEditor(markdownViews, activeFile?.path, lastOpenFiles);
  }
  if (!info?.file || !info.editor) return null;
  return { editor: info.editor, info };
});

declare module "@zotlit/obsidian-kit/view-atoms.ts" {
  interface ViewServiceRegistry {
    VaultDiskOption: VaultDiskOption;
  }
}
