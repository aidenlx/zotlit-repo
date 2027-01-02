import type { WorkspaceLeaf, FileSystemAdapter } from "obsidian";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { AnnotationView } from "@zotlit/query-views/desktop/annot-view/view.tsx";
import { ATTACHMENTS } from "@zotlit/scripts/fixture";
import { objectContaining } from "@zotlit/shared/__fixtures__/matchers";

import {
  annotationAttachment,
  annotationItem,
  annotationKeys,
  annotationSuggesterEnabled,
  attachmentAnnotations,
  e2eFixture,
  reachable,
} from "./e2e-run-fixture.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import { obRun } from "./obsidian-cli.ts";
import type {
  LinkGesture,
  LinkRecorder,
  LinkSettings,
} from "./page-links-types.ts";
import type { LinkMarkdownView } from "./page-links-types.ts";
import type { PagePdfReaderView } from "./page-notes-types.ts";
import {
  addSharedFileAttachment,
  reindexed,
  SHARED,
} from "./shared-attachment.ts";

const PDF_PATH = annotationAttachment.path!;
const NOTE = "Annotation links.md";

const SECOND_PAGE = attachmentAnnotations.find(
  ({ key }) => key === "FDRFQ7C2",
)!;
const FIRST_PAGE = attachmentAnnotations.find(({ key }) => key === "PUPR5FG5")!;
const ALSO_FIRST_PAGE = attachmentAnnotations.find(
  ({ key }) => key === "Q8ZR4TDH",
)!;
const COMMENTED = attachmentAnnotations.find(({ key }) => key === "HRK7BG32")!;
const MISSING_PDF = ATTACHMENTS.find(({ key }) => key === "MISSNG22")!;

const FILE_URL = "%FILE_URL%";

function durableLink(
  annotationKey: string,
  pageLabel: string,
  { attachmentKey = annotationAttachment.key }: { attachmentKey?: string } = {},
): string {
  return `zotero://open/library/items/${attachmentKey}?annotation=${annotationKey}&page=${pageLabel}`;
}

const LINK_TEXT = "the quoted passage";

function citationOf(annotation: { pageLabel: string }): string {
  return `[@${annotationItem.citationKey}, ${annotation.pageLabel}]`;
}

function noteWith(url: string, properties = ""): string {
  return `${properties}# Draft\n\nAs Rougier argues, [${LINK_TEXT}](${url}).\n`;
}

interface ReaderState {
  page: number | null;
  selected: string[];
}

interface Outcome {
  drawn: boolean;
  reader: ReaderState | null;
  passed: { url: string; target: string | null }[];
  notices: string[];
  reads?: (string | null)[];
}

const INLINE_ANNOTATION =
  "{{ zt.text }} {{ zt.citation }} [Zotero]({{ zt.backlink }})";

function inlineOf(annotation: {
  key: string;
  text?: string | null;
  pageLabel: string;
}): string {
  return `${annotation.text} ${citationOf(annotation)} [Zotero](${durableLink(annotation.key, annotation.pageLabel)})`;
}

interface InsertAt {
  line?: string;
  ch?: number;
  inline?: boolean;
  typeOn?: string;
}

async function insertFromCard(
  annotationKey: string,
  { line = "", ch = 0, inline = false, typeOn }: InsertAt = {},
): Promise<string> {
  const card = `.zt-annot-card[data-zotero-annotation-key=${JSON.stringify(annotationKey)}]`;
  const reply = await obRun(
    run.vaultId,
    async (
      { app, zotlit, page },
      {
        useInline,
        inlineTemplate,
        inlineSuffix,
        notePath,
        draftContent,
        itemKey,
        cursorCh,
        cardSelector,
        annotationKey,
        typeAfter,
      },
    ) => {
      const links = page.annotationLinkTools(() => zotlit.services);
      const { until } = links;
      let text;
      {
        await using cleanup = new AsyncDisposableStack();
        links.restoreLedger(cleanup);
        if (useInline) {
          await links.inlineProfile(cleanup, {
            template: inlineTemplate,
            suffix: inlineSuffix,
          });
        }
        const { leaf, view } = await links.draft(cleanup, {
          notePath: notePath,
          content: draftContent,
        });
        const sidebar = app.workspace.getRightLeaf(false)!;
        cleanup.adopt(sidebar, (leaf) => leaf.detach());
        await sidebar.setViewState({
          type: "zotero-annotation-view",
          state: { followMode: "pinned", pinnedItemKey: itemKey },
        });
        await app.workspace.revealLeaf(sidebar);
        app.workspace.setActiveLeaf(leaf, { focus: true });
        const editor = view.editor;
        editor.setCursor({ line: editor.lastLine(), ch: cursorCh });
        const more = await until(
          () =>
            (
              sidebar.view as AnnotationView
            ).contentEl.querySelector<HTMLElement>(cardSelector),
          () => "The Annotation card did not render",
        );
        await page.stands(more, "the card menu button");
        const menu = await page.menu("the card menu", () => more.click());
        menu.press("Insert into note");
        await until(
          () => editor.getValue().includes(annotationKey),
          () => `Nothing was inserted: ${JSON.stringify(editor.getValue())}`,
        );
        const typedAfter = typeAfter;
        if (typedAfter !== null)
          editor.cm.dispatch(editor.cm.state.replaceSelection(typedAfter), {
            userEvent: "input.type",
          });
        text = editor.getValue();
      }
      return text;
    },
    {
      useInline: inline,
      inlineTemplate: INLINE_ANNOTATION,
      inlineSuffix: `\n${INLINE_ANNOTATION}\n`,
      notePath: NOTE,
      draftContent: `# Draft\n\n${line}`,
      itemKey: annotationItem.key,
      cursorCh: ch,
      cardSelector: `${card} [aria-label="More options"]`,
      annotationKey: annotationKey,
      typeAfter: typeOn ?? null,
    },
    { timeoutMs: 60000 },
  );
  return reply;
}

