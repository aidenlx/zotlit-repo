import type { ProbeData } from "#fixtures/reader-probe-plugin/main.ts";
import type ReaderProbePlugin from "#fixtures/reader-probe-plugin/main.ts";
import { join } from "node:path";
import type { WorkspaceSidedock } from "obsidian";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { regex } from "@zotlit/config/regex";
import { columnPaper } from "@zotlit/pdf-reader/test/pdf";
import { PACKS } from "@zotlit/plugin-services/core/managed-binary/resource-pack.ts";
import { discardFixture, getFixtureLayout } from "@zotlit/scripts/fixture";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";

import { prepareRunWindow } from "./background-throttling.ts";
import { obRun, obRunUntil } from "./obsidian-cli.ts";
import type { TabGroup } from "./page-host.ts";
import type {
  FileExplorerView,
  PagePdfReaderView,
} from "./page-notes-types.ts";
import { raiseWindow } from "./reader-gestures.ts";
import { READER_VIEW_TYPE } from "./reader-handle.ts";
import {
  installReaderProbe,
  PROBE_ID,
  PROBE_LAYER,
  removeReaderProbe,
  writeProbeData,
} from "./reader-probe.ts";
import {
  packSize,
  pressPackNotice,
  standInPackInstall,
  uninstallPack,
} from "./resource-pack.ts";
import { registerRunVaultGuard } from "./run-vault-guard.ts";
import {
  clearVault,
  e2eVaultDir,
  installPlugins,
  isObsidianReachable,
  vaultScript,
} from "./vault-script.ts";
import * as walk from "./walk/walk.ts";
import { reloadWindow } from "./window-reload.ts";

const workspaceRoot = await getWorkspaceRoot(import.meta.dirname);
const fixture = getFixtureLayout(
  join(workspaceRoot, ".scratch", "e2e-reader-fixture"),
);
const vaultPath = e2eVaultDir(workspaceRoot, "reader-vault");
const runVaultScript = vaultScript(workspaceRoot, fixture.root);
const reachable = await isObsidianReachable(workspaceRoot);
const READER_ID = "zotlit-reader";
const SOURCE_VIEW_TYPE = `${READER_VIEW_TYPE}-source`;
const CHROME_PDF = "attachments/pdf-reader/chrome.pdf";
const PDF_PATH = "attachments/excerpt-acceptance/excerpt-rendering.pdf";
const EMBEDS_NOTE = "pdf-reader-embeds.md";
const EMBEDS_CANVAS = "pdf-reader-embeds.canvas";
const SELECTION_NOTE = "pdf-reader-selection-links.md";
const SAKIMA_PATH = "attachments/selection-links/sakimas-song.pdf";
const ROUGIER_PATH = "attachments/rougier-2014.pdf";
const MOCK_FORM_PATH = "attachments/selection-links/mock-form.pdf";
const OBSIDIAN_SELECTIONS = [
  {
    path: SAKIMA_PATH,
    subpath: "#page=5&selection=6,9,6,40",
    text: "Sakima was left with his little",
  },
  {
    path: SAKIMA_PATH,
    subpath: "#page=5&selection=2,18,4,14",
    text: "They left home early in the morning",
  },
  {
    path: ROUGIER_PATH,
    subpath: "#page=1&selection=35,0,48,7",
    text: "Scientific visualization is classically defined as the process",
  },
  {
    path: ROUGIER_PATH,
    subpath: "#page=1&selection=140,0,140,26",
    text: "Rule 1: Know Your Audience",
  },
  {
    path: MOCK_FORM_PATH,
    subpath: "#page=1&selection=31,0,38,1",
    text: "示示例文字用于复现表单对象示例文字用于复现示示例文字示",
  },
];
const READER_SELECTIONS = [
  {
    path: SAKIMA_PATH,
    pageIndex: 4,
    text: "They left home early in the morning",
  },
  {
    path: ROUGIER_PATH,
    pageIndex: 0,
    text: "Scientific visualization is classically defined as the process",
  },
  {
    path: ROUGIER_PATH,
    pageIndex: 6,
    text: "3-D support",
  },
];
const PAST_THE_PAGE = {
  path: SAKIMA_PATH,
  subpath: "#page=5&selection=9999,0,9999,4",
  pageIndex: 4,
};
const near = (shown: { pageIndex: number; x: number; y: number }) => ({
  pageIndex: shown.pageIndex,
  x: expect.closeTo(shown.x, -1) as number,
  y: expect.closeTo(shown.y, -1) as number,
});

const squeeze = (text: string) => text.replaceAll(/\s+/g, "");
interface Registries {
  readonly viewRegistry: { typeByExtension: Record<string, string> };
  readonly embedRegistry: { embedByExtension: Record<string, unknown> };
}

