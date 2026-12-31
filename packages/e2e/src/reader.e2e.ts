import type { ProbeData } from "#fixtures/reader-probe-plugin/main.ts";
import type ReaderProbePlugin from "#fixtures/reader-probe-plugin/main.ts";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { regex } from "@zotlit/config/regex";
import { PACKS } from "@zotlit/plugin-services/core/managed-binary/resource-pack.ts";
import { discardFixture, getFixtureLayout } from "@zotlit/scripts/fixture";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";

import { prepareRunWindow } from "./background-throttling.ts";
import { obRun, obRunUntil } from "./obsidian-cli.ts";
import type { OpenMenu } from "./page-helpers.ts";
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
];
const PAST_THE_PAGE = {
  path: SAKIMA_PATH,
  subpath: "#page=5&selection=9999,0,9999,4",
  pageIndex: 4,
};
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
        const part = <T extends HTMLElement>(name: string) =>
          reader.root.querySelector<T>(
            `[data-zpr-part="toolbar"] [data-zpr-part="${name}"]`,
          )!;
        const textSpans = () =>
          reader.pageAt(0)?.textLayer?.querySelectorAll("span").length ?? 0;
        const shown = {
          viewType: view.getViewType(),
          pageIndex: reader.state.get().pageIndex,
          text: textSpans() > 0,
          label: reader.state.get().pageLabel,
          count: reader.state.get().pageCount,
        };

        const before = reader.state.get().scale;
        const repainted = new Promise<void>((resolve) => {
          const off = reader.on("page-rendered", ({ page: drawn }) => {
            if (drawn.pageIndex !== 0) return;
            off();
            resolve();
          });
        });
        page.press(part<HTMLButtonElement>("zoom-in"), "the zoom-in button");
        await page.until(
          "the scale to grow",
          () => reader.state.get().scale > before,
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
            first.querySelector<HTMLElement>(
              '[data-zpr-slot="toolbar-end"] [aria-label="More options"]',
            ),
            "the embed's More options",
          ),
        );
        embedMenu.press("Open in new tab");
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

        const link = await scrolledTo("the link to page 3", () =>
          preview.querySelector<HTMLElement>(
            '.internal-link[data-href="excerpt-rendering.pdf#page=3"]',
          ),
        );
        link.scrollIntoView({ block: "center", behavior: "instant" });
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
          linktext: "excerpt-rendering.pdf#page=3",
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

  it("moves an embed's reader with its note into a pop-out window (R-3)", async () => {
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
        return {
          sameRoot: root.isConnected && root.doc === popout.document,
          toPopout: root.win === popout,
        };
      },
      { note: EMBEDS_NOTE },
      { timeoutMs: 30_000 },
    );
    expect(moved).toEqual({ sameRoot: true, toPopout: true });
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

  describe("the Reader's view, its toolbar, sidebar, find, input, links, reading position, theme, embeds and fonts", () => {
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

    it("works its toolbar: sidebar toggle and menu, zoom limits, display menu and page input with page labels (E-2)", async () => {
      const toolbar = await obRun(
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
          const bar = reader.root.querySelector<HTMLElement>(
            '[data-zpr-part="toolbar"]',
          )!;
          const part = <T extends HTMLElement = HTMLButtonElement>(
            name: string,
          ) => bar.querySelector<T>(`[data-zpr-part="${name}"]`)!;
          const menuOf = (name: "sidebar-menu" | "display-menu") =>
            page.menu(name, () => page.press(part(name), name));
          page.press(part("sidebar-toggle"), "the sidebar toggle");
          await page.until(
            "the sidebar to open",
            () => reader.state.get().sidebar.open,
          );
          const toggledOpen = {
            open: reader.state.get().sidebar.open,
            pressed: part("sidebar-toggle").getAttribute("aria-pressed"),
          };
          page.press(part("sidebar-toggle"), "the sidebar toggle");
          await page.until(
            "the sidebar to close",
            () => !reader.state.get().sidebar.open,
          );
          (await menuOf("sidebar-menu")).press("Table of contents");
          await page.until(
            "the outline panel",
            () =>
              reader.state.get().sidebar.open &&
              reader.state.get().sidebar.panel === "outline",
          );

          const pressUntilOff = async (name: string) => {
            const button = part(name);
            for (let presses = 0; presses < 80 && !button.disabled; presses++) {
              const scale = reader.state.get().scale;
              page.press(button, name);
              await page.until(
                `the scale to move from ${scale}`,
                () => reader.state.get().scale !== scale,
              );
            }
            await reader.settled();
            return { scale: reader.state.get().scale, off: button.disabled };
          };
          const zoomedOut = await pressUntilOff("zoom-out");
          const zoomedIn = await pressUntilOff("zoom-in");

          const display: Record<string, string | number | boolean> = {};
          for (const [title, read] of [
            ["Fit width", () => reader.state.get().zoom],
            ["Fit height", () => reader.state.get().zoom],
            ["Two-page (odd)", () => reader.state.get().spread],
            ["Two-page (even)", () => reader.state.get().spread],
            ["Single page", () => reader.state.get().spread],
            ["Adapt to theme", () => reader.state.get().themed],
          ] as const) {
            (await menuOf("display-menu")).press(title);
            await reader.settled();
            display[title] = read();
          }
          (await menuOf("display-menu")).press("Adapt to theme");
          await reader.settled();

          const trigger = part("display-menu");
          const menus = () => activeDocument.querySelectorAll(".menu").length;
          const toggle: number[] = [];
          for (let press = 0; press < 3; press++) {
            const click = () =>
              page.trusted(view.containerEl.win).click(trigger);
            if (press === 1) await click();
            else
              await page.menu(`the display menu at press ${press + 1}`, click);
            await page.until(
              `the display menu after press ${press + 1}`,
              () => menus() > 0 === (press !== 1),
            );
            toggle.push(menus());
          }
          await page.trusted(view.containerEl.win).key("Escape");
          await page.until("the display menu to close", () => menus() === 0);

          const input = () => part<HTMLInputElement>("page-input");
          const label = () => reader.state.get().pageLabel;
          const enter = async (value: string) => {
            const element = input();
            element.focus();
            element.value = value;
            element.dispatchEvent(new Event("change", { bubbles: true }));
            await reader.settled();
            element.blur();
          };
          const labelled = {
            type: input().type,
            value: input().value,
            label: label(),
          };
          await enter("1");
          const byLabel = {
            pageIndex: reader.state.get().pageIndex,
            value: input().value,
            label: label(),
          };
          (await menuOf("display-menu")).press("Show page labels");
          await page.until("the number input", () => input().type === "number");
          await enter("3");
          const byNumber = {
            pageIndex: reader.state.get().pageIndex,
            value: input().value,
            label: label(),
          };
          return {
            toggledOpen,
            zoomedOut,
            zoomedIn,
            display,
            toggle,
            labelled,
            byLabel,
            byNumber,
          };
        },
        { path: "attachments/pdf-reader/chrome.pdf" },
        { timeoutMs: 60_000 },
      );
      expect(toolbar).toEqual({
        toggledOpen: { open: true, pressed: "true" },
        zoomedOut: { scale: 0.1, off: true },
        zoomedIn: { scale: 10, off: true },
        display: {
          "Fit width": "page-width",
          "Fit height": "page-height",
          "Two-page (odd)": "odd",
          "Two-page (even)": "even",
          "Single page": "none",
          "Adapt to theme": true,
        },
        toggle: [1, 0, 1],
        labelled: { type: "text", value: "i", label: "i" },
        byLabel: { pageIndex: 1, value: "1", label: "1" },
        byNumber: { pageIndex: 2, value: "3", label: "2" },
      });
    });

    it("shows thumbnails and the outline in its sidebar, copies their links and resizes (E-5)", async () => {
      const sidebar = await obRun(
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
          const at = (x: number, y: number) => ({
            x: Math.round(x * zoom),
            y: Math.round(y * zoom),
          });
          const rightClick = async (element: Element) => {
            const box = element.getBoundingClientRect();
            const point = at(
              box.left + box.width / 2,
              box.top + box.height / 2,
            );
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
          const contextMenu = (element: Element) =>
            page.menu("the context menu", () => rightClick(element));
          const copyFrom = async (menu: OpenMenu, title: string) => {
            menu.press(title);
            return page.until(`the copied ${title}`, () =>
              win.navigator.clipboard.readText(),
            );
          };
          await win.navigator.clipboard.writeText("");

          reader.set({ sidebar: { open: true, panel: "thumbnails" } });
          const thumbnails = await page.until("three thumbnails", () => {
            const found = [
              ...reader.root.querySelectorAll<HTMLElement>(
                '[data-zpr-part="thumbnail"]',
              ),
            ];
            return found.length === 3 ? found : null;
          });
          await page.until("the thumbnails to paint", () =>
            thumbnails.every((thumbnail) =>
              thumbnail.querySelector("canvas[data-painted]"),
            ),
          );
          const pageLink = await copyFrom(
            await contextMenu(thumbnails[1]!),
            "Copy link to page 2",
          );
          page.press(thumbnails[2], "the third thumbnail");
          await page.until("page 3", () => reader.state.get().pageIndex === 2);
          await reader.settled();
          const current = thumbnails[2]!.getAttribute("aria-current");

          reader.set({ sidebar: { panel: "outline" } });
          const rows = () =>
            [
              ...reader.root.querySelectorAll<HTMLElement>(
                '[data-zpr-part="outline-item"]',
              ),
            ].map((row) => row.hasAttribute("data-active"));
          await page.until("the outline", () => rows().length === 3);
          const before = rows();
          const sidebarMenu = await page.menu("the sidebar menu", () =>
            page.press(
              reader.root.querySelector<HTMLElement>(
                '[data-zpr-part="sidebar-menu"]',
              ),
              "the sidebar menu",
            ),
          );
          sidebarMenu.press("Reveal page in table of contents");
          const revealed = await page.until("the revealed section", () => {
            const outline = rows();
            return outline.includes(true) ? outline : null;
          });
          const introduction = [
            ...reader.root.querySelectorAll<HTMLElement>(
              '[data-zpr-part="outline-item"]',
            ),
          ][0]!;
          const sectionLink = await copyFrom(
            await contextMenu(introduction),
            "Copy link to “Introduction”",
          );

          const handle = reader.root.querySelector<HTMLElement>(
            '[data-zpr-part="sidebar-resizer"]',
          )!;
          const content = reader.root.querySelector<HTMLElement>(
            '[data-zpr-part="content"]',
          )!;
          let width: number | undefined;
          const drag = async (toX: number) => {
            const box = handle.getBoundingClientRect();
            const y = box.top + box.height / 2;
            const fromX = box.left + box.width / 2;
            const up = new Promise<void>((resolve) =>
              win.addEventListener("pointerup", () => resolve(), {
                once: true,
                capture: true,
              }),
            );
            contents.sendInputEvent({
              type: "mouseDown",
              ...at(fromX, y),
              button: "left",
              clickCount: 1,
            });
            for (let step = 1; step <= 8; step++)
              contents.sendInputEvent({
                type: "mouseMove",
                ...at(fromX + ((toX - fromX) * step) / 8, y),
                button: "left",
                modifiers: ["leftButtonDown"],
              });
            contents.sendInputEvent({
              type: "mouseUp",
              ...at(toX, y),
              button: "left",
              clickCount: 1,
            });
            await up;
            return page.until("the stored width", () => {
              const stored = (
                page.reader.stored("sidebar") as { width?: number } | undefined
              )?.width;
              return stored !== undefined &&
                stored !== width &&
                stored === reader.state.get().sidebar.width
                ? stored
                : null;
            });
          };
          const box = content.getBoundingClientRect();
          width = reader.state.get().sidebar.width;
          await drag(box.right - 20);
          const widest = reader.state.get().sidebar.width;
          width = widest;
          await drag(box.left + 20);
          const narrowest = reader.state.get().sidebar.width;
          return {
            pageLink,
            current,
            before,
            revealed,
            sectionLink,
            narrowest,
            wider: widest > narrowest,
          };
        },
        { path: "attachments/pdf-reader/chrome.pdf" },
        { timeoutMs: 60_000 },
      );
      expect(sidebar).toEqual({
        pageLink: "[[chrome.pdf#page=2|chrome, page 2]]",
        current: "page",
        before: [false, false, false],
        revealed: [false, false, true, false],
        sectionLink:
          "[[chrome.pdf#page=1&offset=72,720,0|chrome, Introduction]]",
        narrowest: 140,
        wider: true,
      });
    });

    it("finds text from Mod+F with its options, keys and the 1000 cap, in the other Chinese script and over a page end, and keeps the options (E-6)", async () => {
      const found = await obRun(
        vaultId,
        async ({ app, page }, { chrome, navigation, mockForm, sakima }) => {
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
            app.workspace.setActiveLeaf(view.leaf, { focus: true });
            reader.focus();
            return { view, reader };
          };
          const mod = process.platform === "darwin" ? "meta" : "control";
          const { view, reader } = await open(chrome);
          const { win } = view.containerEl;
          const keys = page.trusted(win);
          const type = async (text: string) => {
            for (const char of text)
              page.input.sendKey(char, { char: true, win });
            await keys.key("Shift");
          };
          const phases = new Set<string>();
          cleanup.defer(
            reader.state.subscribe((state) => {
              phases.add(state.find.phase);
            }),
          );
          const part = <T extends HTMLElement = HTMLElement>(name: string) =>
            reader.root.querySelector<T>(`[data-zpr-part="${name}"]`)!;
          const result = () => {
            const { find } = reader.state.get();
            return {
              phase: find.phase,
              current: find.result?.current ?? null,
              total: find.result?.total ?? null,
            };
          };
          const settle = async (what: string, total: number | null) => {
            await page.until(
              what,
              () =>
                ["found", "not-found"].includes(
                  reader.state.get().find.phase,
                ) &&
                reader.state.get().find.result?.total === (total ?? undefined),
              5000,
            );
            return result();
          };
          const step = async (
            what: string,
            press: () => Promise<void>,
            current: number,
          ) => {
            await press();
            await page.until(
              what,
              () => reader.state.get().find.result?.current === current,
            );
            return reader.state.get().find.result!.current;
          };

          await keys.key("F", [mod]);
          const opened = await page.until(
            "the find bar",
            () =>
              reader.state.get().find.open &&
              part("find-input") === activeDocument.activeElement,
          );
          await type("fox");
          const fox = await settle("4 matches of fox", 4);
          const order = [
            await step("F3", () => keys.key("F3"), 2),
            await step("Shift+F3", () => keys.key("F3", ["shift"]), 1),
            await step("Mod+G", () => keys.key("G", [mod]), 2),
            await step("Mod+Shift+G", () => keys.key("G", [mod, "shift"]), 1),
            await step("Enter", () => keys.key("Return"), 2),
            await step("Shift+Enter", () => keys.key("Return", ["shift"]), 1),
          ];
          const highlighted = view.containerEl.querySelectorAll(
            ".textLayer .highlight",
          ).length;

          page.press(part("find-options"), "Search options");
          const option = (name: string) =>
            page.until(`the ${name} option`, () =>
              reader.root.querySelector<HTMLInputElement>(
                `[data-zpr-option="${name}"]`,
              ),
            );
          page.press(await option("entireWord"), "Whole words");
          const wholeWords = await settle("whole words", 3);
          page.press(part("find-match-case"), "Match case");
          const matchCase = await settle("match case", 2);
          page.press(part("find-match-case"), "Match case");
          page.press(await option("entireWord"), "Whole words");
          await settle("fox again", 4);

          const input = part<HTMLInputElement>("find-input");
          input.focus();
          input.select();
          await type("zebra");
          const zebra = await settle("no zebra", null);
          input.select();
          await type("cafe");
          const cafe = await settle("cafe", 2);
          page.press(await option("matchDiacritics"), "Match diacritics");
          const diacritics = await settle("cafe with diacritics", 1);

          const saved = page.reader.stored("find-options");

          await keys.key("Escape");
          const closed = await page.until(
            "Escape to close the find bar",
            () => !reader.state.get().find.open,
          );

          await keys.key("F", [mod]);
          await page.until(
            "the find input for the composition",
            () => part("find-input") === activeDocument.activeElement,
          );
          const cdp = (
            win as Window & {
              electronWindow: { webContents: import("electron").WebContents };
            }
          ).electronWindow.webContents.debugger;
          if (!cdp.isAttached()) cdp.attach("1.3");
          cleanup.defer(() => {
            if (cdp.isAttached()) cdp.detach();
          });
          const escapes: { composing: boolean; prevented: boolean }[] = [];
          const watch = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
              escapes.push({
                composing: page.input.composing(event),
                prevented: event.defaultPrevented,
              });
            }
          };
          win.addEventListener("keydown", watch);
          cleanup.defer(() => win.removeEventListener("keydown", watch));
          await page.input.composeThenEscape(cdp, "ni");
          const before = reader.state.get().find.result?.current ?? null;
          for (const [key, modifiers] of [
            ["F3", {}],
            ["g", mod === "meta" ? { metaKey: true } : { ctrlKey: true }],
          ] as const) {
            page.input.imeKeydown(input, key, {
              form: "both",
              cancelable: true,
              ...modifiers,
            });
          }
          const composing = {
            open: reader.state.get().find.open,
            escapes,
            kept: (reader.state.get().find.result?.current ?? null) === before,
          };
          await page.input.endComposition(cdp);
          cdp.detach();

          const second = await open(navigation);
          second.reader.set({ find: { open: true, query: "e" } });
          await page.until(
            "the capped count",
            () => second.reader.state.get().find.result?.capped,
            10000,
          );
          const capped = {
            ...second.reader.state.get().find.result!,
            matchDiacritics: second.reader.state.get().find.matchDiacritics,
          };

          const third = await open(mockForm);
          third.reader.set({ find: { open: true, query: "表單" } });
          const otherScript = await page.until(
            "the matches in the other script",
            () => third.reader.state.get().find.result?.total,
          );

          const fourth = await open(sakima);
          fourth.reader.set({
            find: {
              open: true,
              query: "a row of trees. When Sakima was three",
            },
          });
          const selectedOn = (pageNumber: number) =>
            Array.from(
              fourth.view.containerEl.querySelectorAll(
                `.page[data-page-number="${pageNumber}"] .highlight.selected`,
              ),
              ({ textContent }) => textContent,
            ).join("");
          await page.until(
            "the match on both sides of the page end",
            () => selectedOn(2) !== "" && selectedOn(3) !== "",
          );
          const overPageEnd = {
            total: fourth.reader.state.get().find.result?.total,
            selected: [selectedOn(2), selectedOn(3)],
          };
          return {
            opened,
            fox,
            order,
            highlighted: highlighted >= 4,
            wholeWords,
            matchCase,
            zebra,
            cafe,
            diacritics,
            saved: JSON.stringify(saved),
            composing,
            closed,
            pending: phases.has("pending"),
            capped,
            otherScript,
            overPageEnd,
          };
        },
        {
          chrome: "attachments/pdf-reader/chrome.pdf",
          navigation: "attachments/pdf-reader/navigation.pdf",
          mockForm: MOCK_FORM_PATH,
          sakima: SAKIMA_PATH,
        },
        { timeoutMs: 60_000 },
      );
      expect(found).toEqual({
        opened: true,
        fox: { phase: "found", current: 1, total: 4 },
        order: [2, 1, 2, 1, 2, 1],
        highlighted: true,
        wholeWords: { phase: "found", current: 1, total: 3 },
        matchCase: { phase: "found", current: 1, total: 2 },
        zebra: { phase: "not-found", current: null, total: null },
        cafe: { phase: "found", current: 1, total: 2 },
        diacritics: { phase: "found", current: 1, total: 1 },
        saved: JSON.stringify({
          caseSensitive: false,
          highlightAll: true,
          matchDiacritics: true,
          entireWord: false,
        }),
        composing: {
          open: true,
          escapes: [{ composing: true, prevented: false }],
          kept: true,
        },
        closed: true,
        pending: true,
        capped: {
          current: 1,
          total: 1000,
          capped: true,
          matchDiacritics: true,
        },
        otherScript: 29,
        overPageEnd: {
          total: 1,
          selected: ["a row of trees.", "When Sakima was three"],
        },
      });
    });

    it("zooms at the cursor with Ctrl or Command and the wheel and with a pinch, pages with the arrow keys only in a fit mode, keeps one reader for a later link, takes Fit height from the view menu, and closes with Escape (E-7)", async () => {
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
          reader.set({ find: { open: true } });
          await page.until("the find bar", () => reader.state.get().find.open);
          reader.focus();
          const marked = () =>
            reader.root.querySelector('[data-zpr-highlight="annotation"]') !==
            null;
          const highlighted = marked();
          await keys.key("Escape");
          await page.until(
            "Escape to close the find bar",
            () => !reader.state.get().find.open,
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
              cleared: !marked(),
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
        escape: { highlighted: true, cleared: true, fallsThrough: true },
      });
    });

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

    it("follows PDF links, renders a form and an auto-linked URL, and shows and copies a PDF annotation (E-10)", async () => {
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
          await press(...centre(internal), "left");
          await page.until(
            "the internal link to land on page three",
            () => reader.state.get().pageIndex === 2,
          );
          await reader.settled();
          const internalLink = reader.state.get().pageIndex;

          await reader.navigate({ pageIndex: 0 });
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

    it("restores the page, the scroll, the sidebar and the spread of a file, and goes back and forward (E-12)", async () => {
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
          first.reader.set({ sidebar: { open: true, panel: "thumbnails" } });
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
            sidebar: again.reader.state.get().sidebar.open,
            panel: again.reader.state.get().sidebar.panel,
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
          sidebar: true,
          panel: "thumbnails",
          zoom: "page-width",
        },
        history: { opened: 5, backPage: 5 },
        spread: { sameFile: "odd", otherFile: "none" },
      });
    });

    it("keeps the page and the place on it when a tab with pages of many sizes moves to a new window", async () => {
      const places = await obRun(
        vaultId,
        async ({ app, page }, { path }) => {
          await using cleanup = new AsyncDisposableStack();
          const view = await page.reader.openNew(
            cleanup,
            app.vault.getFileByPath(path)!,
            { pane: "tab" },
          );
          const reader = await page.until("the reader", () => view.reader);
          await reader.whenReady();
          reader.set({ zoom: 1.5 });
          await reader.navigate({ pageIndex: 1 });
          await reader.settled();
          const scrolled = new Promise<void>((resolve) =>
            reader.container.addEventListener("scroll", () => resolve(), {
              once: true,
            }),
          );
          reader.container.scrollTop += 300;
          await scrolled;
          const shown = () => {
            const { pageIndex, place } = reader.position()!;
            return { pageIndex, place: place! };
          };
          const before = shown();
          const ready = new Promise<void>((resolve) => {
            cleanup.defer(reader.on("ready", () => resolve()));
          });
          app.workspace.moveLeafToPopout(view.leaf);
          await ready;
          await reader.settled();
          return {
            before,
            after: shown(),
            moved: reader.root.win !== window,
          };
        },
        { path: PDF_PATH },
        { timeoutMs: 30_000 },
      );
      const { left, top } = places.before.place;
      expect(places).toMatchObject({
        before: { pageIndex: 1, place: { pageIndex: 1 } },
        after: {
          pageIndex: 1,
          place: {
            pageIndex: 1,
            left: expect.closeTo(left, 0) as number,
            top: expect.closeTo(top, 0) as number,
          },
        },
        moved: true,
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

    it("selects text with a drag in a Live Preview embed and a canvas card in the reader, and leaves the cursor and the card in place (E-15, E-16)", async () => {
      await raiseWindow(vaultId);
      const embedded = await obRun(
        vaultId,
        async ({ app, page }, { note, canvasFile }) => {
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
          live.scrollIntoView({ block: "center", behavior: "instant" });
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
            canvas,
            restored: obsidianEmbed.querySelector(".zpr-root") === null,
          };
        },
        {
          note: "pdf-reader-embeds.md",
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

    it("the contract probe gets its layer in a Reader tab that was open before it, and draws its layer in the Reader's view through a zoom", async () => {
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
          return {
            openBefore,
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
          await app.plugins.disablePlugin(id);
          return {
            before,
            moved,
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
            const [tools] = reader.contributed.get().tools;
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
            tools!.value[0]!.held(true);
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
          status: "ready",
          text: true,
        });
      }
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