interface SearchOutcome {
  text: string;
  rows: string[];
  citationOpen: boolean;
  use: string | null;
}

async function searchAndInsert(
  typed: string,
  choose: string,
  { line = "", ch = 0, inline = false, typeOn }: InsertAt = {},
): Promise<SearchOutcome> {
  const reply = await obRun(
    run.vaultId,
    async (
      { app, zotlit, page },
      {
        useInline,
        inlineTemplate,
        inlineSuffix,
        notePath,
        draftContent,
        itemKey,
        cursorCh,
        typedText,
        queryText,
        querySource,
        chosenText,
        typeAfter,
      },
    ) => {
      const links = page.annotationLinkTools(() => zotlit.services);
      const { until } = links;
      const suggesters = app.workspace.editorSuggest.suggests;
      const annotations = suggesters.find(
        (s) => s.constructor.name === "AnnotationEditorSuggest",
      );
      const citations = suggesters.find(
        (s) => s.constructor.name === "CitationEditorSuggest",
      );
      if (!annotations)
        throw new Error("No Annotation Suggester is registered");
      let outcome;
      {
        await using cleanup = new AsyncDisposableStack();
        links.restoreLedger(cleanup);
        if (useInline) {
          await links.inlineProfile(cleanup, {
            template: inlineTemplate,
            suffix: inlineSuffix,
          });
        }
        const { leaf, view } = await links.draft(cleanup, {
          notePath: notePath,
          content: draftContent,
        });
        cleanup.defer(() => annotations.close());
        const ledger = () =>
          zotlit.services.bridge.runSync(
            zotlit.services.useLedger.get(itemKey),
          );
        const before = ledger()?.instant.epochMilliseconds ?? null;
        app.workspace.setActiveLeaf(leaf, { focus: true });
        const editor = view.editor;
        editor.setCursor({ line: editor.lastLine(), ch: cursorCh });
        editor.focus();
        editor.cm.dispatch(editor.cm.state.replaceSelection(typedText), {
          userEvent: "input.type",
        });
        const query = queryText.slice(querySource.indexOf("[>") + 2);
        const rows = () => [
          ...annotations.suggestEl.querySelectorAll(".suggestion-item"),
        ];
        const row = await until(
          () =>
            annotations.isOpen &&
            annotations.context?.query === query &&
            rows().find(
              (el) =>
                !el.closest("[aria-busy]") &&
                el.textContent.includes(chosenText),
            ),
          () =>
            `The Annotation Suggester showed no row for ${JSON.stringify(query)}: ${JSON.stringify(rows().map((el) => el.textContent))}`,
        );
        const shown = rows().map((el) => el.textContent);
        const citationOpen = !!citations?.isOpen;
        row.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
        row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        await until(
          () => {
            const value = editor.getValue();
            return !value.includes("[>") && value.includes("zotero://");
          },
          () => `Nothing was inserted: ${JSON.stringify(editor.getValue())}`,
        );
        const typedAfter = typeAfter;
        if (typedAfter !== null)
          editor.cm.dispatch(editor.cm.state.replaceSelection(typedAfter), {
            userEvent: "input.type",
          });
        const text = editor.getValue();
        const after = ledger();
        const use =
          after && after.instant.epochMilliseconds !== before
            ? after.kind
            : null;
        outcome = { text, rows: shown, citationOpen, use };
      }
      return outcome;
    },
    {
      useInline: inline,
      inlineTemplate: INLINE_ANNOTATION,
      inlineSuffix: `\n${INLINE_ANNOTATION}\n`,
      notePath: NOTE,
      draftContent: `# Draft\n\n${line}`,
      itemKey: annotationItem.key,
      cursorCh: ch,
      typedText: typed,
      queryText: typed,
      querySource: typed,
      chosenText: choose,
      typeAfter: typeOn ?? null,
    },
    { timeoutMs: 60000 },
  );
  return reply;
}

interface Scenario {
  note: string;
  url: string;
  gesture: LinkGesture | "chip";
  captureOff?: boolean;
  linkSettings?: LinkSettings;
  lands?: ReaderState;
  bound?: string;
  reads?: boolean;
}