describe.skipIf(!reachable)("ZotLit Reader alone", () => {
  let vaultId = "";
  registerRunVaultGuard(() => vaultId, { leftovers: false });

  beforeAll(async () => {
    await clearVault(runVaultScript, vaultPath);
    const plugins = await installPlugins(workspaceRoot, vaultPath, READER_ID);
    const created = await runVaultScript(["open", vaultPath, plugins]);
    vaultId = created.stdout.trim().split("\n")[0]!.trim();
    await prepareRunWindow(vaultId);
  }, 300_000);

  afterAll(async () => {
    await runVaultScript(["remove", vaultPath, "--purge"]);
    await discardFixture(fixture);
  }, 120_000);

  it("starts no reader without the Reader Pack, and opens a PDF after the one button of its notice (R-0)", async () => {
    const m = await import("@zotlit/plugin-messages/messages.ts");
    await using _install = await standInPackInstall(vaultId, "reader");
    const readerRuns = (expected: boolean) =>
      obRunUntil(
        vaultId,
        ({ app }, { type }) => type in app.viewRegistry.viewByType,
        { type: READER_VIEW_TYPE },
        {
          ready: (value) => value === expected,
          what: `the Reader to ${expected ? "start" : "stop"}`,
        },
      );
    await uninstallPack(vaultId, "reader");
    await readerRuns(false);
    await pressPackNotice(vaultId, {
      text: m.settings_resource_pack_status_absent({
        pack: PACKS.reader.name,
        size: packSize("reader"),
      }),
      button: m.settings_resource_pack_install(),
    });
    await readerRuns(true);
    const opened = await obRun(
      vaultId,
      async ({ app, page }, { path }) => {
        const leaf = app.workspace.getLeaf("tab");
        try {
          await leaf.setViewState({
            type: "zotlit-pdf",
            state: { file: path },
            active: true,
          });
          const view = leaf.view as PagePdfReaderView;
          const reader = await page.until("the reader", () => view.reader);
          await reader.whenReady();
          await reader.whenRendered(0);
          return {
            pageCount: reader.state.get().pageCount,
            text:
              (reader.pageAt(0)?.textLayer?.querySelectorAll("span").length ??
                0) > 0,
          };
        } finally {
          leaf.detach();
        }
      },
      { path: CHROME_PDF },
      { timeoutMs: 60_000 },
    );
    expect(opened).toEqual({ pageCount: 3, text: true });
  });

  it("starts with no ZotLit and no error, and opens a PDF from the file explorer with text, page labels and zoom (R-1)", async () => {
    const opened = await obRun(
      vaultId,
      async ({ app, page }, { id, path }) => {
        await using cleanup = new AsyncDisposableStack();
        const errors: string[] = [];
        const originalError = console.error;
        cleanup.defer(() => {
          console.error = originalError;
        });
        console.error = (...args: unknown[]) => {
          errors.push(
            args
              .map((value) =>
                value instanceof Error ? value.message : String(value),
              )
              .join(" "),
          );
          originalError(...args);
        };
        cleanup.defer(() => {
          for (const leaf of app.workspace.getLeavesOfType("zotlit-pdf"))
            leaf.detach();
        });
        const servicesOf = () => {
          try {
            return !!app.plugins.plugins[id]?.services;
          } catch {
            return false;
          }
        };
        const firstStart = servicesOf();
        await app.plugins.disablePlugin(id);
        await app.plugins.enablePlugin(id);
        await page.until("ZotLit Reader to start", servicesOf, 20_000);
        const started = {
          firstStart,
          loaded: Object.keys(app.plugins.plugins).sort(),
          zotlitInstalled: "zotlit" in app.plugins.manifests,
          pdfOpensIn: app.viewRegistry.typeByExtension.pdf ?? null,
        };

        const explorer = app.workspace.getLeavesOfType(
          "file-explorer",
        )[0] as import("obsidian").WorkspaceLeaf & { view: FileExplorerView };
        app.workspace.leftSplit.expand();
        await app.workspace.revealLeaf(explorer);
        explorer.view.revealInFolder(app.vault.getFileByPath(path)!);
        const row = await page.until(
          "the PDF's file explorer row",
          () => explorer.view.fileItems[path]?.selfEl,
        );
        row.scrollIntoView({ block: "center", behavior: "instant" });
        await page.stands(row, "the PDF's file explorer row");
        page.press(row, "the PDF's file explorer row");
        const view = await page.until(
          "the PDF in a view",
          () =>
            app.workspace
              .getLeavesOfType("zotlit-pdf")
              .map((leaf) => leaf.view as PagePdfReaderView)
              .find((candidate) => candidate.file?.path === path),
          10_000,
        );
        const reader = await page.until("the reader", () => view.reader);
        await reader.whenReady();
        await reader.whenRendered(0);
        await reader.settled();
        const textSpans = () =>
          reader.pageAt(0)?.textLayer?.querySelectorAll("span").length ?? 0;
        const shown = {
          viewType: view.getViewType(),
          pageIndex: reader.state.get().pageIndex,
          text: textSpans() > 0,
          label: reader.state.get().pageLabel,
          count: reader.state.get().pageCount,
        };

        const part = (name: string) =>
          document.querySelector<HTMLElement>(`[data-zpr-part="${name}"]`);
        const before = reader.state.get().scale;
        const repainted = new Promise<void>((resolve) => {
          const off = reader.on("page-rendered", ({ page: drawn }) => {
            if (drawn.pageIndex !== 0) return;
            off();
            resolve();
          });
        });
        page.press(part("display"), "the Display button");
        page.press(
          await page.until("the Display panel", () => part("zoom-in")),
          "Zoom in",
        );
        await repainted;
        await reader.settled();
        const zoomed = {
          grew: reader.state.get().scale > before,
          text: textSpans() > 0,
        };
        return { started, shown, zoomed, errors };
      },
      { id: READER_ID, path: CHROME_PDF },
      { timeoutMs: 60_000 },
    );
    expect(opened).toEqual({
      started: {
        firstStart: true,
        loaded: ["hot-reload", READER_ID],
        zotlitInstalled: false,
        pdfOpensIn: "zotlit-pdf",
      },
      shown: {
        viewType: "zotlit-pdf",
        pageIndex: 0,
        text: true,
        label: "i",
        count: 3,
      },
      zoomed: { grew: true, text: true },
      errors: [],
    });
  });

  it("highlights the text of a #selection= link made in Obsidian's own PDF view, as that view does, and copies a link to a selection that Obsidian's view highlights the same way (R-2)", async () => {
    const shown = await obRun(
      vaultId,
      async ({ app, page }, { note, links, past }) => {
        await using cleanup = new AsyncDisposableStack();
        cleanup.defer(() => page.reader.setTakeover(true));
        await page.reader.setTakeover(false);
        const written = await app.vault.cachedRead(
          app.vault.getFileByPath(note)!,
        );
        const openInReader = async (
          file: import("obsidian").TFile,
          subpath: string,
        ) => {
          const known = new Set(page.reader.views());
          await page.reader.open(file, { subpath, pane: "tab" });
          const view = await page.until(
            "the PDF in a reader view",
            () =>
              page.reader
                .views()
                .find(
                  (candidate): candidate is PagePdfReaderView =>
                    !known.has(candidate) && candidate.file === file,
                ) ?? null,
          );
          cleanup.adopt(view.leaf, (tab) => tab.detach());
          const reader = await page.until("the reader", () => view.reader);
          await reader.whenReady();
          await reader.settled();
          return reader;
        };
        const results = [];
        for (const { path, subpath } of links) {
          const file = app.vault.getFileByPath(path)!;
          const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (tab) =>
            tab.detach(),
          );
          await leaf.openFile(file, { eState: { subpath } });
          const obsidian = await page.until(
            `Obsidian's highlight of ${path}${subpath}`,
            () => {
              const marks = [
                ...leaf.view.containerEl.querySelectorAll(
                  ".textLayer .mod-focused",
                ),
              ];
              return marks.length > 0
                ? marks.map((mark) => mark.textContent).join("")
                : null;
            },
            20000,
          );
          const reader = await openInReader(file, subpath);
          const marks = [
            ...reader.container.querySelectorAll('[data-zpr-highlight="text"]'),
          ];
          results.push({
            onPage: written.includes(`[[${path}${subpath}\\|`),
            obsidianView: leaf.view.getViewType(),
            obsidian,
            reader: marks.map((mark) => mark.textContent).join(""),
          });
        }
        const reader = await openInReader(
          app.vault.getFileByPath(past.path)!,
          past.subpath,
        );
        return {
          results,
          past: {
            onPage: written.includes(`[[${past.path}${past.subpath}\\|`),
            pageIndex: reader.state.get().pageIndex,
            marks: reader.container.querySelectorAll(
              '[data-zpr-highlight="text"]',
            ).length,
          },
        };
      },
      { note: SELECTION_NOTE, links: OBSIDIAN_SELECTIONS, past: PAST_THE_PAGE },
      { timeoutMs: 120_000 },
    );
    expect({
      ...shown,
      results: shown.results.map((result) => ({
        ...result,
        obsidian: squeeze(result.obsidian),
        reader: squeeze(result.reader),
      })),
    }).toEqual({
      results: OBSIDIAN_SELECTIONS.map(({ text }) => ({
        onPage: true,
        obsidianView: "pdf",
        obsidian: squeeze(text),
        reader: squeeze(text),
      })),
      past: { onPage: true, pageIndex: PAST_THE_PAGE.pageIndex, marks: 0 },
    });
    const copied = await obRun(
      vaultId,
      async ({ app, page }, { selections }) => {
        await using cleanup = new AsyncDisposableStack();
        for (const side of [
          app.workspace.leftSplit,
          app.workspace.rightSplit,
        ]) {
          if (side.collapsed) continue;
          side.collapse();
          cleanup.defer(() => side.expand());
        }
        cleanup.defer(() => page.reader.setTakeover(true));
        await page.reader.setTakeover(false);
        const results = [];
        for (const { path, pageIndex, wanted } of selections) {
          const file = app.vault.getFileByPath(path)!;
          const known = new Set(page.reader.views());
          await page.reader.open(file, {
            subpath: `#page=${pageIndex + 1}`,
            pane: "tab",
          });
          const view = await page.until(
            "the PDF in a reader view",
            () =>
              page.reader
                .views()
                .find(
                  (candidate): candidate is PagePdfReaderView =>
                    !known.has(candidate) && candidate.file === file,
                ) ?? null,
          );
          cleanup.adopt(view.leaf, (tab) => tab.detach());
          const reader = await page.until("the reader", () => view.reader);
          await reader.whenReady();
          await reader.whenRendered(pageIndex);
          await reader.settled();
          const layer = reader.pageAt(pageIndex)!.textLayer!;
          const chars: [Text, number][] = [];
          const walker = layer.ownerDocument.createTreeWalker(
            layer,
            NodeFilter.SHOW_TEXT,
          );
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const value = node.textContent ?? "";
            for (let at = 0; at < value.length; at++) {
              if (!/\s/.test(value[at]!)) chars.push([node as Text, at]);
            }
          }
          const start = chars
            .map(([node, at]) => node.data[at])
            .join("")
            .indexOf(wanted);
          const [startNode, startAt] = chars[start]!;
          const [endNode, endAt] = chars[start + wanted.length - 1]!;
          const range = layer.ownerDocument.createRange();
          range.setStart(startNode, startAt);
          range.setEnd(endNode, endAt + 1);
          const selection = layer.ownerDocument.getSelection()!;
          cleanup.defer(() => {
            selection.removeAllRanges();
            layer.ownerDocument.body.dispatchEvent(
              new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
            );
          });
          selection.removeAllRanges();
          selection.addRange(range);
          const selected = selection.toString();
          const span = startNode.parentElement!;
          const box = span.getBoundingClientRect();
          const link = await page.until(
            "a copied link with the MD5 of the file",
            async () => {
              const menu = await page.menu(
                "the text menu",
                () =>
                  span.dispatchEvent(
                    new MouseEvent("contextmenu", {
                      bubbles: true,
                      cancelable: true,
                      clientX: box.left + 1,
                      clientY: box.top + box.height / 2,
                      button: 2,
                    }),
                  ),
                20000,
              );
              await navigator.clipboard.writeText("");
              menu.press("Copy link to selection");
              const copied = await page.until("the copied link", () =>
                navigator.clipboard.readText(),
              );
              return copied.includes("&md5=") ? copied : null;
            },
            20000,
          );
          selection.removeAllRanges();
          const subpath = link.slice(
            link.indexOf("#"),
            link.includes("|") ? link.indexOf("|") : link.indexOf("]]"),
          );
          await reader.navigate({
            pageIndex: pageIndex === 0 ? 1 : pageIndex - 1,
          });
          await reader.navigate(subpath);
          await reader.settled();
          const term = reader.container
            .querySelector('[data-zpr-highlight="term"]')
            ?.getBoundingClientRect();
          const pane = reader.container.getBoundingClientRect();
          const inView =
            term && term.top >= pane.top && term.bottom <= pane.bottom;
          const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (tab) =>
            tab.detach(),
          );
          await leaf.openFile(file, { eState: { subpath } });
          const obsidian = await page.until(
            `Obsidian's highlight of ${path}${subpath}`,
            () => {
              const marks = [
                ...leaf.view.containerEl.querySelectorAll(
                  ".textLayer .mod-focused",
                ),
              ];
              return marks.length > 0
                ? marks.map((mark) => mark.textContent).join("")
                : null;
            },
            20000,
          );
          results.push({
            selected,
            inView,
            linked:
              subpath.startsWith(`#page=${pageIndex + 1}&exact=`) &&
              /&md5=[\da-f]{8}&selection=[\d,]+$/u.test(subpath),
            obsidian,
          });
        }
        return results;
      },
      {
        selections: READER_SELECTIONS.map(({ path, pageIndex, text }) => ({
          path,
          pageIndex,
          wanted: squeeze(text),
        })),
      },
      { timeoutMs: 120_000 },
    );
    expect(
      copied.map((result) => ({
        ...result,
        selected: squeeze(result.selected),
        obsidian: squeeze(result.obsidian),
      })),
    ).toEqual(
      READER_SELECTIONS.map(({ text }) => ({
        selected: squeeze(text),
        inView: true,
        linked: true,
        obsidian: squeeze(text),
      })),
    );
  });

  it("opens PDFs, embeds, hover previews and canvas cards in the reader with the takeover on by default (R-3)", async () => {
    const taken = await obRun(
      vaultId,
      async ({ app, page }, { path, note, canvasFile }) => {
        await using cleanup = new AsyncDisposableStack();
        const registries = app as typeof app & Registries;
        const opened = cleanup.adopt(app.workspace.getLeaf("tab"), (tab) =>
          tab.detach(),
        );
        await opened.openFile(app.vault.getFileByPath(path)!);
        await page.until("the opened PDF's reader", () =>
          page.reader.readerOf(opened.view),
        );
        const explorer = {
          mapped: registries.viewRegistry.typeByExtension.pdf ?? null,
          opened: opened.view.getViewType(),
        };

        const noteLeaf = cleanup.adopt(app.workspace.getLeaf("tab"), (tab) =>
          tab.detach(),
        );
        await noteLeaf.setViewState({
          type: "markdown",
          state: { file: note, mode: "preview" },
          active: true,
        });
        const root = noteLeaf.view.containerEl;
        const preview = root.querySelector<HTMLElement>(
          ".markdown-preview-view",
        )!;
        const scrolledTo = <T>(what: string, find: () => T | null) =>
          page.until(
            what,
            () => {
              const found = find();
              if (!found) preview.scrollTop += preview.clientHeight / 2;
              return found;
            },
            10000,
          );
        const shown = async (src: string) => {
          const embed = await scrolledTo(`the embed ${src}`, () =>
            root.querySelector<HTMLElement>(
              `.internal-embed.pdf-embed[src="${src}"]:has(.zpr-root[data-zpr-kind="embed"])`,
            ),
          );
          embed.scrollIntoView({ block: "start", behavior: "instant" });
          await page.until(
            `the text of ${src}`,
            () => embed.querySelector(".textLayer span"),
            10000,
          );
          return embed;
        };
        const first = await shown("excerpt-rendering.pdf");
        const second = await shown("excerpt-rendering.pdf#page=2");
        await shown("excerpt-rendering.pdf#height=300");
        const scrolledToPage2 = await page.until(
          "the #page=2 embed to scroll to page 2",
          () =>
            second.querySelector<HTMLElement>('[data-zpr-part="scroller"]')!
              .scrollTop > 0,
        );
        first.scrollIntoView({ block: "start", behavior: "instant" });
        const tabs = new Set(app.workspace.getLeavesOfType("zotlit-pdf"));
        const embedMenu = await page.menu("the embed's More options", () =>
          page.press(
            first.querySelector<HTMLElement>('[data-zpr-part="more"]'),
            "the embed's More options",
          ),
        );
        const linkMenu = await page.menu("the link options of the embed", () =>
          embedMenu.press("Link options"),
        );
        linkMenu.press("Open in new tab");
        const fromMenu = await page.until("the PDF opened from the embed", () =>
          app.workspace
            .getLeavesOfType("zotlit-pdf")
            .find(
              (leaf) =>
                !tabs.has(leaf) &&
                (leaf.view as import("obsidian").FileView).file?.path === path,
            ),
        );
        const embeds = {
          interactive:
            first.querySelector(".zpr-root.interactive-child") !== null,
          scrolledToPage2,
          openedFromMenu: fromMenu.view.getViewType(),
        };
        fromMenu.detach();
        app.workspace.setActiveLeaf(noteLeaf, { focus: true });

        const linktext = "excerpt-rendering.pdf#page=3";
        // Obsidian draws the note again when its tab is shown and restores the view's saved scroll, so a DOM scroll at this moment is lost and the link can leave the document.
        noteLeaf.setEphemeralState({
          scroll: app.metadataCache
            .getCache(note)!
            .links!.find((found) => found.link === linktext)!.position.start
            .line,
        });
        const { renderer } = (
          noteLeaf.view as import("obsidian").MarkdownView & {
            previewMode: {
              renderer: { rendered: unknown[] | null; renderedWidth: number };
            };
          }
        ).previewMode;
        const link = await page.until(
          "the link to page 3 in the drawn note",
          () =>
            renderer.rendered === null &&
            renderer.renderedWidth === preview.offsetWidth &&
            preview.querySelector<HTMLElement>(
              `.internal-link[data-href="${linktext}"]`,
            ),
          10000,
        );
        const box = link.getBoundingClientRect();
        cleanup.defer(() => {
          (
            noteLeaf.view as { hoverPopover?: { hide(): void } | null }
          ).hoverPopover?.hide();
        });
        app.workspace.trigger("hover-link", {
          event: new MouseEvent("mouseover", {
            clientX: box.left + 2,
            clientY: box.top + 2,
            ctrlKey: true,
            metaKey: true,
          }),
          source: "preview",
          hoverParent: noteLeaf.view,
          targetEl: link,
          linktext,
          sourcePath: note,
        });
        const popover = await page
          .until(
            "the hover preview's reader",
            () =>
              root.doc.querySelector<HTMLElement>(
                '.hover-popover .zpr-root[data-zpr-kind="hover"]',
              ),
            10000,
          )
          .catch((cause: unknown) => {
            type Part = Record<string, unknown> & {
              _children?: Part[];
              reader?: PagePdfReaderView["reader"];
            };
            const owner =
              (noteLeaf.view as { hoverPopover?: Part | null }).hoverPopover ??
              null;
            const readers: unknown[] = [];
            const parts = owner ? [owner] : [];
            for (const part of parts) {
              if (part.reader) {
                const { status, failure } = part.reader.state.get();
                readers.push({
                  kind: part.reader.root.dataset.zprKind,
                  connected: part.reader.root.isConnected,
                  status,
                  failure,
                });
              }
              parts.push(...(part._children ?? []));
            }
            const docs = [...new Set([document, root.doc])];
            const state = {
              linkConnected: link.isConnected,
              linkInPreview: preview.contains(link),
              hoverPopover: owner
                ? {
                    fields: Object.fromEntries(
                      Object.entries(owner).filter(
                        ([, value]) =>
                          value === null ||
                          ["string", "number", "boolean"].includes(
                            typeof value,
                          ),
                      ),
                    ),
                    targetIsLink: owner.targetEl === link,
                    hoverElConnected:
                      (owner.hoverEl as HTMLElement | undefined)?.isConnected ??
                      null,
                    readers,
                  }
                : null,
              pdfEmbed: typeof registries.embedRegistry.embedByExtension.pdf,
              popovers: docs.flatMap((doc) =>
                Array.from(doc.querySelectorAll(".hover-popover"), (el) => ({
                  document: doc === document ? "main" : "other",
                  className: el.className,
                  children: el.childElementCount,
                  roots: Array.from(
                    el.querySelectorAll<HTMLElement>(".zpr-root"),
                    (zpr) => ({
                      kind: zpr.dataset.zprKind,
                      children: zpr.childElementCount,
                    }),
                  ),
                  errors: Array.from(
                    el.querySelectorAll(
                      '.zpr-static-message, [data-zpr-part="error"]',
                    ),
                    (error) => error.textContent.slice(0, 200),
                  ),
                  html: el.outerHTML.slice(0, 400),
                })),
              ),
            };
            throw new Error(
              `${cause instanceof Error ? cause.message : String(cause)}; ${JSON.stringify(state)}`,
              { cause },
            );
          });
        await page.until(
          "the hover preview's text",
          () => popover.querySelector(".textLayer span"),
          10000,
        );
        interface HoverPart {
          _children?: HoverPart[];
          reader?: PagePdfReaderView["reader"];
        }
        const hoverReader = await page.until(
          "the hover preview's reader state",
          () => {
            const parts: HoverPart[] = [
              (noteLeaf.view as { hoverPopover?: HoverPart | null })
                .hoverPopover ?? {},
            ];
            for (const part of parts) {
              if (part.reader?.root === popover) return part.reader;
              parts.push(...(part._children ?? []));
            }
            return null;
          },
        );
        await hoverReader.settled();
        const hover = { pageIndex: hoverReader.state.get().pageIndex };

        await noteLeaf.setViewState({
          type: "markdown",
          state: { file: note, mode: "source", source: false },
          active: true,
        });
        const editor = root.querySelector<HTMLElement>(".cm-scroller")!;
        const live = await page.until(
          "the Live Preview embed of #height=300",
          () => {
            const found = root.querySelector<HTMLElement>(
              '.markdown-source-view .pdf-embed.zpr-fit-height[src="excerpt-rendering.pdf#height=300"]',
            );
            if (!found) editor.scrollTop += editor.clientHeight / 2;
            return found;
          },
          10000,
        );
        const livePreview = {
          rendered: await page.until("the Live Preview embed's page", () =>
            live.querySelector(".zpr-root .page canvas") !== null ? true : null,
          ),
        };

        const element = cleanup.adopt(root.doc.body.createDiv(), (div) =>
          div.remove(),
        );
        const markdownView = noteLeaf.view as import("obsidian").MarkdownView;
        await (
          markdownView.previewMode
            .constructor as typeof import("obsidian").MarkdownPreviewView
        ).render(
          app,
          "![[excerpt-rendering.pdf#page=2]]",
          element,
          note,
          markdownView,
        );
        const image = await page.until(
          "the static page image",
          () => {
            const found =
              element.querySelector<HTMLImageElement>(".pdf-embed img");
            return found?.complete && found.naturalWidth > 0 ? found : null;
          },
          10000,
        );
        const printed = {
          wide: image.naturalWidth > 1000,
          reader: element.querySelector(".zpr-root") !== null,
        };

        const canvasLeaf = cleanup.adopt(app.workspace.getLeaf("tab"), (tab) =>
          tab.detach(),
        );
        await canvasLeaf.openFile(app.vault.getFileByPath(canvasFile)!);
        const card = await page.until(
          "the canvas card's reader",
          () =>
            canvasLeaf.view.containerEl.querySelector<HTMLElement>(
              '.canvas-node .zpr-root[data-zpr-kind="canvas"]',
            ),
          10000,
        );
        const span = await page.until(
          "the canvas card's text",
          () => card.querySelector<HTMLElement>(".textLayer span"),
          10000,
        );
        const container = card.closest<HTMLElement>(".canvas-node-container")!;
        let reached = 0;
        const count = () => {
          reached++;
        };
        container.addEventListener("pointerdown", count);
        cleanup.defer(() =>
          container.removeEventListener("pointerdown", count),
        );
        const pointerDown = (target: HTMLElement) =>
          target.dispatchEvent(
            new PointerEvent("pointerdown", {
              bubbles: true,
              isPrimary: true,
              button: 0,
              pointerType: "mouse",
            }),
          );
        pointerDown(span);
        const fromText = reached;
        pointerDown(
          card.querySelector<HTMLElement>('[data-zpr-part="scroller"]')!,
        );
        const canvas = { fromText, fromPage: reached - fromText };

        const farFile = "pdf-reader-embeds-far.canvas";
        const far = await app.vault.create(
          farFile,
          JSON.stringify({
            nodes: [-5000, 5000].map((x) => ({
              id: `far-${x}`,
              type: "text",
              text: "far",
              x,
              y: x * 0.6,
              width: 200,
              height: 100,
            })),
            edges: [],
          }),
        );
        cleanup.defer(() => app.vault.delete(far));
        const farLeaf = cleanup.adopt(app.workspace.getLeaf("tab"), (tab) =>
          tab.detach(),
        );
        await farLeaf.openFile(far);
        interface FarNode {
          getBBox(): unknown;
          contentEl?: HTMLElement;
        }
        interface FarCanvas {
          zoom: number;
          zoomBreakpoint: number;
          nodes: Map<string, FarNode>;
          zoomToBbox(box: unknown): void;
          createFileNode(options: {
            file: import("obsidian").TFile;
            subpath: string;
            pos: { x: number; y: number };
            size: { width: number; height: number };
            save: boolean;
            focus: boolean;
          }): FarNode;
        }
        const farCanvas = await page.until(
          "the far canvas zoomed out",
          () => {
            const found = (
              farLeaf.view as typeof farLeaf.view & { canvas?: FarCanvas }
            ).canvas;
            return found &&
              found.nodes.size === 2 &&
              found.zoom < found.zoomBreakpoint
              ? found
              : null;
          },
          10000,
        );
        const farNode = farCanvas.createFileNode({
          file: app.vault.getFileByPath(path)!,
          subpath: "#page=2",
          pos: { x: -240, y: -320 },
          size: { width: 480, height: 640 },
          save: false,
          focus: false,
        });
        const content = await page.until(
          "the far card's content",
          () => farNode.contentEl ?? null,
          10000,
        );
        const detached = !content.isConnected;
        farCanvas.zoomToBbox(farNode.getBBox());
        const farReader = await page.until(
          "the far card's reader",
          () =>
            content.isConnected
              ? content.querySelector<HTMLElement>(".zpr-root")
              : null,
          10000,
        );
        const farKind = { detached, kind: farReader.dataset.zprKind };
        return {
          explorer,
          embeds,
          hover,
          livePreview,
          printed,
          canvas,
          farKind,
        };
      },
      { path: PDF_PATH, note: EMBEDS_NOTE, canvasFile: EMBEDS_CANVAS },
      { timeoutMs: 60_000 },
    );
    expect(taken).toEqual({
      explorer: { mapped: "zotlit-pdf", opened: "zotlit-pdf" },
      embeds: {
        interactive: true,
        scrolledToPage2: true,
        openedFromMenu: "zotlit-pdf",
      },
      hover: { pageIndex: 2 },
      livePreview: { rendered: true },
      printed: { wide: true, reader: false },
      canvas: { fromText: 0, fromPage: 1 },
      farKind: { detached: true, kind: "canvas" },
    });
  });

  it("fits the whole page of an embed from its Display panel, and moves the open panel with its note into a pop-out window (R-3)", async () => {
    const moved = await obRun(
      vaultId,
      async ({ app, page }, { note }) => {
        await using cleanup = new AsyncDisposableStack();
        const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (tab) =>
          tab.detach(),
        );
        await leaf.setViewState({
          type: "markdown",
          state: { file: note, mode: "preview" },
          active: true,
        });
        const preview = leaf.view.containerEl.querySelector<HTMLElement>(
          ".markdown-preview-view",
        )!;
        const root = await page.until(
          "the first embed's reader",
          () => {
            const found = preview.querySelector<HTMLElement>(
              '.internal-embed.pdf-embed[src="excerpt-rendering.pdf"] .zpr-root[data-zpr-kind="embed"]',
            );
            if (!found) preview.scrollTop += preview.clientHeight / 2;
            return found;
          },
          10000,
        );
        root.scrollIntoView({ block: "center", behavior: "instant" });
        const before = await page.until(
          "the first embed's text",
          () => root.querySelector(".textLayer span"),
          10000,
        );
        const panelIn = (doc: Document) =>
          doc.querySelector<HTMLElement>('[data-zpr-part="display-panel"]');
        page.press(
          root.querySelector<HTMLElement>('[data-zpr-part="display"]'),
          "the Display button of the embed",
        );
        const panel = await page.until("the Display panel of the embed", () =>
          panelIn(document),
        );
        page.press(
          [...panel.querySelectorAll("button")].find(
            ({ textContent }) => textContent === "Whole page",
          ),
          "Whole page",
        );
        await page.until("the whole page of the embed", () => {
          const drawn = root.querySelector(".page")!.getBoundingClientRect();
          return drawn.height <= root.getBoundingClientRect().height;
        });
        app.workspace.moveLeafToPopout(leaf);
        const popout = await page.until(
          "the note in a pop-out window",
          () => {
            const { win } = leaf.view.containerEl;
            return win === window ? null : win;
          },
          10000,
        );
        await page.until(
          "the embed's text in the pop-out window",
          () => {
            const text = root.querySelector(".textLayer span");
            return text !== before && text;
          },
          10000,
        );
        await page.until("the Display panel in the pop-out window", () =>
          panelIn(popout.document),
        );
        return {
          sameRoot: root.isConnected && root.doc === popout.document,
          toPopout: root.win === popout,
          panelLeftBehind: panelIn(document) !== null,
        };
      },
      { note: EMBEDS_NOTE },
      { timeoutMs: 30_000 },
    );
    expect(moved).toEqual({
      sameRoot: true,
      toPopout: true,
      panelLeftBehind: false,
    });
  });

  it("turns the takeover off and on through its setting, and gives PDFs, embeds and hover previews back to Obsidian when the Reader is turned off with the takeover on (R-5)", async () => {
    const switched = await obRun(
      vaultId,
      async ({ app, page }, { id, path, note }) => {
        await using cleanup = new AsyncDisposableStack();
        const registries = app as typeof app & Registries;
        const readerCreator = registries.embedRegistry.embedByExtension.pdf;
        const file = app.vault.getFileByPath(path)!;
        const openedIn = async () => {
          const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (tab) =>
            tab.detach(),
          );
          await leaf.openFile(file);
          return leaf;
        };
        const embedOf = async () => {
          const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (tab) =>
            tab.detach(),
          );
          await leaf.setViewState({
            type: "markdown",
            state: { file: note, mode: "preview" },
            active: true,
          });
          const preview = leaf.view.containerEl.querySelector<HTMLElement>(
            ".markdown-preview-view",
          )!;
          const embed = await page.until(
            "the first embed, drawn",
            () => {
              const found = preview.querySelector<HTMLElement>(
                '.internal-embed.pdf-embed[src="excerpt-rendering.pdf"]',
              );
              if (!found) preview.scrollTop += preview.clientHeight / 2;
              return found?.querySelector(
                '.zpr-root[data-zpr-kind="embed"], .pdf-container, .pdf-toolbar',
              )
                ? found
                : null;
            },
            10000,
          );
          const link = await page.until("the link to page 3", () => {
            const found = preview.querySelector<HTMLElement>(
              '.internal-link[data-href="excerpt-rendering.pdf#page=3"]',
            );
            if (!found) preview.scrollTop += preview.clientHeight / 2;
            return found;
          });
          link.scrollIntoView({ block: "center", behavior: "instant" });
          const box = link.getBoundingClientRect();
          const input = (
            require("@electron/remote") as typeof import("@electron/remote")
          ).getCurrentWebContents().debugger;
          if (!input.isAttached()) {
            input.attach("1.3");
            cleanup.defer(() => input.detach());
          }
          await input.sendCommand("Input.dispatchMouseEvent", {
            type: "mouseMoved",
            x: 1,
            y: 1,
          });
          const popovers = new Set(
            leaf.view.containerEl.doc.querySelectorAll(".hover-popover"),
          );
          app.workspace.trigger("hover-link", {
            event: new MouseEvent("mouseover", {
              clientX: box.left + 2,
              clientY: box.top + 2,
              ctrlKey: true,
              metaKey: true,
            }),
            source: "preview",
            hoverParent: leaf.view,
            targetEl: link,
            linktext: "excerpt-rendering.pdf#page=3",
            sourcePath: note,
          });
          const popover = await page.until(
            "the hover preview's PDF",
            () =>
              [
                ...leaf.view.containerEl.doc.querySelectorAll<HTMLElement>(
                  ".hover-popover",
                ),
              ].find(
                (found) =>
                  !popovers.has(found) &&
                  found.querySelector(
                    '.zpr-root[data-zpr-kind="hover"], .pdf-container, .pdf-toolbar',
                  ) !== null,
              ) ?? null,
            10000,
          );
          const hover = popover.querySelector(".zpr-root") !== null;
          (
            leaf.view as { hoverPopover?: { hide(): void } | null }
          ).hoverPopover?.hide();
          return {
            embed: embed.querySelector(".zpr-root") !== null,
            hover,
          };
        };
        const servicesOf = () => {
          try {
            return !!app.plugins.plugins[id]?.services;
          } catch {
            return false;
          }
        };

        cleanup.defer(() => page.reader.setTakeover(true));
        await page.reader.setTakeover(false);
        const obsidianCreator = registries.embedRegistry.embedByExtension.pdf;
        const off = {
          mapped: registries.viewRegistry.typeByExtension.pdf ?? null,
          embedGiven: obsidianCreator !== readerCreator,
          opened: (await openedIn()).view.getViewType(),
          ...(await embedOf()),
        };

        await page.reader.setTakeover(true);
        const on = {
          mapped: registries.viewRegistry.typeByExtension.pdf ?? null,
          embedTaken:
            registries.embedRegistry.embedByExtension.pdf !== obsidianCreator,
          opened: (await openedIn()).view.getViewType(),
          ...(await embedOf()),
        };

        const readerLeaf = await openedIn();
        const reader = await page.until(
          "the reader",
          () => (readerLeaf.view as PagePdfReaderView).reader,
        );
        await reader.whenReady();
        cleanup.defer(async () => {
          if (servicesOf()) return;
          await app.plugins.enablePlugin(id);
          await page.until("ZotLit Reader to start again", servicesOf, 20_000);
        });
        await app.plugins.disablePlugin(id);
        const unloaded = {
          mapped: registries.viewRegistry.typeByExtension.pdf ?? null,
          sameEmbed:
            registries.embedRegistry.embedByExtension.pdf === obsidianCreator,
          readerGone: !reader.root.isConnected,
          readerDisposed: reader.pageAt(0) === null,
          opened: (await openedIn()).view.getViewType(),
          ...(await embedOf()),
        };

        await app.plugins.enablePlugin(id);
        await page.until("ZotLit Reader to start again", servicesOf, 20_000);
        await page.until(
          "the takeover after the restart",
          () => registries.viewRegistry.typeByExtension.pdf === "zotlit-pdf",
        );
        const restarted = {
          mapped: registries.viewRegistry.typeByExtension.pdf ?? null,
          embedTaken:
            registries.embedRegistry.embedByExtension.pdf !== obsidianCreator,
          opened: (await openedIn()).view.getViewType(),
          ...(await embedOf()),
        };
        return { off, on, unloaded, restarted };
      },
      { id: READER_ID, path: PDF_PATH, note: EMBEDS_NOTE },
      { timeoutMs: 90_000 },
    );
    expect(switched).toEqual({
      off: {
        mapped: "pdf",
        embedGiven: true,
        opened: "pdf",
        embed: false,
        hover: false,
      },
      on: {
        mapped: "zotlit-pdf",
        embedTaken: true,
        opened: "zotlit-pdf",
        embed: true,
        hover: true,
      },
      unloaded: {
        mapped: "pdf",
        sameEmbed: true,
        readerGone: true,
        readerDisposed: true,
        opened: "pdf",
        embed: false,
        hover: false,
      },
      restarted: {
        mapped: "zotlit-pdf",
        embedTaken: true,
        opened: "zotlit-pdf",
        embed: true,
        hover: true,
      },
    });
  });

  describe("the Reader's view, its input, links, reading position, theme, embeds and fonts", () => {
    registerRunVaultGuard(() => vaultId);

    it("keeps the focus that moves elsewhere while a PDF opened with focus still loads", async () => {
      const focus = await obRun(
        vaultId,
        async ({ app, page }, { path }) => {
          await using cleanup = new AsyncDisposableStack();
          const field = cleanup.adopt(
            document.body.createEl("input", { type: "text" }),
            (el) => el.remove(),
          );
          const open = async (move: boolean) => {
            const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (tab) =>
              tab.detach(),
            );
            await leaf.setViewState({
              type: page.reader.viewType,
              state: { file: path },
              active: true,
            });
            if (move) field.focus();
            const reader = await page.until(
              "the reader of the new tab",
              () => page.reader.readerOf(leaf.view),
              10000,
            );
            await reader.whenReady();
            await reader.settled();
            return {
              field: document.activeElement === field,
              reader: reader.root.contains(document.activeElement),
            };
          };
          return { moved: await open(true), stayed: await open(false) };
        },
        { path: PDF_PATH },
        { timeoutMs: 60_000 },
      );
      expect(focus).toEqual({
        moved: { field: true, reader: false },
        stayed: { field: false, reader: true },
      });
    });

    it("searches a paper from Mod+F, chooses a match in the list of a chapter, goes on with F3 from the paper, and closes the search with Escape (E-6)", async () => {
      await raiseWindow(vaultId);
      const found = await obRun(
        vaultId,
        async ({ app, page }, { path }) => {
          await using cleanup = new AsyncDisposableStack();
          page.reader.keepPositions(cleanup);
          const view = await page.reader.openNew(
            cleanup,
            app.vault.getFileByPath(path)!,
            { pane: "tab" },
          );
          const reader = await page.until("the reader", () => view.reader);
          await reader.whenReady();
          await reader.settled();
          app.workspace.setActiveLeaf(view.leaf, { focus: true });
          reader.focus();
          const { win } = view.containerEl;
          const user = page.trusted(win);
          const mod = process.platform === "darwin" ? "meta" : "control";
          const find = () => reader.state.get().find;

          await user.key("F", [mod]);
          await page.until(
            "the search field",
            () =>
              find().open &&
              reader.root.querySelector('[data-zpr-part="search-field"]') ===
                activeDocument.activeElement,
          );
          for (const char of "page")
            page.input.sendKey(char, { char: true, win });
          await page.until(
            "the 5 matches of page",
            () => find().result?.total === 5,
          );
          const inMethods = await page.until(
            "the first match of the second chapter",
            () =>
              reader.root.querySelectorAll<HTMLElement>(
                '[data-zpr-part="search-group"]',
              )[1]?.nextElementSibling as HTMLElement | null,
          );
          await user.click(inMethods);
          await page.until(
            "the chosen match",
            () => find().result?.current === 3,
          );

          await user.key("F3");
          await page.until("the next match in view", () => {
            const mark = reader.container
              .querySelector(".textLayer .highlight.selected")
              ?.getBoundingClientRect();
            const pane = reader.container.getBoundingClientRect();
            return (
              find().result?.current === 4 &&
              mark &&
              mark.top >= pane.top &&
              mark.bottom <= pane.bottom
            );
          });
          const stayed = find().open;
          await user.key("Escape");
          await page.until("Escape to close the search", () => !find().open);
          return { stayed };
        },
        { path: CHROME_PDF },
        { timeoutMs: 60_000 },
      );
      expect(found).toEqual({ stayed: true });
    });

    it("resumes the right column after finding a passage from the next page", async () => {
      await raiseWindow(vaultId);
      const resumed = await obRun(
        vaultId,
        async ({ app, page }, { data }) => {
          await using cleanup = new AsyncDisposableStack();
          page.reader.keepPositions(cleanup);
          await page.hideSidebars(cleanup);
          const file = await app.vault.createBinary(
            "Forest.pdf",
            Uint8Array.from(atob(data), (c) => c.charCodeAt(0)).buffer,
          );
          cleanup.defer(() => app.vault.delete(file));
          const open = async () => {
            const view = await page.reader.openNew(cleanup, file, {
              pane: "tab",
            });
            const reader = await page.until("the paper", () => view.reader);
            await reader.whenReady();
            await reader.settled();
            app.workspace.setActiveLeaf(view.leaf, { focus: true });
            return { view, reader };
          };
          const { view, reader } = await open();
          const user = page.trusted(view.containerEl.win);
          await user.click(
            reader.root.querySelector<HTMLElement>(
              '[data-zpr-part="display"]',
            )!,
          );
          await user.click(
            await page.until("column reading", () =>
              [
                ...document.querySelectorAll<HTMLButtonElement>(
                  '[data-zpr-part="display-panel"] button',
                ),
              ].find(
                (button) =>
                  button.textContent === "One column" &&
                  button.getAttribute("aria-disabled") !== "true",
              ),
            ),
          );
          await user.key("Escape");
          await page.until(
            "the paper",
            () => !document.querySelector('[data-zpr-part="display-panel"]'),
          );
          reader.focus();
          await user.key("Right");
          await page.until(
            "the second column",
            () => (reader.position()?.place?.left ?? 0) > 300,
          );
          await user.key("Right");
          await page.until(
            "the next page",
            () => reader.position()?.place?.pageIndex === 1,
          );
          await user.key("Left");
          await page.until(
            "back to the first page",
            () => reader.position()?.place?.pageIndex === 0,
          );
          await user.key("Right");
          await page.until(
            "forward to the next page",
            () => reader.position()?.place?.pageIndex === 1,
          );
          const pane = reader.container;
          const next = pane.querySelector('.page[data-page-number="3"]')!;
          pane.scrollTop +=
            next.getBoundingClientRect().top -
            pane.getBoundingClientRect().top -
            pane.clientHeight * 0.4;
          await page.until("the text below the table", () =>
            next.querySelector(".textLayer span"),
          );
          const widthScale = reader.state.get().scale;
          const find = async (query: string, pageIndex: number) => {
            reader.set({ find: { open: true, query } });
            await user.click(
              await page.until("the passage", () => {
                const hit = reader.root.querySelector<HTMLElement>(
                  '[data-zpr-part="search-hit"]',
                );
                return hit?.textContent.includes(query) && hit;
              }),
            );
            await page.until(`“${query}” in the fitted column`, () => {
              const mark = reader
                .pageAt(pageIndex)
                ?.textLayer?.querySelector(".highlight.selected")
                ?.getBoundingClientRect();
              const box = pane.getBoundingClientRect();
              return (
                reader.state.get().scale > widthScale &&
                mark &&
                mark.left >= box.left &&
                mark.right <= box.right &&
                mark.top >= box.top &&
                mark.bottom <= box.bottom
              );
            });
            await user.key("Escape");
          };
          await find("very negative", 2);
          await find("rainfall", 0);
          await reader.settled();
          await view.leaf.setViewState({ type: "empty" });
          cleanup.defer(() => view.leaf.detach());
          const again = (await open()).reader;
          const place = again.position()?.place;
          return {
            page: place?.pageIndex,
            left: place?.left,
            zoom: again.state.get().zoom,
          };
        },
        { data: Buffer.from(columnPaper()).toString("base64") },
        { timeoutMs: 60_000 },
      );
      expect(resumed).toMatchObject({ page: 0, zoom: "column" });
      expect(resumed.left).toBeGreaterThan(300);
    });

    it("sets two pages beside each other in the Display panel, which stays open, and gives the focus back when the panel closes (E-2)", async () => {
      await raiseWindow(vaultId);
      const display = await obRun(
        vaultId,
        async ({ app, page }, { path }) => {
          await using cleanup = new AsyncDisposableStack();
          const positions = `${page.reader.viewType}:positions`;
          const stored = app.loadLocalStorage(positions);
          cleanup.defer(() => app.saveLocalStorage(positions, stored ?? null));
          cleanup.defer(() => {
            for (const leaf of app.workspace.getLeavesOfType(
              page.reader.viewType,
            ))
              leaf.detach();
          });
          await page.hideSidebars(cleanup);
          const file = app.vault.getFileByPath(path)!;
          await page.reader.open(file, { pane: "tab" });
          const view = page.reader.views().find((v) => v.file === file)!;
          const reader = await page.until("the reader", () => view.reader);
          await reader.whenReady();
          await reader.settled();
          const user = page.trusted(view.containerEl.win);
          const button = reader.root.querySelector<HTMLElement>(
            '[data-zpr-part="display"]',
          )!;
          const panel = () =>
            document.querySelector<HTMLElement>(
              '[data-zpr-part="display-panel"]',
            );
          const closed = async (how: string) => {
            await page.until(`${how} to close the panel`, () => !panel());
            return document.activeElement === button;
          };
          const open = async () => {
            await user.click(button);
            return page.until("the Display panel", panel);
          };
          const opened = await open();

          await user.click(
            [...opened.querySelectorAll("button")].find(
              ({ textContent }) => textContent === "Two-page (odd)",
            )!,
          );
          await page.until(
            "the two pages",
            () => reader.state.get().spread === "odd",
          );
          const stayed = opened.isConnected;

          await user.key("Escape");
          const escape = await closed("Escape");
          await open();
          await user.click(button);
          const sameButton = await closed("the same button");
          return { stayed, escape, sameButton };
        },
        { path: CHROME_PDF },
        { timeoutMs: 60_000 },
      );
      expect(display).toEqual({ stayed: true, escape: true, sameButton: true });
    });

    it("goes to a page by its number and to the end with the line at the side, in the main window and in a pop-out window (E-2)", async () => {
      await raiseWindow(vaultId);
      const places = await obRun(
        vaultId,
        async ({ app, page }, { path }) => {
          await using cleanup = new AsyncDisposableStack();
          page.reader.keepPositions(cleanup);
          await page.hideSidebars(cleanup);
          const view = await page.reader.openNew(
            cleanup,
            app.vault.getFileByPath(path)!,
            { pane: "tab" },
          );
          const reader = await page.until("the reader", () => view.reader);
          await reader.whenReady();
          await reader.settled();
          const find = <T extends HTMLElement>(part: string) =>
            page.until(part, () =>
              reader.root.doc.querySelector<T>(`[data-zpr-part="${part}"]`),
            );
          const arrival = (pageIndex: number) =>
            page.until(
              `page ${pageIndex + 1}`,
              () => reader.state.get().pageIndex === pageIndex,
            );
          const goThrough = async () => {
            const keys = page.trusted(reader.root.win);
            await keys.click(await find("page-number"));
            const field = await find<HTMLInputElement>("page-field");
            await page.until(
              "the focus in the field",
              () => field.doc.activeElement === field,
            );
            page.input.insertText(field.doc, "1");
            await keys.key("Enter");
            await arrival(1);
            await reader.settled();

            const line = await find("side-line");
            const { left, top, bottom, width } = line.getBoundingClientRect();
            const x = left + width / 2;
            const { scrollTop, clientHeight, scrollHeight } = reader.container;
            const middle = (scrollTop + clientHeight / 2) / scrollHeight;
            await keys.drag(
              { x, y: top + (bottom - top) * middle },
              { x, y: bottom - 2 },
            );
            await arrival(2);
          };
          await goThrough();
          const ready = new Promise<void>((resolve) => {
            cleanup.defer(reader.on("ready", () => resolve()));
          });
          app.workspace.moveLeafToPopout(view.leaf);
          await ready;
          await reader.settled();
          await goThrough();
          return {
            inAPopout: reader.root.win !== window,
            pageIndex: reader.state.get().pageIndex,
          };
        },
        { path: CHROME_PDF },
        { timeoutMs: 30_000 },
      );
      expect(places).toEqual({ inAPopout: true, pageIndex: 2 });
    });

    it("zooms at the cursor with Ctrl or Command and the wheel and with a pinch, pages with the arrow keys only in a fit mode, keeps one reader for a later link, takes Fit height from the view menu, and takes a highlight away with Escape (E-7)", async () => {
      await raiseWindow(vaultId);
      const input = await obRun(
        vaultId,
        async ({ app, page }, { path }) => {
          await using cleanup = new AsyncDisposableStack();
          const stored = ["positions", "sidebar", "find-options", "themed"].map(
            (key) =>
              [
                key,
                app.loadLocalStorage(`${page.reader.viewType}:${key}`),
              ] as const,
          );
          cleanup.defer(() => {
            for (const [key, value] of stored)
              app.saveLocalStorage(
                `${page.reader.viewType}:${key}`,
                value ?? null,
              );
          });
          cleanup.defer(() => {
            for (const leaf of app.workspace.getLeavesOfType(
              page.reader.viewType,
            ))
              leaf.detach();
          });
          const file = app.vault.getFileByPath(path)!;
          await page.reader.open(file, { pane: "tab" });
          const view = page.reader.views().find((v) => v.file === file)!;
          const reader = await page.until("the reader", () => view.reader);
          await reader.whenReady();
          await reader.settled();
          app.workspace.setActiveLeaf(view.leaf, { focus: true });
          reader.focus();
          const { win } = view.containerEl;
          const keys = page.trusted(win);
          const contents = (
            win as Window & {
              electronWindow: {
                webContents: { sendInputEvent(event: object): void };
              };
            }
          ).electronWindow.webContents;
          const zoom = (
            require("electron") as { webFrame: { getZoomFactor(): number } }
          ).webFrame.getZoomFactor();
          const aim = { x: 220, y: 250 };
          const box = reader.container.getBoundingClientRect();
          const cursor = { x: box.left + aim.x, y: box.top + aim.y };
          const wheel = async (deltaY: number, count: number) => {
            const scale = reader.state.get().scale;
            const done = new Promise<void>((resolve) => {
              let seen = 0;
              const counted = () => {
                if (++seen < count) return;
                win.removeEventListener("wheel", counted, true);
                resolve();
              };
              win.addEventListener("wheel", counted, true);
            });
            for (let index = 0; index < count; index++)
              contents.sendInputEvent({
                type: "mouseWheel",
                x: Math.round(cursor.x * zoom),
                y: Math.round(cursor.y * zoom),
                deltaX: 0,
                deltaY,
                canScroll: true,
                modifiers: ["control"],
              });
            await done;
            await page.until(
              "the scale to change",
              () => reader.state.get().scale !== scale,
            );
            await reader.settled();
            return scale;
          };
          reader.set({ zoom: 1.5 });
          await reader.settled();
          reader.container.scrollLeft =
            (reader.container.scrollWidth - reader.container.clientWidth) / 2;
          await reader.settled();
          const before = reader.position()!.place!;
          const fromScale = await wheel(120, 1);
          const after = reader.position()!.place!;
          const toScale = reader.state.get().scale;
          const shift = (offset: number) =>
            (offset * (1 / fromScale - 1 / toScale)) / (96 / 72);
          const atCursor = {
            zoomedIn: toScale > fromScale,
            samePage: after.pageIndex === before.pageIndex,
            keptX: Math.abs(after.left - before.left - shift(aim.x)) <= 2,
            keptY: Math.abs(before.top - after.top - shift(aim.y)) <= 2,
          };
          const pinchFrom = await wheel(3, 4);
          const pinched =
            reader.state.get().scale > pinchFrom &&
            reader.state.get().scale < pinchFrom * 1.5;

          reader.set({ zoom: "page-width" });
          await reader.navigate({ pageIndex: 1 });
          await reader.settled();
          reader.focus();
          const startPage = reader.state.get().pageIndex;
          await keys.key("Right");
          await page.until(
            "ArrowRight to turn the page",
            () => reader.state.get().pageIndex === startPage + 1,
          );
          const { subpath } = view.getEphemeralState();
          await keys.key("Left");
          await page.until(
            "ArrowLeft to turn back",
            () => reader.state.get().pageIndex === startPage,
          );
          reader.set({ zoom: 1.5 });
          await reader.settled();
          reader.focus();
          await keys.key("Right");
          await reader.settled();
          const fixedZoom = reader.state.get().pageIndex;

          const views = page.reader.views().length;
          await page.reader.open(file, { subpath: "#page=5" });
          await page.until(
            "the linked page",
            () => reader.state.get().pageIndex === 4,
          );
          const linked = {
            sameReader: view.reader === reader,
            newViews: page.reader.views().length - views,
          };
          const headerMenu = await page.menu(
            "the reader view's More options",
            () =>
              page.press(
                view.containerEl.querySelector<HTMLElement>(
                  '.view-header [aria-label="More options"]',
                ),
                "the reader view's More options",
              ),
          );
          headerMenu.press("Fit height");
          await page.until(
            "Fit height from the view menu",
            () => reader.state.get().zoom === "page-height",
          );

          await reader.navigate("#page=4&annotation=5R");
          await reader.settled();
          reader.focus();
          const marked = () =>
            reader.root.querySelector('[data-zpr-highlight="annotation"]') !==
            null;
          const highlighted = marked();
          await keys.key("Escape");
          await page.until(
            "Escape to take the highlight away",
            () => !marked(),
          );
          return {
            atCursor,
            pinched,
            arrows: {
              startPage,
              subpath: typeof subpath === "string" ? subpath : null,
              fixedZoom,
            },
            linked,
            escape: {
              highlighted,
              fallsThrough: reader.command("escape") === false,
            },
          };
        },
        { path: "attachments/pdf-reader/navigation.pdf" },
        { timeoutMs: 60_000 },
      );
      expect(input).toEqual({
        atCursor: { zoomedIn: true, samePage: true, keptX: true, keptY: true },
        pinched: true,
        arrows: { startPage: 1, subpath: "#page=3", fixedZoom: 1 },
        linked: { sameReader: true, newViews: 0 },
        escape: { highlighted: true, fallsThrough: true },
      });
    });

    it("goes to a page and to a section from the list beside the paper, has the list open in the next tab, and uses it in a sheet while the pane is narrow (E-5)", async () => {
      await using cleanup = new AsyncDisposableStack();
      const open = () =>
        obRun(
          vaultId,
          async ({ app, page }, { path }) => {
            const known = new Set(page.reader.views());
            await page.reader.open(app.vault.getFileByPath(path)!, {
              pane: "tab",
            });
            const reader = await page.until(
              "the reader of the new tab",
              () =>
                page.reader.views().find((view) => !known.has(view))?.reader,
            );
            await reader.whenReady();
            await reader.settled();
            return true;
          },
          { path: CHROME_PDF },
          { timeoutMs: 30_000 },
        );
      // pdf.js names a fully visible page first, so in a tall narrow pane page 2 can be its page while page 1 is at the top.
      const pageReached = (pageIndex: number) =>
        obRunUntil(
          vaultId,
          ({ app, page }) => {
            const { view } = app.workspace.activeLeaf!;
            const reader = page.reader.readerOf(view);
            const pane = view.containerEl.querySelector<HTMLElement>(
              "[data-zpr-part='content']",
            );
            return {
              place: reader?.position()?.place?.pageIndex ?? null,
              pageNumber: reader?.state.get().pageIndex ?? null,
              pane: pane && [pane.offsetWidth, pane.offsetHeight],
              scrollTop: reader?.container.scrollTop ?? null,
            };
          },
          undefined,
          {
            what: `page ${pageIndex + 1} of the PDF`,
            ready: ({ place }) => place === pageIndex,
          },
        );
      const stored = await obRun(vaultId, async ({ app, page }) => {
        const { leftSplit, rightSplit } = app.workspace;
        const sides = [leftSplit, rightSplit] as (WorkspaceSidedock & {
          readonly containerEl: HTMLElement;
        })[];
        const before = sides.map((split) => split.collapsed);
        for (const split of sides) split.collapse();
        await page.until("the closed sidebars of Obsidian", () =>
          sides.every(({ containerEl }) => containerEl.offsetWidth === 0),
        );
        const keys = ["positions", "sidebar"].map(
          (key) => `${page.reader.viewType}:${key}`,
        );
        const kept = keys.map(
          (key) => [key, app.loadLocalStorage(key) as string | null] as const,
        );
        for (const key of keys) app.saveLocalStorage(key, null);
        return { before, kept };
      });
      cleanup.defer(() =>
        obRun(
          vaultId,
          ({ app, page }, { before, kept }) => {
            const { leftSplit, rightSplit } = app.workspace;
            app.workspace.detachLeavesOfType(page.reader.viewType);
            for (const [index, split] of [leftSplit, rightSplit].entries())
              if (!before[index]) split.expand();
            for (const [key, value] of kept) app.saveLocalStorage(key, value);
          },
          stored,
        ),
      );
      await open();

      await obRun(vaultId, ({ page }) =>
        page
          .until("the button of the list in the header of the view", () =>
            document.querySelector(
              ".workspace-leaf.mod-active .view-header [data-zpr-part='list-button']",
            ),
          )
          .then(() => true),
      );
      await walk.click(vaultId, { role: "button", name: "Show PDF sidebar" });
      await walk.click(vaultId, { role: "button", name: "Page 1" });
      await pageReached(1);
      const link = await obRun(vaultId, async ({ page }) => {
        const menu = await page.menu("the menu of the page", () =>
          page.press(
            document.querySelector<HTMLElement>('[data-zpr-part="page-more"]'),
            "the menu of the page",
          ),
        );
        await navigator.clipboard.writeText("");
        menu.press("Copy link to page 2");
        return page.until("the copied link", () =>
          navigator.clipboard.readText(),
        );
      });
      expect(link).toBe("[[chrome.pdf#page=2|chrome, page 2]]");
      await walk.click(vaultId, { role: "button", name: "Page 2" });
      await pageReached(2);
      await walk.click(vaultId, { role: "tab", name: "Contents" });
      await walk.click(vaultId, {
        role: "treeitem",
        textIncludes: "Introduction",
      });
      await pageReached(0);
      await walk.fill(vaultId, { label: "Search contents" }, "sam");
      await walk.click(vaultId, { role: "treeitem", textIncludes: "Sampling" });
      await pageReached(2);

      await open();
      await walk.click(vaultId, { role: "treeitem", textIncludes: "Methods" });
      await pageReached(1);

      await obRun(vaultId, ({ app }) => {
        const { activeLeaf } = app.workspace;
        const beside = app.workspace.createLeafBySplit(activeLeaf!, "vertical");
        const [reader, empty] = [activeLeaf!, beside].map(
          ({ parent }) =>
            parent as typeof parent & {
              readonly containerEl: HTMLElement;
              setDimension(share: number): void;
            },
        );
        const room =
          reader!.containerEl.offsetWidth + empty!.containerEl.offsetWidth;
        const narrow = (100 * 400) / room;
        reader!.setDimension(narrow);
        empty!.setDimension(100 - narrow);
        app.workspace.setActiveLeaf(activeLeaf!, { focus: true });
        return true;
      });
      await walk.click(vaultId, { role: "button", name: "Browse" });
      await walk.click(vaultId, {
        role: "treeitem",
        textIncludes: "Introduction",
      });
      await pageReached(0);
      await walk.gone(vaultId, { role: "tree" });
      await obRun(vaultId, ({ app }) => {
        for (const leaf of app.workspace.getLeavesOfType("empty"))
          leaf.detach();
        return true;
      });
      await walk.click(vaultId, { role: "treeitem", textIncludes: "Methods" });
      await pageReached(1);
    }, 120_000);

    it("copies the selected text, as a quote and as a link from its context menu (E-9)", async () => {
      const text = await obRun(
        vaultId,
        async ({ app, page }, { path }) => {
          await using cleanup = new AsyncDisposableStack();
          const stored = ["positions", "sidebar", "find-options", "themed"].map(
            (key) =>
              [
                key,
                app.loadLocalStorage(`${page.reader.viewType}:${key}`),
              ] as const,
          );
          cleanup.defer(() => {
            for (const [key, value] of stored)
              app.saveLocalStorage(
                `${page.reader.viewType}:${key}`,
                value ?? null,
              );
          });
          cleanup.defer(() => {
            for (const leaf of app.workspace.getLeavesOfType(
              page.reader.viewType,
            ))
              leaf.detach();
          });
          const file = app.vault.getFileByPath(path)!;
          await page.reader.open(file, { pane: "tab" });
          const view = page.reader.views().find((v) => v.file === file)!;
          const reader = await page.until("the reader", () => view.reader);
          await reader.whenReady();
          await reader.settled();
          const { win } = view.containerEl;
          const contents = (
            win as Window & {
              electronWindow: {
                webContents: { sendInputEvent(event: object): void };
              };
            }
          ).electronWindow.webContents;
          const zoom = (
            require("electron") as { webFrame: { getZoomFactor(): number } }
          ).webFrame.getZoomFactor();
          const first = (await reader.whenRendered(0))!;
          const span = [
            ...first.div.querySelectorAll<HTMLElement>(".textLayer span"),
          ].find((node) => node.textContent === "The fox and the Fox.")!;
          const select = () => {
            const node = span.firstChild!;
            const range = win.document.createRange();
            range.setStart(node, 4);
            range.setEnd(node, 15);
            const selection = win.getSelection()!;
            selection.removeAllRanges();
            selection.addRange(range);
            return range.getBoundingClientRect();
          };
          const rightClick = async () => {
            const rect = select();
            const point = {
              x: Math.round((rect.left + rect.width / 2) * zoom),
              y: Math.round((rect.top + rect.height / 2) * zoom),
            };
            const shown = new Promise<void>((resolve) =>
              win.addEventListener("contextmenu", () => resolve(), {
                once: true,
                capture: true,
              }),
            );
            contents.sendInputEvent({
              type: "mouseDown",
              ...point,
              button: "right",
              clickCount: 1,
            });
            contents.sendInputEvent({
              type: "mouseUp",
              ...point,
              button: "right",
              clickCount: 1,
            });
            await shown;
          };
          const copied: Record<string, string> = {};
          let titles: string[] = [];
          for (const title of [
            "Copy",
            "Copy as quote",
            "Copy link to selection",
          ]) {
            await win.navigator.clipboard.writeText("");
            const menu = await page.menu("the text menu", rightClick);
            titles = menu.rows.map((row) => row.label);
            menu.press(title);
            copied[title] = await page.until(`the copied ${title}`, () =>
              win.navigator.clipboard.readText(),
            );
          }
          await page.trusted(win).key("Escape");
          return { titles, copied, mac: process.platform === "darwin" };
        },
        { path: "attachments/pdf-reader/chrome.pdf" },
        { timeoutMs: 60_000 },
      );
      const link = text.copied["Copy link to selection"] ?? "";
      expect(link).toContain("[[chrome.pdf#page=1&exact=fox+and+the&");
      expect(regex("&selection=(\\d+),4,\\1,15\\|").test(link)).toBe(true);
      const target = link.slice(2, link.indexOf("|"));
      expect(text).toEqual({
        titles: [
          ...(text.mac ? ["Look up “fox and the”"] : []),
          "Copy",
          "Copy as quote",
          "Copy link to selection",
        ],
        copied: {
          Copy: "fox and the",
          "Copy as quote": `> fox and the\n\n[[${target}|chrome, page 1]]`,
          "Copy link to selection": `[[${target}|p.\u00a0i · fox and the]]`,
        },
        mac: text.mac,
      });
    });

    it("returns focus to the PDF mark after Escape in a note and on Canvas", async () => {
      const returned = await obRun(
        vaultId,
        async ({ app, page }, { path }) => {
          await using cleanup = new AsyncDisposableStack();
          const dismiss = async (type: "markdown" | "canvas") => {
            const file = await app.vault.create(
              type === "markdown" ? "mark.md" : "mark.canvas",
              type === "markdown"
                ? `![[${path}#page=2]]`
                : JSON.stringify({
                    nodes: [
                      {
                        id: "paper",
                        type: "file",
                        file: path,
                        subpath: "#page=2",
                        x: 0,
                        y: 0,
                        width: 600,
                        height: 740,
                      },
                    ],
                    edges: [],
                  }),
            );
            cleanup.defer(() => app.vault.delete(file));
            const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (tab) =>
              tab.detach(),
            );
            await leaf.setViewState({
              type,
              state: { file: file.path, mode: "preview" },
              active: true,
            });
            const root = leaf.view.containerEl;
            const mark = await page.until(`the mark in ${type}`, () =>
              root.querySelector<HTMLElement>(
                '.annotationLayer > [data-annotation-id="9R"]',
              ),
            );
            const user = page.trusted(root.win);
            const open = async () => {
              mark.focus();
              await user.key("Enter");
              return page.until(`the card in ${type}`, () =>
                root.querySelector('[data-zpr-part="annotation-popup"]'),
              );
            };
            const card = await open();
            await user.key("Escape");
            const direct = !card.isConnected && root.doc.activeElement === mark;
            const reopened = await open();
            await user.key("Tab", ["shift"]);
            const focused = root.doc.activeElement;
            const moved =
              reopened.isConnected &&
              !reopened.contains(focused) &&
              root.contains(focused);
            await user.key("Escape");
            return {
              direct,
              afterShiftTab:
                moved &&
                !reopened.isConnected &&
                root.doc.activeElement === focused,
            };
          };
          return {
            note: await dismiss("markdown"),
            canvas: await dismiss("canvas"),
          };
        },
        { path: CHROME_PDF },
      );
      const expected = { direct: true, afterShiftTab: true };
      expect(returned).toEqual({ note: expected, canvas: expected });
    });

    it("follows PDF links, renders a form and an auto-linked URL, and shows a PDF annotation with the mouse and with Enter and copies it (E-10)", async () => {
      const annotations = await obRun(
        vaultId,
        async ({ app, page }, { chrome, forms }) => {
          await using cleanup = new AsyncDisposableStack();
          const stored = ["positions", "sidebar", "find-options", "themed"].map(
            (key) =>
              [
                key,
                app.loadLocalStorage(`${page.reader.viewType}:${key}`),
              ] as const,
          );
          cleanup.defer(() => {
            for (const [key, value] of stored)
              app.saveLocalStorage(
                `${page.reader.viewType}:${key}`,
                value ?? null,
              );
          });
          cleanup.defer(() => {
            for (const leaf of app.workspace.getLeavesOfType(
              page.reader.viewType,
            ))
              leaf.detach();
          });
          const open = async (path: string) => {
            const file = app.vault.getFileByPath(path)!;
            await page.reader.open(file, { pane: "tab" });
            const view = page.reader.views().find((v) => v.file === file)!;
            const reader = await page.until("the reader", () => view.reader);
            await reader.whenReady();
            await reader.settled();
            return { view, reader };
          };
          const { view, reader } = await open(chrome);
          const { win } = view.containerEl;
          const contents = (
            win as Window & {
              electronWindow: {
                webContents: { sendInputEvent(event: object): void };
              };
            }
          ).electronWindow.webContents;
          const zoom = (
            require("electron") as { webFrame: { getZoomFactor(): number } }
          ).webFrame.getZoomFactor();
          const press = async (
            x: number,
            y: number,
            button: "left" | "right",
          ) => {
            const point = { x: Math.round(x * zoom), y: Math.round(y * zoom) };
            const up = new Promise<void>((resolve) =>
              win.addEventListener("mouseup", () => resolve(), {
                once: true,
                capture: true,
              }),
            );
            contents.sendInputEvent({
              type: "mouseDown",
              ...point,
              button,
              clickCount: 1,
            });
            contents.sendInputEvent({
              type: "mouseUp",
              ...point,
              button,
              clickCount: 1,
            });
            await up;
          };
          const centre = (element: Element) => {
            const box = element.getBoundingClientRect();
            return [
              box.left + box.width / 2,
              box.top + box.height / 2,
            ] as const;
          };
          const pdfPoint = async (pageIndex: number, x: number, y: number) => {
            await reader.navigate({ pageIndex });
            await reader.settled();
            const rendered = (await reader.whenRendered(pageIndex))!;
            const viewport: {
              convertToViewportPoint(x: number, y: number): number[];
            } = rendered.viewport;
            const [left = 0, top = 0] = viewport.convertToViewportPoint(x, y);
            const box = rendered.div.getBoundingClientRect();
            return [
              box.left + rendered.div.clientLeft + left,
              box.top + rendered.div.clientTop + top,
            ] as const;
          };

          const first = (await reader.whenRendered(0))!;
          const internal = await page.until("the link to page three", () =>
            first.div.querySelector<HTMLElement>(
              '.annotationLayer [data-annotation-id="11R"] a',
            ),
          );
          const source = page.reader.pdfPointAtUpperEdge(reader);
          await press(...centre(internal), "left");
          await page.until(
            "the internal link to land on page three",
            () => reader.state.get().pageIndex === 2,
          );
          await reader.settled();
          const internalLink = reader.state.get().pageIndex;

          const back = await page.until("Back beside the link target", () => {
            const button = reader.root.querySelector<HTMLElement>(
              '[data-zpr-part="link-back"]',
            );
            return (
              button?.checkVisibility({ visibilityProperty: true }) && button
            );
          });
          await press(...centre(back), "left");
          await page.until(
            "the reading line before the link",
            () =>
              reader.state.get().pageIndex === 0 &&
              Math.abs(page.reader.pdfPointAtUpperEdge(reader).y - source.y) <
                1,
          );
          await reader.settled();
          const external = first.div.querySelector<HTMLElement>(
            '.annotationLayer [data-annotation-id="10R"] a',
          )!;
          const followed: string[] = [];
          const opened = Reflect.get(win, "open");
          cleanup.defer(() => {
            win.open = opened;
          });
          win.open = (url) => {
            followed.push(String(url));
            return null;
          };
          const intercept = (event: MouseEvent) => {
            const anchor = (event.target as Element | null)?.closest("a");
            if (!anchor || !anchor.href.startsWith("https:")) return;
            event.preventDefault();
            followed.push(anchor.href);
          };
          win.addEventListener("click", intercept, true);
          cleanup.defer(() =>
            win.removeEventListener("click", intercept, true),
          );
          await press(...centre(external), "left");
          const externalLink = await page.until(
            "the external link",
            () => followed[0],
          );

          const [hx, hy] = await pdfPoint(1, 205, 604);
          await press(hx, hy, "left");
          const popup = await page.until("the annotation popup", () =>
            reader.root.querySelector<HTMLElement>(
              '[data-zpr-part="annotation-popup"]',
            ),
          );
          await win.navigator.clipboard.writeText("");
          page.press(
            popup.querySelector<HTMLElement>(
              '[data-zpr-part="annotation-copy"]',
            ),
            "the popup's copy button",
          );
          const shownPopup = {
            copied: await page.until("the popup copy", () =>
              win.navigator.clipboard.readText(),
            ),
          };
          await page.trusted(win).key("Escape");
          await page.until(
            "the popup to close",
            () =>
              !reader.root.querySelector('[data-zpr-part="annotation-popup"]'),
          );

          const mark = reader
            .pageAt(1)!
            .div.querySelector<HTMLElement>(
              '.annotationLayer > [data-annotation-id="9R"]',
            )!;
          mark.focus();
          await page.trusted(win).key("Enter");
          const cardByKey = await page.until("the popup of Enter", () =>
            reader.root.querySelector<HTMLElement>(
              '[data-zpr-part="annotation-popup"]:focus',
            ),
          );
          page.press(
            cardByKey.querySelector<HTMLElement>(
              '[data-zpr-part="annotation-close"]',
            ),
            "the popup's Close",
          );
          await page.until(
            "the popup of Enter to close",
            () => !cardByKey.isConnected,
          );
          const byKey = {
            card: cardByKey.dataset.annotationId,
            focusBack: win.document.activeElement === mark,
          };

          const menu: Record<string, string> = {};
          for (const title of ["Copy annotation", "Copy link to annotation"]) {
            await win.navigator.clipboard.writeText("");
            const [mx, my] = await pdfPoint(1, 205, 604);
            const open = await page.menu("the annotation menu", () =>
              press(mx, my, "right"),
            );
            open.press(title);
            menu[title] = await page.until(`the copied ${title}`, () =>
              win.navigator.clipboard.readText(),
            );
          }

          await reader.navigate("#page=2&annotation=9R");
          await reader.settled();
          const highlight = reader
            .pageAt(1)!
            .div.querySelector('[data-zpr-highlight="annotation"]');

          const form = await open(forms);
          const formPage = (await form.reader.whenRendered(0))!;
          const field = await page.until("the form field", () =>
            formPage.div.querySelector<HTMLInputElement>(
              ".annotationLayer .textWidgetAnnotation input",
            ),
          );
          const autoLink = await page.until("the auto-linked URL", () =>
            formPage.div.querySelector<HTMLAnchorElement>(
              '.annotationLayer a[href="https://example.org/auto"]',
            ),
          );
          return {
            internalLink,
            externalLink,
            popup: shownPopup,
            byKey,
            menu,
            highlight: highlight !== null,
            form: field.value,
            autoLink: autoLink.href,
          };
        },
        {
          chrome: "attachments/pdf-reader/chrome.pdf",
          forms: "attachments/pdf-reader/forms.pdf",
        },
        { timeoutMs: 60_000 },
      );
      const highlight = "[[chrome.pdf#page=2&…&annotation=9R|chrome, page 2]]";
      const withoutPassage: unknown = JSON.parse(
        JSON.stringify(annotations).replaceAll(
          /exact=The\+highlighted\+sentence[^|]*(?=&annotation=)/gu,
          "…",
        ),
      );
      expect(withoutPassage).toEqual({
        internalLink: 2,
        externalLink: "https://example.org/paper",
        popup: {
          copied: `> The highlighted sentence on page two.\n\n${highlight}\n\nCheck this sentence.`,
        },
        byKey: { card: "9R", focusBack: true },
        menu: {
          "Copy annotation": `> The highlighted sentence on page two.\n\n${highlight}`,
          "Copy link to annotation":
            "[[chrome.pdf#page=2&…&annotation=9R|p.\u00a01 · The highlighted sentence on page two.]]",
        },
        highlight: true,
        form: "Ada Lovelace",
        autoLink: "https://example.org/auto",
      });
    });

    it("lands each subpath of a link in the reader that shows the file (E-11)", async () => {
      const landed = await obRun(
        vaultId,
        async ({ app, page }, { path }) => {
          await using cleanup = new AsyncDisposableStack();
          const stored = ["positions", "sidebar", "find-options", "themed"].map(
            (key) =>
              [
                key,
                app.loadLocalStorage(`${page.reader.viewType}:${key}`),
              ] as const,
          );
          cleanup.defer(() => {
            for (const [key, value] of stored)
              app.saveLocalStorage(
                `${page.reader.viewType}:${key}`,
                value ?? null,
              );
          });
          cleanup.defer(() => {
            for (const leaf of app.workspace.getLeavesOfType(
              page.reader.viewType,
            ))
              leaf.detach();
          });
          const file = app.vault.getFileByPath(path)!;
          await page.reader.open(file, { pane: "tab" });
          const view = page.reader.views().find((v) => v.file === file)!;
          const reader = await page.until("the reader", () => view.reader);
          await reader.whenReady();
          await reader.settled();
          app.workspace.setActiveLeaf(view.leaf, { focus: true });
          const marks = (pageIndex: number, kind: string) =>
            reader
              .pageAt(pageIndex)!
              .div.querySelectorAll(`[data-zpr-highlight="${kind}"]`).length;
          const follow = async (subpath: string) => {
            const announced = new Promise<void>((resolve) => {
              const off = reader.on("subpath", () => {
                off();
                resolve();
              });
            });
            await app.workspace.openLinkText(`${file.name}${subpath}`, "");
            await announced;
            await reader.settled();
            const state = reader.state.get();
            const place = reader.position()?.place ?? null;
            return {
              sameView: view.leaf.view === view,
              pageIndex: state.pageIndex,
              zoom: state.zoom,
              place: place && { pageIndex: place.pageIndex, top: place.top },
            };
          };
          const near = (
            place: { pageIndex: number; top: number } | null,
            pageIndex: number,
            top: number,
          ) =>
            place !== null &&
            place.pageIndex === pageIndex &&
            Math.abs(place.top - top) <= 4;
          const { place: page3Place, ...page3 } = await follow("#page=3");
          const { place: offsetPlace, ...offset } = await follow(
            "#page=4&offset=0,300,0",
          );
          const selected = await follow("#page=2&selection=2,5,4,10");
          const selection = {
            sameView: selected.sameView,
            zoom: selected.zoom,
            marks: marks(1, "text") > 0,
            pageIndex: selected.pageIndex,
          };
          const annotated = await follow(
            "#page=4&annotation=5R&selection=0,0,1,3",
          );
          const annotation = {
            sameView: annotated.sameView,
            zoom: annotated.zoom,
            marks: marks(3, "annotation"),
            text: marks(3, "text"),
            pageIndex: annotated.pageIndex,
          };
          const named = await follow("#chapter-six");
          const zoomed = {
            ...(await follow("#zoom=200")),
            scale: reader.state.get().scale,
          };
          const searched = {
            ...(await follow("#search=line")),
            open: reader.state.get().find.open,
            query: reader.state.get().find.query,
          };
          return {
            page3: { ...page3, atTop: near(page3Place, 2, 792) },
            offset: { ...offset, atTop: near(offsetPlace, 3, 300) },
            selection,
            annotation,
            named: {
              sameView: named.sameView,
              atDest: near(named.place, 5, 400),
            },
            zoomed: {
              sameView: zoomed.sameView,
              zoom: zoomed.zoom,
              scale: zoomed.scale,
            },
            searched: {
              sameView: searched.sameView,
              open: searched.open,
              query: searched.query,
            },
          };
        },
        { path: "attachments/pdf-reader/navigation.pdf" },
        { timeoutMs: 60_000 },
      );
      expect(landed).toEqual({
        page3: {
          sameView: true,
          pageIndex: 2,
          zoom: "page-width",
          atTop: true,
        },
        offset: {
          sameView: true,
          pageIndex: 4,
          zoom: "page-width",
          atTop: true,
        },
        selection: {
          sameView: true,
          zoom: "page-width",
          marks: true,
          pageIndex: 1,
        },
        annotation: {
          sameView: true,
          zoom: "page-width",
          marks: 1,
          text: 0,
          pageIndex: 3,
        },
        named: { sameView: true, atDest: true },
        zoomed: { sameView: true, zoom: 2, scale: 2 },
        searched: { sameView: true, open: true, query: "line" },
      });
    });

    it("lands at the place of a link and at the top of a page on the first jump and on a later one, on a page turned the other way (E-11)", async () => {
      const landed = await obRun(
        vaultId,
        async ({ app, page }, { path }) => {
          const file = app.vault.getFileByPath(path)!;
          const twice = async (
            target: string | { pageIndex: number; top?: number },
          ) => {
            await using cleanup = new AsyncDisposableStack();
            const view = await page.reader.openNew(cleanup, file, {
              pane: "tab",
              subpath: "#page=1",
            });
            const reader = await page.until("the reader", () => view.reader);
            await reader.whenReady();
            reader.set({ zoom: 1.5 });
            const jump = async () => {
              await reader.navigate({ pageIndex: 0 });
              await reader.navigate(target);
              await reader.settled();
              return page.reader.pdfPointAtUpperEdge(reader);
            };
            return { first: await jump(), later: await jump() };
          };
          return {
            place: await twice("#page=3&offset=300,400,0"),
            top: await twice({ pageIndex: 2, top: 400 }),
            page: await twice({ pageIndex: 2 }),
          };
        },
        { path: PDF_PATH },
        { timeoutMs: 30_000 },
      );
      const [turnedPageLeft, turnedPageTop] = [588, 36];
      const at = (y: number) => near({ pageIndex: 2, x: turnedPageLeft, y });
      expect(landed).toEqual({
        place: { first: at(400), later: at(400) },
        top: { first: at(400), later: at(400) },
        page: { first: at(turnedPageTop), later: at(turnedPageTop) },
      });
    });

    it("returns to the reading line after jumps within a file or source tab (E-12)", async () => {
      await raiseWindow(vaultId);
      const returns = await obRun(
        vaultId,
        async ({ app, page, reader: handles }, { path }) => {
          await using cleanup = new AsyncDisposableStack();
          page.reader.keepPositions(cleanup);
          await page.hideSidebars(cleanup);
          const file = app.vault.getFileByPath(path)!;
          const source = {
            key: path,
            name: file.name,
            owner: "test",
            read: async () => new Uint8Array(await app.vault.readBinary(file)),
          };
          const api = handles.api!;
          cleanup.defer(
            api.addSourceResolver({
              owner: source.owner,
              resolve: async () => source,
            }),
          );
          const walk = async (kind: "file" | "source") => {
            const options = {
              pane: "tab",
              active: true,
              subpath: "#page=1",
            } as const;
            if (kind === "source") await api.openSource(source, options);
            else await api.open(file, options);
            const leaf = cleanup.adopt(app.workspace.activeLeaf!, (tab) =>
              tab.detach(),
            );
            const reader = await page.until("the reader", () =>
              page.reader.readerOf(leaf.view),
            );
            await reader.whenReady();
            reader.set({
              zoom: 1.3,
              sidebar: { open: true, panel: "outline", place: "beside" },
            });
            const chapter = await page.until(
              "the second chapter",
              () =>
                reader.root.querySelectorAll<HTMLElement>(
                  '[data-zpr-part="outline-item"]',
                )[1],
            );
            const line = async (index: number) => {
              await page.until(
                `page ${index + 1}`,
                () => reader.state.get().pageIndex === index,
              );
              await reader.whenRendered(index);
              await reader.settled();
              const edge = page.reader.pdfPointAtUpperEdge(reader);
              const pdfPage = await reader.document.get()!.page(index);
              const content = await pdfPage?.getTextContent();
              const row = content?.items.find(
                (item) =>
                  "str" in item &&
                  item.str.trim() !== "" &&
                  item.transform[5] < edge.y - 2,
              );
              if (!row || !("str" in row))
                throw Error("No line below the upper edge");
              return {
                text: row.str,
                y: edge.y - row.transform[5],
                zoom: reader.state.get().zoom,
              };
            };
            await reader.settled();
            reader.scrollBy(100);
            const start = await line(0);
            chapter.click();
            const methods = await line(1);
            const keys = page.trusted(reader.root.win);
            await keys.click(
              reader.root.querySelector<HTMLElement>(
                '[data-zpr-part="page-number"]',
              )!,
            );
            const field = await page.until("the page field", () =>
              reader.root.doc.querySelector<HTMLInputElement>(
                '[data-zpr-part="page-field"]:focus',
              ),
            );
            page.input.insertText(field.doc, "i");
            await keys.key("Enter");
            const first = await line(0);
            const link = await page.until("the link to page three", () =>
              reader
                .pageAt(0)!
                .div.querySelector<HTMLElement>(
                  '.annotationLayer [data-annotation-id="11R"] a',
                ),
            );
            link.click();
            await page.until(
              "page three",
              () => reader.state.get().pageIndex === 2,
            );
            await reader.settled();
            const step = async (
              direction: "back" | "forward",
              index: number,
              expected: typeof start,
            ) => {
              app.commands.executeCommandById(`app:go-${direction}`);
              const actual = await line(index);
              return (
                app.workspace.activeLeaf === leaf &&
                expected.text === actual.text &&
                expected.zoom === actual.zoom &&
                Math.abs(expected.y - actual.y) < 2
              );
            };
            const restored = [
              await step("back", 0, first),
              await step("back", 1, methods),
              await step("back", 0, start),
              await step("forward", 1, methods),
            ];
            const toTop = async () => {
              reader.container.scrollTo(0, 0);
              await reader.settled();
            };
            reader.set({ zoom: 1.3 });
            await reader.settled();
            await toTop();
            await reader.navigate({ pageIndex: 1 });
            await reader.settled();
            await reader.navigate({ pageIndex: 2 });
            await reader.settled();
            await leaf.history.back();
            await line(1);
            await toTop();
            await reader.navigate({ pageIndex: 2, top: 500 });
            return { restored, forward: leaf.history.forwardHistory.length };
          };
          return { file: await walk("file"), source: await walk("source") };
        },
        { path: CHROME_PDF },
        { timeoutMs: 60_000 },
      );
      const expected = { restored: [true, true, true, true], forward: 0 };
      expect(returns).toEqual({ file: expected, source: expected });
    });

    it("restores the page, the scroll and the spread of a file, and goes back and forward (E-12)", async () => {
      const state = await obRun(
        vaultId,
        async ({ app, page }, { navigation, chrome }) => {
          await using cleanup = new AsyncDisposableStack();
          const stored = ["positions", "sidebar", "find-options", "themed"].map(
            (key) =>
              [
                key,
                app.loadLocalStorage(`${page.reader.viewType}:${key}`),
              ] as const,
          );
          cleanup.defer(() => {
            for (const [key, value] of stored)
              app.saveLocalStorage(
                `${page.reader.viewType}:${key}`,
                value ?? null,
              );
          });
          cleanup.defer(() => {
            for (const leaf of app.workspace.getLeavesOfType(
              page.reader.viewType,
            ))
              leaf.detach();
          });
          const open = async (path: string, subpath = "") => {
            const file = app.vault.getFileByPath(path)!;
            const known = new Set(page.reader.views());
            await page.reader.open(file, { subpath, pane: "tab" });
            const view = page.reader
              .views()
              .find((v) => v.file === file && !known.has(v))!;
            const reader = await page.until("the reader", () => view.reader);
            await reader.whenReady();
            await reader.settled();
            return { view, reader };
          };
          const storedPosition = () =>
            (
              page.reader.stored("positions") as
                | { readonly pageIndex: number; readonly top: number }[]
                | undefined
            )?.[0];
          const placeOf = (reader: NonNullable<typeof first.reader>) =>
            reader.position()?.place ?? null;

          const first = await open(navigation);
          await first.reader.navigate({ pageIndex: 4 });
          await first.reader.settled();
          const scrolled = new Promise<void>((resolve) =>
            first.reader.container.addEventListener("scroll", () => resolve(), {
              once: true,
            }),
          );
          first.reader.container.scrollTop += 40;
          await scrolled;
          const before = await page.until("the stored scroll", () => {
            const position = storedPosition();
            const place = placeOf(first.reader);
            return position?.pageIndex === 4 &&
              place?.pageIndex === 4 &&
              Math.abs(position.top - place.top) < 2
              ? place
              : null;
          });
          const beforePage = first.reader.state.get().pageIndex;
          const again = await open(navigation);
          const after = placeOf(again.reader);
          const reopened = {
            pageIndex: again.reader.state.get().pageIndex === beforePage,
            scroll:
              after?.pageIndex === before.pageIndex &&
              Math.abs(after.top - before.top) < 2,
            zoom: again.reader.state.get().zoom,
          };

          const history = await open(navigation, "#page=6");
          const { leaf } = history.view;
          const opened = history.reader.state.get().pageIndex;
          app.workspace.setActiveLeaf(leaf, { focus: true });
          await app.workspace.openLinkText("chrome.pdf", "");
          const readerIn = (path: string) => {
            const reader = page.reader.readerOf(leaf.view);
            return reader &&
              (leaf.view as { file?: { path: string } | null }).file?.path ===
                path &&
              reader.state.get().status === "ready"
              ? reader
              : null;
          };
          await page.until("the link to chrome.pdf", () => readerIn(chrome));
          app.commands.executeCommandById("app:go-back");
          const back = await page.until("back to navigation.pdf", () =>
            readerIn(navigation),
          );
          await back.settled();
          const backPage = back.state.get().pageIndex;
          app.commands.executeCommandById("app:go-forward");
          await page.until("forward to chrome.pdf", () => readerIn(chrome));

          const spreadFile = await open(chrome);
          spreadFile.reader.set({ spread: "odd" });
          await spreadFile.reader.settled();
          const sameFile = await open(chrome);
          const otherFile = await open(navigation);
          return {
            reopened,
            history: { opened, backPage },
            spread: {
              sameFile: sameFile.reader.state.get().spread,
              otherFile: otherFile.reader.state.get().spread,
            },
          };
        },
        {
          navigation: "attachments/pdf-reader/navigation.pdf",
          chrome: "attachments/pdf-reader/chrome.pdf",
        },
        { timeoutMs: 60_000 },
      );
      expect(state).toEqual({
        reopened: {
          pageIndex: true,
          scroll: true,
          zoom: "page-width",
        },
        history: { opened: 5, backPage: 5 },
        spread: { sameFile: "odd", otherFile: "none" },
      });
    });

    it("keeps the page and the place on it when a tab with pages of many sizes moves to a new window and back, and when its file changes", async () => {
      // pdf.js knows the size of a page only when it draws it. At the right edge of these pages the page beside it is in view, so the reader settles with the size of both.
      const targets = [
        { pageIndex: 2, left: 88, top: 125 },
        { pageIndex: 4, left: 548, top: 700 },
      ];
      const places = await obRun(
        vaultId,
        async ({ app, page }, { path, targets }) => {
          await using cleanup = new AsyncDisposableStack();
          const file = app.vault.getFileByPath(path)!;
          const view = await page.reader.openNew(cleanup, file, {
            pane: "tab",
          });
          const { leaf } = view;
          const home = leaf.parent as TabGroup;
          // Obsidian removes a tab group with its last tab.
          const stays = app.workspace.getLeaf("tab");
          cleanup.defer(() => stays.detach());
          app.workspace.setActiveLeaf(leaf, { focus: true });
          const reader = await page.until("the reader", () => view.reader);
          await reader.whenReady();
          cleanup.defer(() => reader.set({ spread: "none" }));
          reader.set({ zoom: 1.5, spread: "odd" });
          const settled = async () => {
            await reader.settled();
            return page.reader.pdfPointAtUpperEdge(reader);
          };
          const after = async (act: () => void | Promise<void>) => {
            await using step = new AsyncDisposableStack();
            const ready = new Promise<void>((resolve) => {
              step.defer(reader.on("ready", () => resolve()));
            });
            await act();
            await ready;
            return {
              ...(await settled()),
              inNewWindow: reader.root.win !== window,
            };
          };
          const results = [];
          for (const { pageIndex, left, top } of targets) {
            // Obsidian puts a moved tab back at the offset of its last scroll event.
            const scrolled = new Promise<void>((resolve) =>
              reader.container.addEventListener("scroll", () => resolve(), {
                once: true,
              }),
            );
            await reader.navigate(
              `#page=${pageIndex + 1}&offset=${left},${top},0`,
            );
            await scrolled;
            results.push({
              before: await settled(),
              out: await after(() => {
                app.workspace.moveLeafToPopout(leaf);
              }),
              back: await after(() => page.moveTab(leaf, home)),
              reloaded: await after(async () =>
                app.vault.modifyBinary(file, await app.vault.readBinary(file)),
              ),
            });
          }
          return results;
        },
        { path: PDF_PATH, targets },
        { timeoutMs: 60_000 },
      );
      expect(places).toEqual(
        targets.map(({ pageIndex, top }, index) => {
          const kept = near({ pageIndex, x: places[index]!.before.x, y: top });
          return {
            before: kept,
            out: { ...kept, inNewWindow: true },
            back: { ...kept, inNewWindow: false },
            reloaded: { ...kept, inNewWindow: false },
          };
        }),
      );
    });

    it("keeps the page and the place on it when its pane is split down and right, and its tab moves to another pane and back", async () => {
      const { before, ...after } = await obRun(
        vaultId,
        async ({ app, page }, { path }) => {
          await using cleanup = new AsyncDisposableStack();
          const view = await page.reader.openNew(
            cleanup,
            app.vault.getFileByPath(path)!,
            { pane: "tab" },
          );
          const { leaf } = view;
          const home = leaf.parent as TabGroup;
          // Obsidian removes a tab group with its last tab.
          const stays = app.workspace.getLeaf("tab");
          cleanup.defer(() => stays.detach());
          app.workspace.setActiveLeaf(leaf, { focus: true });
          const reader = await page.until("the reader", () => view.reader);
          await reader.whenReady();
          reader.set({ zoom: 1.5 });
          await reader.navigate({ pageIndex: 2, top: 400 });
          await reader.settled();
          const laidOut = () =>
            new Promise<void>((resolve) => {
              const observer = new ResizeObserver(() => {
                observer.disconnect();
                resolve();
              });
              observer.observe(reader.container);
            });
          const after = async (act: () => void) => {
            act();
            await laidOut();
            await reader.settled();
            return page.reader.pdfPointAtUpperEdge(reader);
          };
          const split = (direction: "horizontal" | "vertical") => () => {
            app.workspace.setActiveLeaf(leaf, { focus: true });
            app.commands.executeCommandById(`workspace:split-${direction}`);
          };
          const before = page.reader.pdfPointAtUpperEdge(reader);
          const down = await after(split("horizontal"));
          const right = await after(split("vertical"));
          const other = await page.until("the reader of the split pane", () =>
            page.reader.views().find((shown) => shown.leaf.parent !== home),
          );
          return {
            before,
            down,
            right,
            otherPane: await after(() =>
              page.moveTab(leaf, other.leaf.parent as TabGroup),
            ),
            back: await after(() => page.moveTab(leaf, home)),
          };
        },
        { path: PDF_PATH },
        { timeoutMs: 30_000 },
      );
      const kept = near(before);
      expect(before.pageIndex).toBe(2);
      expect(after).toEqual({
        down: kept,
        right: kept,
        otherPane: kept,
        back: kept,
      });
    });

    it("opens a PDF straight in a new window with one load and no error", async () => {
      const opened = await obRun(
        vaultId,
        async ({ app, page }, { path, openings }) => {
          await using cleanup = new AsyncDisposableStack();
          const errors: string[] = [];
          const failed = ({ reason }: PromiseRejectionEvent) =>
            errors.push(String(reason));
          window.addEventListener("unhandledrejection", failed);
          cleanup.defer(() =>
            window.removeEventListener("unhandledrejection", failed),
          );
          const file = app.vault.getFileByPath(path)!;
          let moves = 0;
          let ready = 0;
          for (let count = 0; count < openings; count++) {
            await using opening = new AsyncDisposableStack();
            const view = await page.reader.openNew(opening, file, {
              pane: "window",
            });
            const reader = await page.until("the reader", () => view.reader);
            opening.defer(reader.on("window-migrated", () => moves++));
            await reader.whenReady();
            await reader.settled();
            if (reader.root.win !== window) ready++;
          }
          return { ready, moves, errors };
        },
        { path: CHROME_PDF, openings: 24 },
        { timeoutMs: 60_000 },
      );
      expect(opened).toEqual({ ready: 24, moves: 0, errors: [] });
    });

    it("selects text with a drag in a Live Preview embed, in the last line of an embed in a narrow pane and in a canvas card, and leaves the cursor and the card in place (E-15, E-16)", async () => {
      await raiseWindow(vaultId);
      const embedded = await obRun(
        vaultId,
        async ({ app, page }, { note, narrowNote, canvasFile }) => {
          await using cleanup = new AsyncDisposableStack();
          await page.reader.withTakeover(cleanup, true);
          const leaves = new Set<{ detach(): void }>();
          cleanup.defer(() => {
            for (const leaf of leaves) leaf.detach();
          });
          const { win } = app.workspace.containerEl;
          const contents = (
            win as Window & {
              electronWindow: {
                webContents: { sendInputEvent(event: object): void };
              };
            }
          ).electronWindow.webContents;
          const zoom = (
            require("electron") as { webFrame: { getZoomFactor(): number } }
          ).webFrame.getZoomFactor();
          const dragAcross = async (span: HTMLElement) => {
            const box = span.getBoundingClientRect();
            const horizontal = box.width >= box.height;
            const x = box.left + box.width / 2;
            const y = box.top + box.height / 2;
            const spanLength = (horizontal ? box.width : box.height) - 4;
            const at = (fraction: number) => ({
              x: Math.round(
                (x + (horizontal ? spanLength * fraction : 0)) * zoom,
              ),
              y: Math.round(
                (y + (horizontal ? 0 : spanLength * fraction)) * zoom,
              ),
            });
            const up = new Promise<void>((resolve) =>
              win.addEventListener("mouseup", () => resolve(), {
                once: true,
                capture: true,
              }),
            );
            win.getSelection()?.removeAllRanges();
            contents.sendInputEvent({
              type: "mouseDown",
              ...at(-0.5),
              button: "left",
              clickCount: 1,
            });
            for (let step = 1; step <= 10; step++)
              contents.sendInputEvent({
                type: "mouseMove",
                ...at(step / 10 - 0.5),
                button: "left",
                modifiers: ["leftButtonDown"],
              });
            contents.sendInputEvent({
              type: "mouseUp",
              ...at(0.5),
              button: "left",
              clickCount: 1,
            });
            await up;
            return win.getSelection()?.toString().trim() ?? "";
          };
          const dragText = async (root: HTMLElement) => {
            const span = await page.until(
              "the reader's text",
              () =>
                [...root.querySelectorAll<HTMLElement>(".textLayer span")].find(
                  (candidate) => {
                    if ((candidate.textContent?.trim().length ?? 0) <= 8)
                      return false;
                    const box = candidate.getBoundingClientRect();
                    return (
                      Math.max(box.width, box.height) > 20 &&
                      candidate.ownerDocument.elementFromPoint(
                        box.left + box.width / 2,
                        box.top + box.height / 2,
                      ) === candidate
                    );
                  },
                ),
              10000,
            );
            await dragAcross(span);
          };
          const dragLastLine = async (root: HTMLElement) => {
            let seen: Record<string, number | boolean | null> = {};
            const last = await page
              .until(
                "the end of page 2 in the embed of the narrow pane",
                () => {
                  const embed = root.querySelector(
                    ".markdown-preview-view .pdf-embed .zpr-root",
                  );
                  const sheet = embed?.querySelector(
                    '.page[data-page-number="2"]',
                  );
                  seen = {
                    embedWidth: embed?.clientWidth ?? null,
                    page2: Boolean(sheet),
                  };
                  if (!embed || !sheet || embed.clientWidth >= 500) return null;
                  const below =
                    sheet.getBoundingClientRect().bottom -
                    embed.getBoundingClientRect().bottom;
                  const words = [
                    ...sheet.querySelectorAll<HTMLElement>(".textLayer span"),
                  ].map((span) => ({
                    span,
                    box: span.getBoundingClientRect(),
                  }));
                  seen = { ...seen, below, words: words.length };
                  if (below > 1) return null;
                  const lowest = Math.max(
                    ...words.map(({ box }) => box.bottom),
                  );
                  return words
                    .filter(({ box }) => box.bottom > lowest - box.height)
                    .toSorted((a, b) => b.box.width - a.box.width)[0]?.span;
                },
                10000,
              )
              .catch((error: unknown) => {
                throw new Error(
                  `${error instanceof Error ? error.message : String(error)}: ${JSON.stringify(seen)}`,
                );
              });
            await dragAcross(last);
          };
          const selected = () =>
            (win.getSelection()?.toString().trim().length ?? 0) > 0;

          const noteLeaf = app.workspace.getLeaf("tab");
          leaves.add(noteLeaf);
          await noteLeaf.setViewState({
            type: "markdown",
            state: { file: note, mode: "source", source: false },
            active: true,
          });
          const root = noteLeaf.view.containerEl;
          const editor = (
            noteLeaf.view as typeof noteLeaf.view & {
              editor: {
                setCursor(line: number, ch: number): void;
                getCursor(): { line: number; ch: number };
              };
            }
          ).editor;
          const scroller = root.querySelector<HTMLElement>(".cm-scroller")!;
          editor.setCursor(0, 0);
          const cursor = await page.until("the cursor to settle", () => {
            const { line, ch } = editor.getCursor();
            return JSON.stringify({ line, ch });
          });
          const live = await page.until(
            "the Live Preview embed",
            () => {
              const found = root.querySelector<HTMLElement>(
                '.markdown-source-view .pdf-embed[src="excerpt-rendering.pdf"] .zpr-root[data-zpr-kind="embed"]',
              );
              if (!found) scroller.scrollTop += scroller.clientHeight / 2;
              return found;
            },
            10000,
          );
          await page.until(
            "the text of the embed, in the middle of the note",
            () => {
              const text = live.querySelector(".textLayer span");
              live.scrollIntoView({ block: "center", behavior: "instant" });
              return text;
            },
            10000,
          );
          await dragText(live);
          const livePreview = {
            selected: selected(),
            cursorKept:
              JSON.stringify({
                line: editor.getCursor().line,
                ch: editor.getCursor().ch,
              }) === cursor,
            stillEmbedded: live.isConnected,
          };

          const paper = await app.vault.create(
            narrowNote,
            "![[rougier-2014.pdf#page=2]]",
          );
          cleanup.defer(() => app.vault.delete(paper));
          await page.hideSidebars(cleanup);
          const narrowLeaf = app.workspace.getLeaf("split", "vertical");
          leaves.add(narrowLeaf);
          interface Pane {
            readonly containerEl: HTMLElement;
            setDimension(share: number): void;
          }
          const pane = narrowLeaf.parent as typeof narrowLeaf.parent & Pane;
          const { children: panes } = narrowLeaf.parent
            .parent as typeof narrowLeaf.parent.parent & {
            readonly children: readonly Pane[];
          };
          const narrowWidth = 490;
          const room = panes.reduce(
            (sum, { containerEl }) => sum + containerEl.offsetWidth,
            0,
          );
          const rest = room - pane.containerEl.offsetWidth;
          for (const other of panes)
            other.setDimension(
              other === pane
                ? (100 * narrowWidth) / room
                : (100 * (room - narrowWidth) * other.containerEl.offsetWidth) /
                    (room * rest),
            );
          await narrowLeaf.setViewState({
            type: "markdown",
            state: { file: narrowNote, mode: "preview" },
            active: true,
          });
          await dragLastLine(narrowLeaf.view.containerEl);
          const narrow = { lastLineSelected: selected() };
          narrowLeaf.detach();

          const canvasLeaf = app.workspace.getLeaf("tab");
          leaves.add(canvasLeaf);
          await canvasLeaf.openFile(app.vault.getFileByPath(canvasFile)!);
          const card = await page.until(
            "the canvas card's reader",
            () =>
              canvasLeaf.view.containerEl.querySelector<HTMLElement>(
                '.canvas-node .zpr-root[data-zpr-kind="canvas"]',
              ),
            10000,
          );
          interface CardNode {
            readonly x: number;
            readonly y: number;
            readonly nodeEl: HTMLElement;
            readonly isFocused: boolean;
          }
          const board = (
            canvasLeaf.view as typeof canvasLeaf.view & {
              canvas: { nodes: Map<string, CardNode> };
            }
          ).canvas;
          const cardNode = [...board.nodes.values()].find((candidate) =>
            candidate.nodeEl.contains(card),
          )!;
          const placed = { x: cardNode.x, y: cardNode.y };
          await page.trusted(win).click(card);
          const focused = await page.until(
            "the focused card",
            () => cardNode.isFocused,
          );
          await dragText(card);
          const canvas = {
            focused,
            selected: selected(),
            moved: { x: cardNode.x - placed.x, y: cardNode.y - placed.y },
          };

          await page.reader.setTakeover(false);
          const after = app.workspace.getLeaf("tab");
          leaves.add(after);
          await after.setViewState({
            type: "markdown",
            state: { file: note, mode: "preview" },
            active: true,
          });
          const obsidianEmbed = await page.until(
            "Obsidian's own embed",
            () => {
              const view = after.view.containerEl.querySelector<HTMLElement>(
                ".markdown-preview-view",
              )!;
              const found = view.querySelector<HTMLElement>(
                '.internal-embed.pdf-embed[src="excerpt-rendering.pdf"]',
              );
              if (!found) view.scrollTop += view.clientHeight / 2;
              return found?.querySelector(".pdf-container, .pdf-toolbar")
                ? found
                : null;
            },
            10000,
          );
          return {
            livePreview,
            narrow,
            canvas,
            restored: obsidianEmbed.querySelector(".zpr-root") === null,
          };
        },
        {
          note: "pdf-reader-embeds.md",
          narrowNote: "pdf-reader-embeds-narrow.md",
          canvasFile: "pdf-reader-embeds.canvas",
        },
        { timeoutMs: 60_000 },
      );
      expect(embedded).toEqual({
        livePreview: {
          selected: true,
          cursorKept: true,
          stillEmbedded: true,
        },
        narrow: { lastLineSelected: true },
        canvas: { focused: true, selected: true, moved: { x: 0, y: 0 } },
        restored: true,
      });
    });

    it("follows the theme until the user chooses, keeps Adapt to theme for the next reader, and paints the pages again for each theme change, also in a background tab (E-13, R-4)", async () => {
      const themed = await obRun(
        vaultId,
        async ({ app, page }, { path }) => {
          await using cleanup = new AsyncDisposableStack();
          const stored = ["positions", "sidebar", "find-options", "themed"].map(
            (key) =>
              [
                key,
                app.loadLocalStorage(`${page.reader.viewType}:${key}`),
              ] as const,
          );
          cleanup.defer(() => {
            for (const [key, value] of stored)
              app.saveLocalStorage(
                `${page.reader.viewType}:${key}`,
                value ?? null,
              );
          });
          cleanup.defer(() => {
            for (const leaf of app.workspace.getLeavesOfType(
              page.reader.viewType,
            ))
              leaf.detach();
          });
          app.saveLocalStorage(`${page.reader.viewType}:themed`, null);
          const theme = app.vault.getConfig("theme");
          cleanup.defer(() => app.changeTheme(theme));
          app.changeTheme("obsidian");
          const file = app.vault.getFileByPath(path)!;
          const open = async () => {
            const known = new Set(page.reader.views());
            await page.reader.open(file, { pane: "tab" });
            const view = page.reader
              .views()
              .find((v) => v.file === file && !known.has(v))!;
            const reader = await page.until("the reader", () => view.reader);
            await reader.whenReady();
            await reader.whenRendered(0);
            await reader.settled();
            return { view, reader };
          };
          const read = (reader: (typeof first)["reader"]) => ({
            themed: reader.state.get().themed,
            inverted: reader.root.hasAttribute("data-zpr-inverted"),
          });
          const first = await open();
          const unchosenDark = read(first.reader);
          app.changeTheme("moonstone");
          await page.until(
            "the light theme",
            () => !first.reader.root.hasAttribute("data-zpr-inverted"),
          );
          await first.reader.settled();
          const unchosenLight = {
            ...read(first.reader),
            kept: page.reader.stored("themed") !== undefined,
          };
          first.reader.set({ themed: true });
          await first.reader.settled();
          const light = read(first.reader);
          let painted = 0;
          cleanup.defer(
            first.reader.on("page-rendered", ({ page: drawn }) => {
              if (drawn.pageIndex === 0) painted++;
            }),
          );
          app.changeTheme("obsidian");
          await page.until("the dark theme", () =>
            first.reader.root.hasAttribute("data-zpr-inverted"),
          );
          await page.until("page 1 painted again", () => painted > 0);
          await first.reader.settled();
          const dark = read(first.reader);
          const next = await open();
          await page.until(
            "the first reader tab in the background",
            () => first.reader.container.clientHeight === 0,
          );
          const nextRead = read(next.reader);
          painted = 0;
          app.changeTheme("moonstone");
          await page.until(
            "the light theme in the background tab",
            () => !first.reader.root.hasAttribute("data-zpr-inverted"),
          );
          app.workspace.setActiveLeaf(first.view.leaf);
          await page.until(
            "the first reader tab in front",
            () => first.reader.container.clientHeight > 0,
          );
          await page.until("page 1 painted again in front", () => painted > 0);
          await first.reader.settled();
          return {
            unchosenDark,
            unchosenLight,
            light,
            dark,
            next: nextRead,
            back: read(first.reader),
            kept: page.reader.stored("themed") === true,
          };
        },
        { path: "attachments/pdf-reader/chrome.pdf" },
        { timeoutMs: 30_000 },
      );
      expect(themed).toEqual({
        unchosenDark: { themed: true, inverted: true },
        unchosenLight: { themed: false, inverted: false, kept: false },
        light: { themed: true, inverted: false },
        dark: { themed: true, inverted: true },
        next: { themed: true, inverted: true },
        back: { themed: true, inverted: false },
        kept: true,
      });
    });

    it("keeps Adapt to theme off in a dark theme after a reload (E-13)", async () => {
      await using cleanup = new AsyncDisposableStack();
      const before = await obRun(vaultId, ({ app, page }) => {
        const key = `${page.reader.viewType}:themed`;
        const value = JSON.stringify(app.loadLocalStorage(key));
        app.saveLocalStorage(key, null);
        return { key, value, theme: app.vault.getConfig("theme") };
      });
      cleanup.defer(async () => {
        await obRun(
          vaultId,
          ({ app }, { key, value, theme }) => {
            app.saveLocalStorage(key, JSON.parse(value));
            app.changeTheme(theme);
          },
          before,
        );
      });
      const openInDark = (turnOff: boolean) =>
        obRun(
          vaultId,
          async ({ app, page }, { path, turnOff }) => {
            await using cleanup = new AsyncDisposableStack();
            app.changeTheme("obsidian");
            const file = app.vault.getFileByPath(path)!;
            const view = await page.reader.openNew(cleanup, file, {
              pane: "tab",
            });
            const reader = await page.until("the reader", () => view.reader);
            await reader.whenReady();
            await reader.settled();
            if (turnOff) reader.set({ themed: false });
            await reader.settled();
            return {
              dark: document.body.hasClass("theme-dark"),
              themed: reader.state.get().themed,
              inverted: reader.root.hasAttribute("data-zpr-inverted"),
            };
          },
          { path: CHROME_PDF, turnOff },
          { timeoutMs: 30_000 },
        );
      const off = { dark: true, themed: false, inverted: false };
      expect(await openInDark(true)).toEqual(off);
      await reloadWindow(vaultId);
      expect(await openInDark(false)).toEqual(off);
    });

    it.each(["main", "pop-out"] as const)(
      "follows each change of the theme and of a CSS snippet in the %s window until the user chooses (E-13)",
      async (host) => {
        const followed = await obRun(
          vaultId,
          async ({ app, page }, { path, host }) => {
            await using cleanup = new AsyncDisposableStack();
            const key = `${page.reader.viewType}:themed`;
            const stored = app.loadLocalStorage(key);
            cleanup.defer(() => app.saveLocalStorage(key, stored ?? null));
            app.saveLocalStorage(key, null);
            const theme = app.vault.getConfig("theme");
            cleanup.defer(() => app.changeTheme(theme));
            app.changeTheme("obsidian");
            const { adapter } = app.vault;
            const snippet = "white-paper";
            const snippetPath = app.customCss.getSnippetPath(snippet);
            const folder = app.customCss.getSnippetsFolder();
            if (!(await adapter.exists(folder))) {
              cleanup.defer(() => adapter.rmdir(folder, true));
              await adapter.mkdir(folder);
            }
            cleanup.defer(async () => {
              app.customCss.setCssEnabledStatus(snippet, false);
              await adapter.remove(snippetPath);
              await app.customCss.readSnippets();
            });
            await adapter.write(
              snippetPath,
              "body { --pdf-page-background: #fff; }",
            );
            await app.customCss.readSnippets();

            const file = app.vault.getFileByPath(path)!;
            const view = await page.reader.openNew(cleanup, file, {
              pane: "tab",
            });
            const reader = await page.until("the reader", () => view.reader);
            await reader.whenReady();
            await reader.settled();
            if (host === "pop-out") {
              app.workspace.moveLeafToPopout(view.leaf);
              await page.until(
                "the reader in a pop-out window",
                () => reader.root.win !== window,
              );
              await reader.whenReady();
            }
            let changes = 0;
            const ref = app.workspace.on("css-change", () => changes++);
            cleanup.defer(() => app.workspace.offref(ref));
            const after = async (what: string, change: () => void) => {
              changes = 0;
              change();
              await page.until(what, () => changes > 0);
              await reader.settled();
              const canvas = await page.until(
                "page 1",
                () =>
                  reader.pageAt(0)?.rendered &&
                  reader.root.querySelector<HTMLCanvasElement>(".page canvas"),
              );
              const [red = 0] = canvas
                .getContext("2d")!
                .getImageData(3, 3, 1, 1).data;
              return {
                themed: reader.state.get().themed,
                page: red < 128 ? "dark" : "light",
              };
            };
            const setSnippet = (on: boolean) => () =>
              app.customCss.setCssEnabledStatus(snippet, on);
            const toLight = () => app.changeTheme("moonstone");
            const toDark = () => app.changeTheme("obsidian");
            return {
              light: await after("the light theme", toLight),
              dark: await after("the dark theme", toDark),
              lightAgain: await after("the light theme", toLight),
              darkAgain: await after("the dark theme", toDark),
              snippetOn: await after("the snippet", setSnippet(true)),
              snippetOff: await after("no snippet", setSnippet(false)),
            };
          },
          { path: CHROME_PDF, host },
          { timeoutMs: 30_000 },
        );
        const light = { themed: false, page: "light" };
        const dark = { themed: true, page: "dark" };
        expect(followed).toEqual({
          light,
          dark,
          lightAgain: light,
          darkAgain: dark,
          snippetOn: light,
          snippetOff: dark,
        });
      },
    );

    it("asks for the password of a locked PDF and opens it with that password (E-14)", async () => {
      const unlocked = await obRun(
        vaultId,
        async ({ app, page }, { path }) => {
          await using cleanup = new AsyncDisposableStack();
          const file = app.vault.getFileByPath(path)!;
          const view = await page.reader.openNew(cleanup, file, {
            pane: "tab",
          });
          const reader = await page.until("the reader", () => view.reader);
          const prompt = await page.until(
            "the password prompt",
            () =>
              reader.state.get().status === "password" &&
              reader.root.querySelector("[data-zpr-part='password']"),
            10000,
          );
          reader.root.querySelector<HTMLInputElement>(
            "[data-zpr-part='password-input']",
          )!.value = "zotlit";
          reader.root
            .querySelector<HTMLButtonElement>(
              "[data-zpr-part='password-open']",
            )!
            .click();
          const opened = (await reader.whenReady()) !== null;
          const promptGone = await page.until(
            "the password prompt to close",
            () => !reader.root.querySelector("[data-zpr-part='password']"),
          );
          return {
            prompted: prompt !== null,
            opened,
            status: reader.state.get().status,
            pageCount: reader.state.get().pageCount > 0,
            promptGone,
          };
        },
        { path: "attachments/pdf-reader/password.pdf" },
        { timeoutMs: 30_000 },
      );
      expect(unlocked).toEqual({
        prompted: true,
        opened: true,
        status: "ready",
        pageCount: true,
        promptGone: true,
      });
    });

    it("renders the 14 standard fonts, and JBIG2 and JPX images, with no request for Obsidian's PDF.js files (E-17, E-22)", async () => {
      const rendered = await obRun(
        vaultId,
        async ({ app, page }, { fonts, jbig2, jpx }) => {
          await using cleanup = new AsyncDisposableStack();
          const stored = ["positions", "sidebar", "find-options", "themed"].map(
            (key) =>
              [
                key,
                app.loadLocalStorage(`${page.reader.viewType}:${key}`),
              ] as const,
          );
          cleanup.defer(() => {
            for (const [key, value] of stored)
              app.saveLocalStorage(
                `${page.reader.viewType}:${key}`,
                value ?? null,
              );
          });
          cleanup.defer(() => {
            for (const leaf of app.workspace.getLeavesOfType(
              page.reader.viewType,
            ))
              leaf.detach();
          });
          const requests: string[] = [];
          const original = window.fetch;
          cleanup.defer(() => {
            window.fetch = original;
          });
          window.fetch = (input, init) => {
            const url = input instanceof Request ? input.url : input.toString();
            if (url.includes("/lib/pdfjs/")) requests.push(url);
            return original(input, init);
          };
          const open = async (path: string) => {
            const file = app.vault.getFileByPath(path)!;
            await page.reader.open(file, { pane: "tab" });
            const view = page.reader.views().find((v) => v.file === file)!;
            const reader = await page.until("the reader", () => view.reader);
            await reader.whenReady();
            await reader.settled();
            return (await reader.whenRendered(0))!;
          };
          const pixels = (canvas: HTMLCanvasElement) => {
            const data = canvas
              .getContext("2d", { willReadFrequently: true })!
              .getImageData(0, 0, canvas.width, canvas.height).data;
            let dark = 0;
            let grey = 0;
            for (let index = 0; index < data.length; index += 4) {
              const value = data[index]!;
              if (data[index + 3] === 0) continue;
              if (value < 64) dark++;
              else if (value > 112 && value < 144) grey++;
            }
            return { dark, grey };
          };
          const fontPage = await open(fonts);
          const lines =
            fontPage.div.querySelectorAll(".textLayer span").length >= 14;
          const jbig2Page = await open(jbig2);
          const jpxPage = await open(jpx);
          const canvasOf = (rendered: typeof jbig2Page) =>
            rendered.div.querySelector<HTMLCanvasElement>(
              ".canvasWrapper canvas",
            )!;
          return {
            lines,
            requests,
            jbig2: pixels(canvasOf(jbig2Page)).dark > 100,
            jpx: pixels(canvasOf(jpxPage)).grey > 100,
          };
        },
        {
          fonts: "attachments/pdf-reader/standard-fonts.pdf",
          jbig2: "attachments/pdf-reader/jbig2.pdf",
          jpx: "attachments/pdf-reader/jpx.pdf",
        },
        { timeoutMs: 30_000 },
      );
      expect(rendered).toEqual({
        lines: true,
        requests: [],
        jbig2: true,
        jpx: true,
      });
    });
  });

  describe("the contract probe, a plugin with no Zotero code that reaches the Reader through its API", () => {
    const enableProbe = async (data: ProbeData) => {
      await installReaderProbe(vaultPath);
      await writeProbeData(vaultPath, data);
      await obRun(
        vaultId,
        async ({ app }, { id }) => {
          await app.plugins.loadManifests();
          await app.plugins.enablePlugin(id);
        },
        { id: PROBE_ID },
      );
      return obRunUntil(
        vaultId,
        ({ app }, { id }) => {
          const probe = app.plugins.plugins[id] as
            | ReaderProbePlugin
            | undefined;
          const connection = probe?.connection ?? null;
          if (!connection) return null;
          return {
            state: connection.state,
            reason:
              connection.state === "refused" ? { ...connection.reason } : null,
          };
        },
        { id: PROBE_ID },
        {
          ready: (value) => value !== null,
          what: "the reader probe plugin to connect",
        },
      );
    };

    afterEach(async () => {
      await obRun(
        vaultId,
        async ({ app }, { id }) => {
          if (app.plugins.plugins[id]) await app.plugins.disablePlugin(id);
        },
        { id: PROBE_ID },
      );
      await removeReaderProbe(vaultPath);
    });

    it("the contract probe gets its layer in a Reader tab that was open before it, draws its layer in the Reader's view through a zoom, and scrolls its pages", async () => {
      await installReaderProbe(vaultPath);
      await writeProbeData(vaultPath, {});
      const opened = await obRun(
        vaultId,
        async ({ app, page, reader: handles }, { id, path, layerId }) => {
          await using cleanup = new AsyncDisposableStack();
          const file = app.vault.getFileByPath(path)!;
          const openAtPage2 = async () => {
            const view = await page.reader.openNew(cleanup, file, {
              subpath: "#page=2",
              pane: "tab",
            });
            const reader = await page.until("the reader", () => view.reader);
            await reader.whenReady();
            await reader.whenRendered(1);
            await reader.settled();
            return { view, reader };
          };
          const layerOf = (reader: (typeof early)["reader"]) =>
            reader
              .pageAt(1)
              ?.div.querySelector<HTMLElement>(
                `[data-zpr-layer="${layerId}/${layerId}"]`,
              ) ?? null;
          const early = await openAtPage2();
          await app.plugins.loadManifests();
          await app.plugins.enablePlugin(id);
          const probe = await page.until(
            "the reader probe plugin to connect",
            () =>
              (app.plugins.plugins[id] as ReaderProbePlugin | undefined)
                ?.connection?.state === "connected"
                ? (app.plugins.plugins[id] as ReaderProbePlugin)
                : null,
          );
          const earlyLayer = await page.until(
            "the probe layer in the open tab",
            () => layerOf(early.reader),
          );
          const openBefore = {
            band: earlyLayer.querySelector(".probe-band") !== null,
            attached: probe.attached.find((entry) => entry.kind === "view"),
          };

          const { view, reader } = await openAtPage2();
          const layer = await page.until("the probe layer", () =>
            layerOf(reader),
          );
          const drawn = probe.drawn;
          const repainted = new Promise<void>((resolve) => {
            const off = reader.on("page-rendered", ({ page: painted }) => {
              if (painted.pageIndex !== 1) return;
              off();
              resolve();
            });
          });
          reader.set({ zoom: 2 });
          await repainted;
          await reader.settled();
          const zoomed = layerOf(reader);
          const placeBefore = JSON.stringify(reader.position());
          const steps = view.leaf.history.backHistory.length;
          const scrolled = probe.scrollPages(40);
          const scrollSteps = view.leaf.history.backHistory.length - steps;
          const placeAfter = JSON.stringify(reader.position());
          const beforeJump = reader.container.scrollTop;
          await probe.jump();
          await reader.settled();
          const jumped = Math.abs(reader.container.scrollTop - beforeJump) > 10;
          app.commands.executeCommandById("app:go-back");
          await page.until(
            "the line before the extension jump",
            () => Math.abs(reader.container.scrollTop - beforeJump) < 2,
          );
          return {
            jumped,
            openBefore,
            scrolled,
            scrollSteps,
            placeFollowed: placeAfter !== placeBefore,
            viewType: view.getViewType(),
            sameApi:
              probe.connection?.state === "connected" &&
              probe.connection.api === handles.api,
            attached: probe.attached.at(-1) ?? null,
            band: layer.querySelector(".probe-band") !== null,
            scale: reader.state.get().scale,
            sameLayer: zoomed === layer,
            bandAfterZoom: zoomed?.querySelector(".probe-band") !== null,
            redrawn: probe.drawn > drawn,
          };
        },
        { id: PROBE_ID, path: PDF_PATH, layerId: PROBE_LAYER },
        { timeoutMs: 30_000 },
      );
      expect(opened).toEqual({
        openBefore: {
          band: true,
          attached: { kind: "view", subpath: null, restored: true },
        },
        scrolled: { moved: 40, canvasInReader: true, seesPaper: true },
        scrollSteps: 0,
        placeFollowed: true,
        jumped: true,
        viewType: "zotlit-pdf",
        sameApi: true,
        attached: { kind: "view", subpath: "#page=2", restored: false },
        band: true,
        scale: 2,
        sameLayer: true,
        bandAfterZoom: true,
        redrawn: true,
      });
    });

    it("the contract probe adds one of each contribution, whose content moves with the tab to a pop-out window, and nothing of the probe is left when it disconnects", async () => {
      expect(await enableProbe({})).toMatchObject({ state: "connected" });
      const added = await obRun(
        vaultId,
        async ({ app, page }, { id, path, layerId }) => {
          await using cleanup = new AsyncDisposableStack();
          const probe = app.plugins.plugins[id] as ReaderProbePlugin;
          const file = app.vault.getFileByPath(path)!;
          const view = await page.reader.openNew(cleanup, file, {
            subpath: "#page=2",
            pane: "tab",
          });
          const reader = await page.until("the reader", () => view.reader);
          await reader.whenReady();
          await reader.whenRendered(1);
          const ofProbe = () => ({
            contributions: Object.values(reader.contributed.get()).map(
              (offers) => offers.length,
            ),
            nodes: reader.root.querySelectorAll(
              `[data-zpr-extension="${layerId}"]`,
            ).length,
            layers: reader.root.querySelectorAll(
              `[data-zpr-layer="${layerId}/${layerId}"]`,
            ).length,
          });
          const still = <T>(value: T) => ({
            get: () => value,
            subscribe: () => () => {},
          });
          const [tab] = reader.contributed.get()["sidebar-tab"];
          const place = reader.root.createDiv();
          tab!.value.content.mount(place, {
            form: still("wide"),
            shown: still(true),
          });
          place.querySelector("input")!.value = "typed words";
          await page.takeTool(view, "probe");
          const before = ofProbe();

          app.workspace.moveLeafToPopout(view.leaf);
          await page.until(
            "the content in the pop-out window",
            () => probe.nodes.at(-1) === "popout",
            10_000,
          );
          await page.until(
            "the page layer in the pop-out window",
            () => ofProbe().layers > 0,
            10_000,
          );
          const moved = ofProbe();

          const [provider] = reader.contributed.get().search;
          const rows = await provider!.value.search(
            {
              text: "band",
              caseSensitive: false,
              entireWord: false,
              matchDiacritics: false,
            },
            new AbortController().signal,
          );
          const hand = page.toolInHand(view);
          await app.plugins.disablePlugin(id);
          await page.until(
            "the tools to go with the probe",
            () => !page.readerPart(view, "tools"),
          );
          return {
            before,
            moved,
            hand,
            bar: page.readerPart(view, "tool-bar") !== null,
            rows: rows?.map(({ text }) => text),
            nodes: probe.nodes,
            after: ofProbe(),
          };
        },
        { id: PROBE_ID, path: PDF_PATH, layerId: PROBE_LAYER },
        { timeoutMs: 30_000 },
      );
      const one = {
        contributions: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
        nodes: 1,
        layers: expect.any(Number) as number,
      };
      expect(added).toEqual({
        before: one,
        moved: one,
        hand: "probe",
        bar: false,
        rows: ["band"],
        nodes: [
          "main",
          { saved: "typed words" },
          "unmounted",
          "popout",
          "unmounted",
          { saved: "" },
        ],
        after: {
          contributions: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
          nodes: 0,
          layers: 0,
        },
      });
      expect(added.moved.layers).toBeGreaterThan(0);
    });

    it("removes all of the probe when its tool throws or gives a promise that rejects, and the paper still scrolls", async () => {
      expect(await enableProbe({})).toMatchObject({ state: "connected" });
      for (const fails of ["throws", "rejects"] as const) {
        const left = await obRun(
          vaultId,
          async ({ app, page }, { id, path, layerId, fails }) => {
            await using cleanup = new AsyncDisposableStack();
            const probe = app.plugins.plugins[id] as ReaderProbePlugin;
            const file = app.vault.getFileByPath(path)!;
            const view = await page.reader.openNew(cleanup, file, {
              pane: "tab",
            });
            const reader = await page.until("the reader", () => view.reader);
            await reader.whenReady();
            await reader.settled();
            const [card] = reader.contributed.get().card;
            const still = <T>(value: T) => ({
              get: () => value,
              subscribe: () => () => {},
            });
            card!.value.body.mount(reader.root.createDiv(), {
              form: still("wide"),
              shown: still(true),
            });
            probe.toolFails = fails;
            page.press(page.readerPart(view, "tools"), "Tools");
            await page.until(
              "the reader to drop the probe",
              () => reader.contributed.get().tools.length === 0,
            );
            reader.container.scrollTo({
              top: reader.container.scrollHeight,
              behavior: "instant",
            });
            await page.until(
              "the paper to scroll",
              () => reader.state.get().pageIndex > 0,
            );
            await reader.settled();
            return {
              contributions: Object.values(reader.contributed.get()).flat()
                .length,
              nodes: reader.root.querySelectorAll(
                `[data-zpr-extension="${layerId}"]`,
              ).length,
              layers: reader.root.querySelectorAll(
                `[data-zpr-layer="${layerId}/${layerId}"]`,
              ).length,
              bar: page.readerPart(view, "tool-bar") !== null,
              status: reader.state.get().status,
              text: reader.renderedPages().length > 0,
            };
          },
          { id: PROBE_ID, path: PDF_PATH, layerId: PROBE_LAYER, fails },
          { timeoutMs: 30_000 },
        );
        expect(left, fails).toEqual({
          contributions: 0,
          nodes: 0,
          layers: 0,
          bar: false,
          status: "ready",
          text: true,
        });
      }
    });

    it("takes the tool and puts it down with the keyboard, and moves the bar of the tools with the arrow keys, the mouse and the menu of its grip to an edge that the next PDF keeps", async () => {
      expect(await enableProbe({})).toMatchObject({ state: "connected" });
      const seen = await obRun(
        vaultId,
        async ({ app, page }, { path }) => {
          await using cleanup = new AsyncDisposableStack();
          for (const side of [
            app.workspace.leftSplit,
            app.workspace.rightSplit,
          ]) {
            if (side.collapsed) continue;
            side.collapse();
            cleanup.defer(() => side.expand());
          }
          const file = app.vault.getFileByPath(path)!;
          const open = async () => {
            const view = await page.reader.openNew(cleanup, file, {
              pane: "tab",
            });
            const reader = await page.until("the reader", () => view.reader);
            await reader.whenReady();
            await reader.settled();
            return { view, reader };
          };
          const { view, reader } = await open();
          await page.until("the wide pane", () =>
            page.readerPart(view, "rail"),
          );
          await page.activateMainWindow();
          const { key, drag } = page.trusted(window);
          const bar = () => page.readerPart(view, "tool-bar");
          const grip = () => page.readerPart(view, "tool-grip")!;
          const standsAt = async (edge: string) => {
            await page.until(
              `the bar at the ${edge} edge`,
              () => bar()?.dataset.edge === edge,
            );
            await Promise.all(
              bar()!
                .getAnimations()
                .map(({ finished }) => finished),
            );
          };

          reader.focus();
          const focused = document.activeElement;
          await key("1", ["alt"]);
          await page.until("the tool", () => page.toolInHand(view) === "probe");
          const focusStays = document.activeElement === focused;
          await key("Escape");
          await page.until("the bar to go", () => bar() === null);

          page.readerPart(view, "tools")!.focus();
          await key("Space");
          await page.until("the bar", bar);
          const { pageIndex } = reader.state.get();
          grip().focus();
          await key("Left");
          await standsAt("left");
          const samePage = reader.state.get().pageIndex === pageIndex;

          const from = grip().getBoundingClientRect();
          const paper = reader.container.getBoundingClientRect();
          await drag(
            { x: from.x + from.width / 2, y: from.y + from.height / 2 },
            { x: paper.x + paper.width / 2, y: paper.y + 30 },
          );
          await standsAt("top");
          const noMenu = document.querySelector(".menu") === null;

          const edges = await page.menu("the edges", () =>
            page.press(grip(), "the grip"),
          );
          edges.press("Right");
          await standsAt("right");

          await key("Escape");
          await page.until("the bar to go", () => bar() === null);
          const focusBack =
            document.activeElement === page.readerPart(view, "tools");

          const next = await open();
          page.press(page.readerPart(next.view, "tools"), "Tools");
          const again = await page.until("the bar in the next PDF", () =>
            page.readerPart(next.view, "tool-bar"),
          );
          return {
            focusStays,
            samePage,
            noMenu,
            focusBack,
            again: again.dataset.edge,
          };
        },
        { path: PDF_PATH },
        { timeoutMs: 60_000 },
      );
      expect(seen).toEqual({
        focusStays: true,
        samePage: true,
        noMenu: true,
        focusBack: true,
        again: "right",
      });
    });

    it("makes no reader and asks no source for the hidden tabs that a start restores, a PDF of the vault and a source of another plugin, and opens each once its tab is shown", async () => {
      const types = [READER_VIEW_TYPE, SOURCE_VIEW_TYPE];
      await using cleanup = new AsyncDisposableStack();
      cleanup.defer(async () => {
        await obRun(
          vaultId,
          async ({ app }, { id, types }) => {
            for (const type of types)
              for (const leaf of app.workspace.getLeavesOfType(type))
                leaf.detach();
            app.plugins.enabledPlugins.delete(id);
            await app.plugins.saveConfig();
          },
          { id: PROBE_ID, types },
        );
      });
      await enableProbe({});
      await obRun(
        vaultId,
        async ({ app, reader }, { id, hidden, front }) => {
          app.plugins.enabledPlugins.add(id);
          await app.plugins.saveConfig();
          const api = reader.api!;
          await api.open(app.vault.getFileByPath(hidden)!, { pane: "tab" });
          await api.openPending(
            { key: hidden, name: hidden, owner: id },
            { pane: "tab" },
          );
          await api.open(app.vault.getFileByPath(front)!, { pane: "tab" });
        },
        { id: PROBE_ID, hidden: PDF_PATH, front: CHROME_PDF },
      );
      await reloadWindow(vaultId);
      const started = await obRun(
        vaultId,
        async ({ app, page }, { id, types }) => {
          const probe = app.plugins.plugins[id] as ReaderProbePlugin;
          const reader = await page.until(
            "the reader of the front tab",
            () =>
              page.reader.views().find((view) => view.containerEl.isShown())
                ?.reader,
          );
          await reader.whenReady();
          await reader.settled();
          return {
            deferred: types.map((type) =>
              app.workspace
                .getLeavesOfType(type)
                .map((leaf) => leaf.isDeferred),
            ),
            asked: probe.asked,
          };
        },
        { id: PROBE_ID, types },
        { timeoutMs: 60_000 },
      );
      expect(started).toEqual({
        deferred: [[true, false], [true]],
        asked: [],
      });
      const shown = await obRun(
        vaultId,
        async ({ app, page }, { id, types }) => {
          const drawn: boolean[] = [];
          for (const type of types) {
            const leaf = app.workspace
              .getLeavesOfType(type)
              .find((each) => each.isDeferred)!;
            await app.workspace.revealLeaf(leaf);
            const reader = await page.until(`the reader of ${type}`, () =>
              page.reader.readerOf(leaf.view),
            );
            await reader.whenReady();
            await reader.settled();
            drawn.push(reader.renderedPages().length > 0);
          }
          return {
            drawn,
            asked: (app.plugins.plugins[id] as ReaderProbePlugin).asked,
          };
        },
        { id: PROBE_ID, types },
        { timeoutMs: 60_000 },
      );
      expect(shown).toEqual({ drawn: [true, true], asked: [PDF_PATH] });
    }, 180_000);

    it("refuses a probe that claims version 2, keeps the Reader's tab working, and the probe reports the refusal (I-7)", async () => {
      expect(await enableProbe({ major: 2 })).toEqual({
        state: "refused",
        reason: { outdated: "reader" },
      });
      const shown = await obRun(
        vaultId,
        async ({ app, page }, { id, path, layerId }) => {
          await using cleanup = new AsyncDisposableStack();
          const probe = app.plugins.plugins[id] as ReaderProbePlugin;
          const file = app.vault.getFileByPath(path)!;
          const view = await page.reader.openNew(cleanup, file, {
            subpath: "#page=2",
            pane: "tab",
          });
          const reader = await page.until("the reader", () => view.reader);
          await reader.whenReady();
          await reader.whenRendered(1);
          await reader.settled();
          return {
            viewType: view.getViewType(),
            ours: page.reader.readerOf(view) === reader,
            status: reader.state.get().status,
            pageIndex: reader.state.get().pageIndex,
            text:
              (reader.pageAt(1)?.textLayer?.querySelectorAll("span").length ??
                0) > 0,
            probeLayer:
              reader.root.querySelector(
                `[data-zpr-layer="${layerId}/${layerId}"]`,
              ) !== null,
            attached: probe.attached.length,
          };
        },
        { id: PROBE_ID, path: PDF_PATH, layerId: PROBE_LAYER },
        { timeoutMs: 30_000 },
      );
      expect(shown).toEqual({
        viewType: "zotlit-pdf",
        ours: true,
        status: "ready",
        pageIndex: 1,
        text: true,
        probeLayer: false,
        attached: 0,
      });
    });
  });
});