async function follow({
  note,
  url,
  gesture,
  captureOff = false,
  linkSettings = {},
  lands,
  bound = annotationAttachment.key,
  reads = false,
}: Scenario): Promise<Outcome> {
  const reply = await obRun(
    run.vaultId,
    async (
      { app, zotlit, page, require },
      {
        observedPdfPath,
        fileUrlPath,
        requestedUrl,
        urlPlaceholder,
        captureDisabled,
        changedSettings,
        requestedGesture,
        notePath,
        noteContent,
        notePlaceholder,
        readPdfPath,
        itemKey,
        linkText,
        expectedLanding,
        bindingPdfPath,
        bindingKey,
        bindingLabel,
        reportReads,
      },
    ) => {
      const links = page.annotationLinkTools(() => zotlit.services);
      const { deadline, within, until } = links;
      const s = zotlit.services;
      const observe = () => {
        const pdf = app.workspace
          .getLeavesOfType(page.reader.viewType)
          .map(({ view }) => view as PagePdfReaderView)
          .find((view) => view.file?.path === observedPdfPath);
        return {
          drawn: !!pdf?.containerEl.querySelector(".zt-pdf-annotation-mark"),
          reader: pdf
            ? {
                page: pdf.reader ? pdf.reader.state.get().pageIndex + 1 : null,
                selected: [
                  ...new Set(
                    [
                      ...pdf.containerEl.querySelectorAll<HTMLElement>(
                        ".zt-pdf-annotation-mark.is-selected",
                      ),
                    ].map((mark) => mark.dataset.zoteroAnnotationKey!),
                  ),
                ],
              }
            : null,
          passed: page.scratch.links!.passed.slice(),
          notices: page
            .windowDocuments()
            .flatMap((doc) =>
              [...doc.querySelectorAll(".notice")].map(
                (notice) => notice.textContent,
              ),
            ),
        };
      };
      let outcome;
      {
        await using cleanup = new AsyncDisposableStack();
        links.restoreLedger(cleanup);
        const layout = app.workspace.getLayout();
        cleanup.defer(async () => {
          for (const leaf of app.workspace.getLeavesOfType(
            page.reader.viewType,
          ))
            leaf.detach();
          await app.workspace.changeLayout(layout);
        });
        const captureSetting = s.bridge.runSync(s.settings.current)[
          "reader.open-file-links"
        ];
        cleanup.defer(() => {
          s.bridge.runSync(
            s.settings.update({ "reader.open-file-links": captureSetting }),
          );
        });
        page.scratch.links!.passed = [];
        for (const doc of page.windowDocuments())
          for (const notice of doc.querySelectorAll(".notice")) notice.remove();
        const fileUrl = require("url").pathToFileURL(
          (app.vault.adapter as FileSystemAdapter).getFullPath(fileUrlPath),
        ).href;
        const url = requestedUrl.replaceAll(urlPlaceholder, fileUrl);
        if (captureDisabled)
          s.bridge.runSync(
            s.settings.update({ "reader.open-file-links": false }),
          );
        links.applySettings(cleanup, changedSettings);
        const gesture = requestedGesture;
        const shown =
          gesture === "chip"
            ? null
            : await links.showNote(cleanup, {
                notePath: notePath,
                content: noteContent.replaceAll(notePlaceholder, fileUrl),
                gesture,
              });
        const view = shown?.view;
        const reads: (string | null)[] = [];
        let replayed = false;
        cleanup.defer(
          s.bridge.subscribe(s.useLedger.changes, () => {
            if (!replayed) {
              replayed = true;
              return;
            }
            const [newest] =
              Object.entries(s.bridge.runSync(s.useLedger.uses)).sort(
                ([, a], [, b]) => b - a,
              )[0] ?? [];
            if (
              newest !== undefined &&
              s.bridge.runSync(s.useLedger.get(newest))?.kind === "read"
            ) {
              const attachment = s.bridge
                .runSync(s.pdfAnnotationEditor.bindings)
                .find((b) => b.filePath === readPdfPath)?.attachment;
              reads.push(
                attachment?.kind === "resolved"
                  ? attachment.attachmentKey
                  : null,
              );
            }
          }),
        );
        let back: (() => Promise<void>) | undefined;
        if (gesture === "chip") {
          const sidebar = cleanup.adopt(
            app.workspace.getRightLeaf(false)!,
            (leaf) => leaf.detach(),
          );
          await sidebar.setViewState({
            type: "zotero-annotation-view",
            state: { followMode: "pinned", pinnedItemKey: itemKey },
          });
          await app.workspace.revealLeaf(sidebar);
          const root = (sidebar.view as AnnotationView).contentEl;
          const card = `.zt-annot-card[data-zotero-annotation-key=${JSON.stringify(new URL(url).searchParams.get("annotation"))}]`;
          const link = await until(
            () =>
              root.querySelector<HTMLElement>(`${card} a.zt-annot-page-chip`),
            () => "The card drew no page chip",
          );
          link.scrollIntoView({
            block: "center",
            inline: "nearest",
            behavior: "instant",
          });
          if (expectedLanding !== null) {
            page.reader.keepPositions(cleanup);
            const target = await page.reader.openNew(
              cleanup,
              app.vault.getFileByPath(observedPdfPath)!,
              { pane: "tab", active: true, subpath: "#page=1" },
            );
            const reader = await page.until(
              "the open paper",
              () => target.reader,
            );
            await reader.whenReady();
            await reader.settled();
            reader.scrollBy(75);
            await reader.settled();
            const before = reader.container.scrollTop;
            back = async () => {
              await reader.settled();
              await target.leaf.history.back();
              await reader.settled();
              await page.until(
                "the line before the Annotation",
                () =>
                  target.reader === reader &&
                  reader.state.get().pageIndex === 0 &&
                  Math.abs(reader.container.scrollTop - before) < 2,
              );
            };
          }
          await page.stands(link, "the page chip");
          const box = link.getBoundingClientRect();
          link.dispatchEvent(
            new MouseEvent("click", {
              clientX: box.left + box.width / 2,
              clientY: box.top + box.height / 2,
              bubbles: true,
              cancelable: true,
              button: 0,
              view: link.ownerDocument.defaultView,
            }),
          );
        } else {
          const { link, x, y } = await links.linkTarget(view!, {
            url,
            gesture,
            linkText: linkText,
          });
          const init = {
            clientX: x,
            clientY: y,
            bubbles: true,
            cancelable: true,
            button: 0,
            view: link.ownerDocument.defaultView,
          };
          link.dispatchEvent(
            new MouseEvent("mousedown", { ...init, buttons: 1 }),
          );
          link.dispatchEvent(new MouseEvent("mouseup", init));
          link.dispatchEvent(new MouseEvent("click", init));
        }
        const lands = expectedLanding;
        if (lands === null) {
          await until(
            () => {
              const { passed, notices } = observe();
              return passed.length > 0 || notices.length > 0;
            },
            () => "No link reached the system handler, and no notice came",
          );
        } else {
          const binding = await until(
            () =>
              s.bridge
                .runSync(s.pdfAnnotationEditor.bindings)
                .find(
                  (b) =>
                    b.filePath === bindingPdfPath &&
                    b.attachment.kind === "resolved" &&
                    b.attachment.attachmentKey === bindingKey,
                ),
            () =>
              `No reader named the Attachment ${bindingLabel}: ${JSON.stringify(s.bridge.runSync(s.pdfAnnotationEditor.bindings).map((b) => b.attachment))}`,
          );
          for (
            let read = binding.refreshed, end = deadline();
            ;
            read = binding.refreshed
          ) {
            await within(read, end, "The reader never drew its last read");
            if (read === binding.refreshed) break;
          }
          await until(
            () => {
              const now = observe();
              return now.drawn && JSON.stringify(now.reader) === lands;
            },
            () => `The reader did not land: ${JSON.stringify(observe())}`,
          );
        }
        outcome = { ...observe(), ...(reportReads ? { reads } : {}) };
        await back?.();
      }
      return outcome;
    },
    {
      observedPdfPath: PDF_PATH,
      fileUrlPath: PDF_PATH,
      requestedUrl: url,
      urlPlaceholder: FILE_URL,
      captureDisabled: captureOff,
      changedSettings: linkSettings,
      requestedGesture: gesture,
      notePath: NOTE,
      noteContent: note,
      notePlaceholder: FILE_URL,
      readPdfPath: PDF_PATH,
      itemKey: annotationItem.key,
      linkText: LINK_TEXT,
      expectedLanding: lands === undefined ? null : JSON.stringify(lands),
      bindingPdfPath: PDF_PATH,
      bindingKey: bound,
      bindingLabel: bound,
      reportReads: reads,
    },
    { timeoutMs: 60000 },
  );
  return reply;
}

interface SharedTabsOutcome {
  reads: (string | null)[];
  restored: string | null;
  besideRestored: string[];
  besideSecond: string[];
  passed: string[];
}

async function sharedTabs(): Promise<SharedTabsOutcome> {
  const cardsOf = (keys: readonly string[]) => JSON.stringify([...keys].sort());
  const reply = await obRun(
    run.vaultId,
    async (
      { app, zotlit, page },
      {
        pdfPath,
        initialKey,
        reloadedKey,
        targetAttachment,
        targetAnnotation,
        targetPage,
        followedKey,
        secondKey,
        restoredCards,
        secondCards,
      },
    ) => {
      const links = page.annotationLinkTools(() => zotlit.services);
      const { deadline, within, until } = links;
      const services = () => zotlit.services;
      const file = app.vault.getFileByPath(pdfPath)!;
      const attachmentOf = (leaf: WorkspaceLeaf) =>
        services().bridge.runSync(
          services().pdfAnnotationEditor.sessionFor(leaf.view),
        )?.target?.attachmentKey ?? null;
      const boundTo = (leaf: WorkspaceLeaf, key: string, what: string) =>
        until(
          () => attachmentOf(leaf) === key,
          () => `${what} never named ${key}: ${attachmentOf(leaf)}`,
        );
      let outcome;
      {
        await using cleanup = new AsyncDisposableStack();
        links.restoreLedger(cleanup);
        const layout = app.workspace.getLayout();
        cleanup.defer(async () => {
          for (const leaf of app.workspace.getLeavesOfType(
            page.reader.viewType,
          ))
            leaf.detach();
          await app.workspace.changeLayout(layout);
        });
        page.scratch.links!.passed = [];
        const restored = app.workspace.getLeaf("tab");
        cleanup.adopt(restored, (leaf) => leaf.detach());
        await restored.setViewState({
          type: page.reader.viewType,
          state: { file: file.path },
          active: true,
        });
        await boundTo(restored, initialKey, "The first tab");
        await app.plugins.disablePlugin("zotlit");
        await app.plugins.enablePlugin("zotlit");
        await within(
          services().bridge.runPromise(services().attachmentResolver.indexed),
          deadline(),
          "The Attachment index was not built again",
        );
        await boundTo(restored, reloadedKey, "The tab ZotLit found open");
        const reads: (string | null)[] = [];
        const ledger = services().useLedger;
        let replayed = false;
        cleanup.defer(
          services().bridge.subscribe(ledger.changes, () => {
            if (!replayed) {
              replayed = true;
              return;
            }
            const [newest] =
              Object.entries(services().bridge.runSync(ledger.uses)).sort(
                ([, a], [, b]) => b - a,
              )[0] ?? [];
            if (
              newest !== undefined &&
              services().bridge.runSync(ledger.get(newest))?.kind === "read"
            ) {
              const attachment = services().bridge.runSync(
                services().pdfAnnotationEditor.bindingFor(restored.view),
              )?.attachment;
              reads.push(
                attachment?.kind === "resolved"
                  ? attachment.attachmentKey
                  : null,
              );
            }
          }),
        );
        app.workspace.setActiveLeaf(restored, { focus: true });
        const opened = await services().bridge.runPromise(
          services().targetOpener.open(
            {
              kind: "annotation",
              attachmentKey: targetAttachment,
              annotationKey: targetAnnotation,
              pageIndex: 0,
              pageLabel: targetPage,
            },
            false,
          ),
        );
        if (opened.kind !== "reader")
          throw new Error(`The open went elsewhere: ${JSON.stringify(opened)}`);
        await boundTo(restored, followedKey, "The tab ZotLit found open");
        const second = app.workspace.getLeaf("tab");
        cleanup.adopt(second, (leaf) => leaf.detach());
        await second.setViewState({
          type: page.reader.viewType,
          state: { file: file.path },
          active: true,
        });
        await boundTo(second, secondKey, "The second tab");
        const sidebar = app.workspace.getRightLeaf(false)!;
        cleanup.adopt(sidebar, (leaf) => leaf.detach());
        await sidebar.setViewState({
          type: "zotero-annotation-view",
          state: { followMode: "active-tab" },
        });
        await app.workspace.revealLeaf(sidebar);
        const cards = () =>
          [
            ...new Set(
              [
                ...(
                  sidebar.view as AnnotationView
                ).contentEl.querySelectorAll<HTMLElement>(
                  ".zt-annot-card[data-zotero-annotation-key]",
                ),
              ].map((el) => el.dataset.zoteroAnnotationKey!),
            ),
          ].sort();
        const beside = (leaf: WorkspaceLeaf, expected: string) => {
          app.workspace.setActiveLeaf(leaf, { focus: true });
          return until(
            () => JSON.stringify(cards()) === expected && cards(),
            () =>
              `The Annotation View beside the tab showed ${JSON.stringify(cards())}, not ${expected}`,
          );
        };
        const besideRestored = await beside(restored, restoredCards);
        const besideSecond = await beside(second, secondCards);
        await app.plugins.disablePlugin("zotlit");
        await app.plugins.enablePlugin("zotlit");
        await within(
          services().bridge.runPromise(services().attachmentResolver.indexed),
          deadline(),
          "The Attachment index was not built again after the second reload",
        );
        await boundTo(
          restored,
          followedKey,
          "The tab that followed a link, after a reload",
        );
        outcome = {
          reads,
          restored: attachmentOf(restored),
          besideRestored,
          besideSecond,
          passed: page.scratch.links!.passed.map(({ url }) => url),
        };
      }
      return outcome;
    },
    {
      pdfPath: PDF_PATH,
      initialKey: annotationAttachment.key,
      reloadedKey: annotationAttachment.key,
      targetAttachment: SHARED.attachmentKey,
      targetAnnotation: SHARED.annotationKey,
      targetPage: FIRST_PAGE.pageLabel,
      followedKey: SHARED.attachmentKey,
      secondKey: annotationAttachment.key,
      restoredCards: cardsOf([SHARED.annotationKey]),
      secondCards: cardsOf(annotationKeys),
    },
    { timeoutMs: 120000 },
  );
  return reply;
}

interface HoverOutcome {
  popover: boolean;
  text: string | null;
  color: string | null;
  image: boolean;
  crossed?: {
    same: boolean;
    moved: boolean;
    text: string | null;
  };
}

interface HoverScenario {
  url: string;
  gesture: "live-preview" | "reading" | "source";
  hoverAction?: "page-preview";
  linkSettings?: LinkSettings;
  mod?: boolean;
  crossToUrl?: boolean;
  breaksImage?: boolean;
}

async function hover({
  url,
  gesture,
  hoverAction,
  linkSettings = {},
  mod = false,
  crossToUrl = false,
  breaksImage = false,
}: HoverScenario): Promise<HoverOutcome> {
  const note = noteWith(url);
  const reply = await obRun(
    run.vaultId,
    async (
      { app, zotlit, page },
      {
        requestedUrl,
        requestedHover,
        changedSettings,
        notePath,
        noteContent,
        noteGesture,
        targetGesture,
        linkText,
        hoverMeta,
        hoverCtrl,
        unavailableText,
        breakImage,
        crossUrl,
        crossMeta,
        crossCtrl,
      },
    ) => {
      const links = page.annotationLinkTools(() => zotlit.services);
      const { sleep, until } = links;
      const s = zotlit.services;
      let outcome: HoverOutcome;
      {
        await using cleanup = new AsyncDisposableStack();
        const layout = app.workspace.getLayout();
        cleanup.defer(async () => {
          await app.workspace.changeLayout(layout);
        });
        const hoverAction = s.bridge.runSync(s.settings.current)[
          "citation.hover-action"
        ];
        cleanup.defer(() => {
          s.bridge.runSync(
            s.settings.update({ "citation.hover-action": hoverAction }),
          );
        });
        const url = requestedUrl;
        const changedHover = requestedHover;
        if (changedHover !== null)
          s.bridge.runSync(
            s.settings.update({ "citation.hover-action": changedHover }),
          );
        links.applySettings(cleanup, changedSettings);
        const { view } = await links.showNote(cleanup, {
          notePath: notePath,
          content: noteContent,
          gesture: noteGesture,
        });
        const { link, x, y } = await links.linkTarget(view, {
          url,
          gesture: targetGesture,
          linkText: linkText,
        });
        cleanup.defer(() => view.hoverPopover?.hide());
        link.dispatchEvent(
          new MouseEvent("mouseover", {
            clientX: x,
            clientY: y,
            bubbles: true,
            metaKey: hoverMeta,
            ctrlKey: hoverCtrl,
            view: link.ownerDocument.defaultView,
          }),
        );
        const opened = (view: LinkMarkdownView) =>
          view.hoverPopover?.hoverEl.isConnected ? view.hoverPopover : null;
        const popover = await until(
          () => opened(view),
          () => "No popover opened over the link",
        );
        const content = () =>
          popover.hoverEl.isConnected
            ? popover.hoverEl.querySelector(".zt-citation-popover-content")
            : null;
        await until(
          () =>
            content()?.querySelector("[data-annotation-key]") ||
            content()?.textContent?.includes(unavailableText),
          () =>
            `The popover never drew the Annotation: ${popover.hoverEl.outerHTML.slice(0, 300)}`,
        );
        const painted = () =>
          [...content()!.querySelectorAll("img")].find(
            (img) =>
              img.src.startsWith("blob:") &&
              img.complete &&
              img.naturalWidth > 0,
          );
        if (breakImage) {
          const picture = await until(
            painted,
            () => `The Excerpt Image never drew: ${content()?.innerHTML}`,
          );
          const undecodable = URL.createObjectURL(
            new Blob(["no image"], { type: "image/png" }),
          );
          cleanup.defer(() => URL.revokeObjectURL(undecodable));
          picture.src = undecodable;
          await until(
            () => content()?.querySelector("img") === null,
            () => `The broken image stays: ${content()?.innerHTML}`,
          );
        }
        const colored = content()!.querySelector<HTMLElement>(
          '[style*="--zt-annot-color"]',
        );
        outcome = {
          popover: true,
          text: content()!.textContent,
          color: colored
            ? colored.style.getPropertyValue("--zt-annot-color")
            : null,
          image: !!painted(),
        };
        if (crossUrl) {
          const before = popover.hoverEl.getBoundingClientRect();
          const urlEl = [
            ...link.closest(".cm-line")!.querySelectorAll(".cm-url"),
          ].find((el) => !el.classList.contains("cm-formatting"));
          if (!urlEl) throw new Error("The link shows no URL");
          const urlBox = urlEl.getClientRects()[0]!;
          urlEl.dispatchEvent(
            new MouseEvent("mouseover", {
              clientX: urlBox.left + Math.min(urlBox.width / 2, 12),
              clientY: urlBox.top + urlBox.height / 2,
              bubbles: true,
              relatedTarget: link,
              metaKey: crossMeta,
              ctrlKey: crossCtrl,
              view: urlEl.ownerDocument.defaultView,
            }),
          );
          await sleep(500);
          const after = popover.hoverEl.getBoundingClientRect();
          outcome.crossed = {
            same: opened(view) === popover,
            moved: before.left !== after.left || before.top !== after.top,
            text: content()?.textContent ?? null,
          };
        }
      }
      return outcome;
    },
    {
      requestedUrl: url,
      requestedHover: hoverAction ?? null,
      changedSettings: linkSettings,
      notePath: NOTE,
      noteContent: note,
      noteGesture: gesture,
      targetGesture: gesture,
      linkText: LINK_TEXT,
      hoverMeta: mod,
      hoverCtrl: mod,
      unavailableText: run.m.annotation_popover_unavailable(),
      breakImage: breaksImage,
      crossUrl: crossToUrl,
      crossMeta: mod,
      crossCtrl: mod,
    },
    { timeoutMs: 90000 },
  );
  return reply;
}

describe.skipIf(!reachable)("Annotation links", () => {
  registerEndToEndRunHooks();

  beforeAll(async () => {
    expect(
      await obRun(
        run.vaultId,
        async ({ app, zotlit, page }) => {
          await app.plugins.disablePlugin("zotlit");
          const s: LinkRecorder = (page.scratch.links = {
            native: window.open,
            passed: [],
            stopAnchor: (event) => {
              const anchor =
                event.target instanceof Element
                  ? event.target.closest('a[href^="zotero:"]')
                  : null;
              if (
                anchor?.closest(
                  '.workspace-leaf-content[data-type="zotero-annotation-view"]',
                )
              )
                event.preventDefault();
            },
          });
          window.addEventListener("click", s.stopAnchor, true);
          window.open = function (
            this: Window,
            ...args: Parameters<Window["open"]>
          ) {
            const [url, target] = args;
            if (String(url).startsWith("zotero:")) {
              s.passed.push({ url: String(url), target: target ?? null });
              return null;
            }
            return s.native.apply(this, args);
          };
          await app.plugins.enablePlugin("zotlit");
          const timeout = new Promise<string>((resolve) =>
            setTimeout(() => resolve("not indexed"), 20000),
          );
          return await Promise.race([
            zotlit.services.bridge
              .runPromise(zotlit.services.attachmentResolver.indexed)
              .then(() => "indexed"),
            timeout,
          ]);
        },
        undefined,
        { timeoutMs: 60000 },
      ),
      "the Attachment index is built with no lookup asking for it",
    ).toBe("indexed");
  }, 120000);

  afterAll(async () => {
    await obRun(run.vaultId, async ({ app, page }) => {
      const s = page.scratch.links;
      if (!s) return true;
      await app.plugins.disablePlugin("zotlit");
      window.removeEventListener("click", s.stopAnchor, true);
      window.open = s.native;
      delete page.scratch.links;
      await app.plugins.enablePlugin("zotlit");
      return true;
    });
  }, 120000);

  it("opens the reader on the Annotation a link names, clicked in Live Preview, in Reading view and in a Properties value", async () => {
    const live = durableLink(SECOND_PAGE.key, SECOND_PAGE.pageLabel);
    const liveLands = { page: 2, selected: [SECOND_PAGE.key] };

    const fromLive = await follow({
      note: noteWith(live),
      url: live,
      gesture: "live-preview",
      lands: liveLands,
    });

    expect(fromLive).toMatchObject({ reader: liveLands, passed: [] });

    const reading = durableLink(FIRST_PAGE.key, FIRST_PAGE.pageLabel);
    const readingLands = { page: 1, selected: [FIRST_PAGE.key] };

    const fromReading = await follow({
      note: noteWith(reading),
      url: reading,
      gesture: "reading",
      lands: readingLands,
    });

    expect(fromReading).toMatchObject({ reader: readingLands, passed: [] });

    const property = durableLink(
      ALSO_FIRST_PAGE.key,
      ALSO_FIRST_PAGE.pageLabel,
    );
    const propertyLands = { page: 1, selected: [ALSO_FIRST_PAGE.key] };

    const fromProperty = await follow({
      note: noteWith(
        durableLink(FIRST_PAGE.key, FIRST_PAGE.pageLabel),
        `---\nsource: "${property}"\n---\n`,
      ),
      url: property,
      gesture: "properties",
      lands: propertyLands,
    });

    expect(fromProperty).toMatchObject({ reader: propertyLands, passed: [] });
  }, 360000);

  it("lands on the page alone for an Annotation Zotero no longer has", async () => {
    const url = durableLink("ZZZZZZZ2", SECOND_PAGE.pageLabel);
    const lands = { page: 2, selected: [] };

    const outcome = await follow({
      note: noteWith(url),
      url,
      gesture: "reading",
      lands,
    });

    expect(outcome).toEqual({
      drawn: true,
      reader: lands,
      passed: [],
      notices: [],
    });
  }, 120000);

  it("inserts an Annotation with its durable link, which lands when clicked", async () => {
    const url = durableLink(FIRST_PAGE.key, FIRST_PAGE.pageLabel);
    const lands = { page: 1, selected: [FIRST_PAGE.key] };

    const inserted = await insertFromCard(FIRST_PAGE.key);

    expect(inserted).toContain(`Page [${FIRST_PAGE.pageLabel}](${url})`);
    expect(inserted).toContain(`${FIRST_PAGE.text} ${citationOf(FIRST_PAGE)}`);
    expect(inserted).not.toContain("file://");
    expect(inserted).not.toContain("zt-annotation=");

    const outcome = await follow({
      note: inserted,
      url,
      gesture: "reading",
      lands,
    });

    expect(outcome).toMatchObject({ reader: lands, passed: [] });
  }, 120000);

  it.skipIf(!annotationSuggesterEnabled)(
    "searches annotations from the cursor and inserts the chosen one, with no space before a trigger typed right after a word",
    async () => {
      const url = durableLink(FIRST_PAGE.key, FIRST_PAGE.pageLabel);
      // The Fixture library has two copies of this paper with the same highlight, so the query names one copy.
      const typed = `[>MESSAGE tag:visualization color:blue paper:${annotationItem.citationKey}`;

      const outcome = await searchAndInsert(typed, FIRST_PAGE.text!);

      expect(outcome.citationOpen).toBe(false);
      expect(outcome.rows).toEqual([
        expect.stringContaining(
          `${run.m.annot_view_page({ page: FIRST_PAGE.pageLabel })} · ${annotationItem.title}`,
        ),
      ]);
      expect(outcome.rows[0]).toContain(FIRST_PAGE.text!);
      expect(outcome.text).toContain(FIRST_PAGE.text!);
      expect(outcome.text).toContain(`Page [${FIRST_PAGE.pageLabel}](${url})`);
      expect(outcome.text).toContain(
        `${FIRST_PAGE.text} ${citationOf(FIRST_PAGE)}`,
      );
      expect(outcome.text).not.toContain("[>");
      expect(outcome.use).toBe("cited");

      const afterWord = await searchAndInsert(typed, FIRST_PAGE.text!, {
        line: "As argued",
        ch: 9,
        inline: true,
        typeOn: "next",
      });

      expect(afterWord.text).toBe(
        `# Draft\n\nAs argued${inlineOf(FIRST_PAGE)} next`,
      );
    },
    240000,
  );

  it("places a one-line Annotation from its card right after a word, typing on", async () => {
    const text = await insertFromCard(FIRST_PAGE.key, {
      line: "As argued",
      ch: 9,
      inline: true,
      typeOn: "next",
    });

    expect(text).toBe(`# Draft\n\nAs argued ${inlineOf(FIRST_PAGE)} next`);
  }, 120000);

  it("opens the reader on the Annotation from its card's page chip", async () => {
    const url = durableLink(SECOND_PAGE.key, SECOND_PAGE.pageLabel);
    const lands = { page: 2, selected: [SECOND_PAGE.key] };

    const outcome = await follow({ note: "", url, gesture: "chip", lands });

    expect(outcome).toMatchObject({ reader: lands, passed: [] });
  }, 120000);

  it("hands a card's page chip to Zotero while the reader's open-file-links setting is off", async () => {
    const url = durableLink(FIRST_PAGE.key, FIRST_PAGE.pageLabel);

    const outcome = await follow({
      note: "",
      url,
      gesture: "chip",
      captureOff: true,
    });

    expect(outcome).toMatchObject({
      reader: null,
      passed: [objectContaining({ url })],
    });
  }, 120000);

  it("hands a card's page chip to Zotero while annotation links are set to open in Zotero", async () => {
    const url = durableLink(FIRST_PAGE.key, FIRST_PAGE.pageLabel);

    const outcome = await follow({
      note: "",
      url,
      gesture: "chip",
      linkSettings: { "reader.open-annotation-links": false },
    });

    expect(outcome).toMatchObject({
      reader: null,
      passed: [objectContaining({ url })],
    });
  }, 120000);

  it("opens the reader on the Annotation of the second Attachment of a shared PDF", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await reindexed("unresolved");
    });
    cleanup.use(
      addSharedFileAttachment(e2eFixture.databasePath, FIRST_PAGE.key),
    );
    expect(await reindexed("resolved")).toBe(annotationAttachment.key);
    const url = durableLink(SHARED.annotationKey, FIRST_PAGE.pageLabel, {
      attachmentKey: SHARED.attachmentKey,
    });
    const lands = { page: 1, selected: [SHARED.annotationKey] };

    const outcome = await follow({
      note: noteWith(url),
      url,
      gesture: "reading",
      lands,
      bound: SHARED.attachmentKey,
      reads: true,
    });

    expect(outcome).toMatchObject({ reader: lands, passed: [] });
    expect(outcome.reads).toEqual([SHARED.attachmentKey]);
  }, 180000);

  it("rebinds a tab ZotLit found open to the other Attachment an open names and keeps it after a reload, and the Annotation View follows each of two tabs on the shared PDF", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await reindexed("unresolved");
    });
    cleanup.use(
      addSharedFileAttachment(e2eFixture.databasePath, FIRST_PAGE.key),
    );
    expect(await reindexed("resolved")).toBe(annotationAttachment.key);

    const outcome = await sharedTabs();

    expect(outcome.reads.at(0)).toBe(annotationAttachment.key);
    expect(outcome.reads.at(-1)).toBe(SHARED.attachmentKey);
    expect(outcome).toMatchObject({
      restored: SHARED.attachmentKey,
      besideRestored: [SHARED.annotationKey],
      besideSecond: [...annotationKeys].sort(),
      passed: [],
    });
  }, 180000);

  it("still lands an Attachment File Link that carries an Annotation Anchor", async () => {
    const url = `${FILE_URL}#page=2&zt-annotation=${SECOND_PAGE.key}`;
    const lands = { page: 2, selected: [SECOND_PAGE.key] };

    const outcome = await follow({
      note: noteWith(url),
      url,
      gesture: "reading",
      lands,
    });

    expect(outcome).toMatchObject({ reader: lands, passed: [] });
  }, 120000);

  it("shows a notice and hands no link to Zotero for a PDF this computer does not hold", async () => {
    const url = durableLink("ZZZZZZZ2", "1", {
      attachmentKey: MISSING_PDF.key,
    });

    const outcome = await follow({
      note: noteWith(url),
      url,
      gesture: "reading",
    });

    expect(outcome).toEqual({
      drawn: false,
      reader: null,
      passed: [],
      notices: [expect.any(String)],
    });
  }, 120000);

  describe("hands the click to Zotero", () => {
    it("while the reader's open-file-links setting is off", async () => {
      const url = durableLink(FIRST_PAGE.key, FIRST_PAGE.pageLabel);

      const outcome = await follow({
        note: noteWith(url),
        url,
        gesture: "reading",
        captureOff: true,
      });

      expect(outcome).toMatchObject({
        reader: null,
        passed: [objectContaining({ url })],
      });
    }, 120000);

    it("while annotation links are set to open in Zotero", async () => {
      const url = durableLink(FIRST_PAGE.key, FIRST_PAGE.pageLabel);

      const outcome = await follow({
        note: noteWith(url),
        url,
        gesture: "reading",
        linkSettings: { "reader.open-annotation-links": false },
      });

      expect(outcome).toMatchObject({
        reader: null,
        passed: [objectContaining({ url })],
      });
    }, 120000);
  });

  describe("shows the Annotation a hovered link names", () => {
    it("with its text, page label and colour in Reading view", async () => {
      const outcome = await hover({
        url: durableLink(FIRST_PAGE.key, FIRST_PAGE.pageLabel),
        gesture: "reading",
      });

      expect(outcome).toMatchObject({
        popover: true,
        color: FIRST_PAGE.color,
        image: false,
      });
      expect(outcome.text).toContain(FIRST_PAGE.text);
      expect(outcome.text).toContain(
        run.m.annot_view_page({ page: FIRST_PAGE.pageLabel }),
      );
    }, 120000);

    it("without an Excerpt Image that does not decode", async () => {
      const outcome = await hover({
        url: durableLink(SECOND_PAGE.key, SECOND_PAGE.pageLabel),
        gesture: "reading",
        breaksImage: true,
      });

      expect(outcome).toMatchObject({ popover: true, image: false });
    }, 120000);

    it("with its comment", async () => {
      const outcome = await hover({
        url: durableLink(COMMENTED.key, COMMENTED.pageLabel),
        gesture: "reading",
      });

      expect(outcome.text).toContain(COMMENTED.comment);
    }, 120000);

    it("as the popover under Page Preview, with Mod held", async () => {
      const outcome = await hover({
        url: durableLink(FIRST_PAGE.key, FIRST_PAGE.pageLabel),
        gesture: "reading",
        hoverAction: "page-preview",
        mod: true,
      });

      expect(outcome.text).toContain(FIRST_PAGE.text);
    }, 120000);

    it("in one place in Source mode while the pointer crosses from the text to the URL", async () => {
      const outcome = await hover({
        url: durableLink(FIRST_PAGE.key, FIRST_PAGE.pageLabel),
        gesture: "source",
        mod: true,
        crossToUrl: true,
      });

      expect(outcome.text).toContain(FIRST_PAGE.text);
      expect(outcome.crossed).toEqual({
        same: true,
        moved: false,
        text: outcome.text,
      });
    }, 120000);

    it("while annotation links are set to open in Zotero", async () => {
      const outcome = await hover({
        url: durableLink(FIRST_PAGE.key, FIRST_PAGE.pageLabel),
        gesture: "live-preview",
        linkSettings: { "reader.open-annotation-links": false },
      });

      expect(outcome.text).toContain(FIRST_PAGE.text);
    }, 120000);

    it.each([
      ["an Annotation Zotero no longer has", durableLink("ZZZZZZZ2", "1")],
      [
        "an Attachment Zotero does not know",
        durableLink(FIRST_PAGE.key, "1", { attachmentKey: "ZZZZZZZ3" }),
      ],
    ])(
      "as unavailable for %s",
      async (_, url) => {
        const outcome = await hover({ url, gesture: "live-preview" });

        expect(outcome.popover).toBe(true);
        expect(outcome.text).toContain(run.m.annotation_popover_unavailable());
      },
      120000,
    );
  });
});
