import type { PagePdfReaderView } from "#page-notes-types.ts";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { MarkdownView, SecretStorage, WorkspaceLeaf } from "obsidian";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { regex } from "@zotlit/config/regex";
import type { LibraryView } from "@zotlit/library-view/obsidian/library/view.ts";
import type { AnnotationView } from "@zotlit/query-views/desktop/annot-view/view.tsx";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";

import type { Rect } from "./camera.ts";
import { clipSettings } from "./clip-settings.ts";
import type { DocsWalk } from "./docs-walk.ts";
import {
  captureRequested,
  closeWelcome,
  holdNotices,
  openDocsWalk,
  readNotices,
  recordRequested,
  watchNotices,
} from "./docs-walk.ts";
import {
  bringToFront,
  DesktopShotSpoiled,
  menuPoint,
  setAppVisible,
} from "./macos-desktop.ts";

import { obRun, obRunUntil } from "#obsidian-cli.ts";
import {
  clickAuthorizationDialog,
  denyAnyAuthorizationDialog,
  waitForAuthorizationDialog,
} from "#paired-zotero.ts";
import { raiseWindow } from "#reader-gestures.ts";
import { isObsidianReachable } from "#vault-script.ts";

const root = await getWorkspaceRoot(import.meta.dirname);
const reachable = await isObsidianReachable(root);
const m = await import("@zotlit/plugin-messages/messages.ts");

const SLUG = "annotate-pdfs-in-obsidian";

const PAPER = {
  key: "DCSNDART",
  attachmentKey: "DCSNDPDF",
  citekey: "sandve2013",
  file: "Sandve et al. - 2013 - Ten Simple Rules for Reproducible Computational Research.pdf",
  annotations: 5,
};
const PASSAGE = {
  page: 2,
  from: "Such manual",
  to: "reproduce.",
  words: "difficult to reproduce.",
};
const COMMENT = "Why I script every change to the survey data.";
const NOTE = `literatures/${PAPER.citekey}.md`;
const YELLOW = "#ffd400";
const NATIVE = process.env.DOCS_WALK_NATIVE === "1";
const PRIVATE = { menuBarFrom: 600 };
const ZOOM = clipSettings().zoom;

type PdfLeaf = WorkspaceLeaf & { view: PagePdfReaderView };
type AnnotationLeaf = WorkspaceLeaf & { view: AnnotationView };
type LibraryLeaf = WorkspaceLeaf & { view: LibraryView };
type NoteLeaf = WorkspaceLeaf & { view: MarkdownView };

interface ZoteroLinks {
  native: Window["open"];
  passed: string[];
}
declare module "../page-helpers.ts" {
  interface PageScratch {
    annotatePdfsLinks?: ZoteroLinks;
  }
}

const STEP = { timeoutMs: 60000 };

const FIND_DIALOG = `(()=>{const all=Services.wm.getEnumerator(null);while(all.hasMoreElements()){const w=all.getNext();if(w.location?.href==='chrome://global/content/commonDialog.xhtml'&&w.document.getElementById('commonDialog'))return w;}return null;})()`;

describe.skipIf(!reachable)(
  "Lesson 2: Read and annotate a paper in Obsidian",
  () => {
    let walk: DocsWalk;
    let noteBefore: string;
    let keysBefore: string[];
    let annotationKey: string;

    async function captureZotero(
      layer: string,
      window: "dialog" | "main",
    ): Promise<void> {
      if (!captureRequested()) return;
      const folder = join(root, ".scratch", "docs-walks", SLUG);
      await mkdir(folder, { recursive: true });
      const path = join(folder, `${layer}.png`);
      const find = window === "main" ? "Zotero.getMainWindow()" : FIND_DIALOG;
      await walk.zotero
        .json<boolean>(`(async()=>{const w=${find};if(!w)throw new Error('no Zotero window');
      const r=w.devicePixelRatio,W=w.innerWidth,H=w.innerHeight;
      const c=w.document.createElementNS('http://www.w3.org/1999/xhtml','canvas');c.width=W*r;c.height=H*r;
      const ctx=c.getContext('2d');ctx.scale(r,r);ctx.drawWindow(w,0,0,W,H,'rgb(255,255,255)');
      const data=atob(c.toDataURL('image/png').split(',')[1]);
      await IOUtils.write(${JSON.stringify(path)},Uint8Array.from(data,ch=>ch.charCodeAt(0)));return true;})()`);
    }

    beforeAll(async () => {
      walk = await openDocsWalk({
        slug: SLUG,
        collection: `learn/${SLUG}`,
        vaultCase: "docs",
      });
      await obRun(
        walk.vaultId,
        async ({ app, zotlit, page }) => {
          await app.plugins.disablePlugin("zotlit");
          (
            app.secretStorage as SecretStorage & {
              deleteSecret(id: string): void;
            }
          ).deleteSecret("zotlit-zotero-write-authorization");
          const links: ZoteroLinks = { native: window.open, passed: [] };
          page.scratch.annotatePdfsLinks = links;
          window.open = function (
            this: Window,
            ...args: Parameters<Window["open"]>
          ) {
            if (String(args[0]).startsWith("zotero:")) {
              links.passed.push(String(args[0]));
              return null;
            }
            return links.native.apply(this, args);
          };
          await app.plugins.enablePlugin("zotlit");
          const services = zotlit.services;
          await services.bridge.runPromise(services.attachmentResolver.indexed);
          app.workspace.leftSplit.collapse();
          const style = document.head.createEl("style");
          style.textContent = `.workspace-leaf-content[data-type="${page.reader.viewType}"] .view-header-title-parent{display:none}`;
        },
        undefined,
        STEP,
      );
      await closeWelcome(walk.vaultId);
      noteBefore = await obRun(
        walk.vaultId,
        async ({ app, zotlit }, { key }) => {
          const hits = await zotlit.services.itemLookup.search("", {
            limit: 100,
          });
          const hit = hits.find((h) => h.item.key === key);
          if (!hit) throw new Error(`no item ${key}`);
          const result = await zotlit.services.noteFeature.createNote(
            (await zotlit.services.itemLookup.item(hit.item.indexedKey))!,
            {},
          );
          if (result.outcome !== "created") throw new Error("note refused");
          return app.vault.read(result.file);
        },
        { key: PAPER.key },
        STEP,
      );
      keysBefore = await walk.zotero.json<string[]>(
        `Zotero.Items.getByLibraryAndKey(1,${JSON.stringify(PAPER.attachmentKey)}).getAnnotations().map(a=>a.key)`,
      );
      expect(keysBefore).toHaveLength(PAPER.annotations);
      await watchNotices(walk.vaultId);
    });

    afterAll(async () => {
      if (walk != null)
        await denyAnyAuthorizationDialog(walk.zotero).catch(() => {});
      await walk?.[Symbol.asyncDispose]();
    });

    it("step 1: open the paper's PDF from its card; annotation tools at the top right are dimmed", async () => {
      await raiseWindow(walk.vaultId);
      const opened = await walk.record("step-1", () =>
        obRun(
          walk.vaultId,
          async ({ app, page }, { paperKey, file, readingOnly }) => {
            const pointer = page.scratch.docsWalkPointer;
            app.commands.executeCommandById("zotlit:open-library-view");
            const el = await page.until(
              "Library View",
              () =>
                (
                  app.workspace.getLeavesOfType("zotlit-library")[0] as
                    | LibraryLeaf
                    | undefined
                )?.view.contentEl,
              20000,
            );
            const row = await page.until(
              "paper row",
              () =>
                el.querySelector<HTMLElement>(
                  `[data-query-item-row="${paperKey}"]`,
                ),
              20000,
            );
            await pointer?.point(row, { inset: 40 });
            page.press(row, "paper row");
            const button = await page.until(
              "Open PDF",
              () =>
                el.querySelector<HTMLElement>(
                  '[data-library-card] [data-library-card-action="pdf"]',
                ),
              10000,
            );
            await pointer?.point(button);
            page.press(button, "Open PDF");
            const pdf = await page.until(
              "PDF tab",
              () =>
                (
                  app.workspace.getLeavesOfType(
                    page.reader.viewType,
                  ) as PdfLeaf[]
                ).find((l) =>
                  decodeURI(l.view.file?.path ?? "").endsWith(file),
                ),
              20000,
            );
            const tools = await page.until(
              "PDF tools",
              () => {
                const t = [
                  ...pdf.view.containerEl.querySelectorAll<HTMLElement>(
                    "[data-zt-tool]",
                  ),
                ];
                return t.length > 0 && t;
              },
              20000,
            );
            const header = await page.until(
              "Reading only",
              () => {
                const side = (
                  app.workspace.getLeavesOfType("zotero-annotation-view")[0] as
                    | AnnotationLeaf
                    | undefined
                )?.view.contentEl;
                const h = side?.querySelector<HTMLElement>(".zt-annot-header");
                return h?.innerText.includes(readingOnly) && h;
              },
              20000,
            );
            const view = pdf.view.containerEl.getBoundingClientRect();
            const box = tools[0]!.getBoundingClientRect();
            await pointer?.look([...tools, header]);
            return {
              tools: tools.map((t) => t.dataset.ztTool),
              disabled: tools.map((t) => t.getAttribute("aria-disabled")),
              tooltip: tools[0]!.getAttribute("aria-label"),
              header: header.innerText,
              fromRight: Math.round(view.right - box.right),
              fromTop: Math.round(box.top - view.top),
              tabWidth: Math.round(view.width),
            };
          },
          {
            paperKey: PAPER.key,
            file: PAPER.file,
            readingOnly: m.annot_view_header_reading_only(),
          },
          STEP,
        ),
      );
      console.log("[walk] tools", JSON.stringify(opened));
      opened.tools.forEach((tool, i) =>
        expect([tool, opened.disabled[i]]).toEqual([
          tool,
          tool === "visibility" ? null : "true",
        ]),
      );
      expect(opened.tooltip).toContain(
        m.capability_authorization_required_detail(),
      );
      expect(opened.header).toContain(m.annot_view_header_reading_only());
      expect(opened.fromRight).toBeLessThan(opened.tabWidth / 2);
      expect(opened.fromTop).toBeLessThan(80);
      await walk.capture("step-1");
      await walk.compose("step-1");
    });

    it("step 2: choose Allow editing, then Always Allow in Zotero, and confirm in Obsidian to enable the tools", async () => {
      const notice = m.notice_zotero_editing_enabled();
      await raiseWindow(walk.vaultId);
      const ask = () =>
        obRun(
          walk.vaultId,
          async ({ app, page }, { file, enable }) => {
            const pointer = page.scratch.docsWalkPointer;
            const side = (
              app.workspace.getLeavesOfType("zotero-annotation-view")[0] as
                | AnnotationLeaf
                | undefined
            )?.view.contentEl;
            const header = await page.stands(
              side?.querySelector<HTMLElement>(".zt-annot-header"),
              "sidebar header",
            );
            await pointer?.point(header);
            page.press(header, "sidebar header");
            const item = await page.until(
              "Allow editing",
              () =>
                [
                  ...document.querySelectorAll<HTMLElement>(".menu .menu-item"),
                ].find((i) => i.innerText === enable),
              5000,
            );
            const menu = [
              ...document.querySelectorAll<HTMLElement>(".menu .menu-item"),
            ].map((i) => i.innerText);
            await pointer?.point(item);
            page.press(item, "Allow editing");
            const pdf = (
              app.workspace.getLeavesOfType(page.reader.viewType) as PdfLeaf[]
            ).find((l) => decodeURI(l.view.file?.path ?? "").endsWith(file))!;
            const status = await page.until(
              "waiting status",
              () =>
                pdf.view.containerEl.querySelector<HTMLElement>(
                  ".zt-pdf-capability",
                )?.innerText,
              10000,
            );
            const shown =
              pdf.view.containerEl.querySelector(".zt-pdf-capability");
            if (shown && pointer) {
              await pointer.look(shown);
              await new Promise((r) => setTimeout(r, 1000));
            }
            return { menu, status };
          },
          { file: PAPER.file, enable: m.capability_enable_editing() },
          STEP,
        );
      const confirmEditing = () => {
        const title = m.modal_zotero_editing_confirm_title();
        const action = m.modal_zotero_editing_confirm_action();
        return obRunUntil(
          walk.vaultId,
          async ({ page }, { title, action }) => {
            const modal = [
              ...activeDocument.querySelectorAll(".modal-container .modal"),
            ].find(
              (el) => el.querySelector(".modal-title")?.textContent === title,
            );
            const button =
              modal &&
              [...modal.querySelectorAll<HTMLButtonElement>("button")].find(
                (el) => el.textContent.trim() === action,
              );
            if (!button) return false;
            await page.scratch.docsWalkPointer?.point(button);
            page.press(button, action);
            return true;
          },
          { title, action },
          { what: `the "${title}" modal to accept a press` },
        );
      };
      const granted = () =>
        obRun(
          walk.vaultId,
          async ({ app, page }, { file }) => {
            const pdf = (
              app.workspace.getLeavesOfType(page.reader.viewType) as PdfLeaf[]
            ).find((l) => decodeURI(l.view.file?.path ?? "").endsWith(file))!;
            const tools = await page.until(
              "tools on",
              () => {
                const t = [
                  ...pdf.view.containerEl.querySelectorAll<HTMLElement>(
                    "[data-zt-tool]",
                  ),
                ];
                return (
                  t.length > 0 &&
                  t.every((x) => x.getAttribute("aria-disabled") !== "true") &&
                  t
                );
              },
              20000,
            );
            const notice = document.querySelector(".notice");
            await page.scratch.docsWalkPointer?.look(
              notice ? [...tools, notice] : tools,
            );
            return tools.map((t) => t.getAttribute("aria-disabled"));
          },
          { file: PAPER.file },
          STEP,
        );
      const readDialog = () =>
        walk.zotero.json<{
          text: string;
          buttons: string[];
          window: Rect;
          alwaysAllow: Rect;
        }>(
          `(()=>{const w=${FIND_DIALOG};const d=w.document.getElementById('commonDialog');const r=d.getButton('cancel').getBoundingClientRect();
          return ({text:w.document.getElementById('infoBody').textContent,buttons:['accept','cancel','extra1'].map(b=>d.getButton(b).label),
          window:{x:w.screenX,y:w.screenY,w:w.outerWidth,h:w.outerHeight},
          alwaysAllow:{x:w.mozInnerScreenX+r.left,y:w.mozInnerScreenY+r.top,w:r.width,h:r.height}});})()`,
        );
      const dialogOpen = () =>
        walk.zotero.json<boolean>(`${FIND_DIALOG}!==null`);

      let result: {
        asked: Awaited<ReturnType<typeof ask>>;
        dialog: Awaited<ReturnType<typeof readDialog>>;
        tools: Awaited<ReturnType<typeof granted>>;
      };
      if (recordRequested("step-2")) {
        const pid = await walk.zotero.json<number>(
          "Services.appinfo.processID",
        );
        const tools = await bringToFront(pid).then(() =>
          menuPoint(pid, "Tools"),
        );
        const bar = Math.round(tools.y * 2);
        const region: Rect = { x: 0, y: 0, w: 1456, h: 870 };
        const menuBarStatus: Rect = {
          x: PRIVATE.menuBarFrom,
          y: 0,
          w: region.w - PRIVATE.menuBarFrom,
          h: bar,
        };
        const below: Rect = {
          x: 0,
          y: bar,
          w: Math.round(((region.h - bar) * region.w) / region.h),
          h: region.h - bar,
        };
        await walk.zotero.json<boolean>(
          `(() => {
            const w = Zotero.getMainWindow();
            w.moveTo(0, ${bar});
            w.resizeTo(${region.w}, ${region.h - bar});
            return true;
          })()`,
        );
        const view = (r: Rect, within: Rect): Rect => {
          const ratio = region.w / region.h;
          const w = Math.min(
            within.w,
            Math.max(region.w / ZOOM, r.w + 64, (r.h + 64) * ratio),
          );
          const h = w / ratio;
          const x = Math.min(
            Math.max(r.x + r.w / 2 - w / 2, within.x),
            within.x + within.w - w,
          );
          const y = Math.min(
            Math.max(r.y + r.h / 2 - h / 2, within.y),
            within.y + within.h - h,
          );
          return { x, y, w, h };
        };
        await raiseWindow(walk.vaultId);
        try {
          result = await walk.recordClip("step-2", async (shots) => {
            const asked = await shots.obsidian(ask);
            if (!(await waitForAuthorizationDialog(walk.zotero)))
              throw new Error("Zotero showed no authorization dialog");
            await walk.zotero.json<boolean>(
              `(()=>{const w=${FIND_DIALOG};w.moveTo(Math.round(${below.x + below.w / 2}-w.outerWidth/2),Math.round(${below.y + below.h / 2}-w.outerHeight/2));return true;})()`,
            );
            await new Promise((r) => setTimeout(r, 400));
            const dialog = await readDialog();
            if (dialog.buttons[1] !== "Always Allow")
              throw new Error(`the dialog's buttons: ${dialog.buttons.join()}`);
            await holdNotices(walk.vaultId);
            await setAppVisible("Obsidian", false);
            const button = {
              x: dialog.alwaysAllow.x + dialog.alwaysAllow.w / 2,
              y: dialog.alwaysAllow.y + dialog.alwaysAllow.h / 2,
            };
            for (let attempt = 1; ; attempt++) {
              const mark = shots.mark();
              try {
                await bringToFront(pid);
                await shots.desktop(
                  { pid, region, start: below, blur: [menuBarStatus] },
                  async (shot) => {
                    await shot.wait(clipSettings().openHold * 1000);
                    shot.frame(view(dialog.window, below));
                    await shot.wait(2400);
                    if (NATIVE) await shot.click(button.x, button.y);
                    else {
                      await shot.wait(600);
                      await clickAuthorizationDialog(walk.zotero, "cancel");
                    }
                    await shot.wait(500);
                    shot.end();
                  },
                );
                break;
              } catch (error) {
                if (
                  !(error instanceof DesktopShotSpoiled) ||
                  attempt >= 3 ||
                  !(await dialogOpen())
                )
                  throw error;
                console.log(
                  "[walk] Zotero shot spoiled, again:",
                  error.message,
                );
                await shots.rollback(mark);
              }
            }
            await setAppVisible("Obsidian", true);
            await raiseWindow(walk.vaultId);
            await new Promise((r) => setTimeout(r, 800));
            const tools = await shots.obsidian(
              async () => {
                await confirmEditing();
                return granted();
              },
              { notice },
            );
            return { asked, dialog, tools };
          });
        } finally {
          await setAppVisible("Obsidian", true);
        }
        await walk.capture("step-2", { notice });
      } else {
        const asked = await ask();
        if (!(await waitForAuthorizationDialog(walk.zotero)))
          throw new Error("Zotero showed no authorization dialog");
        const dialog = await readDialog();
        await clickAuthorizationDialog(walk.zotero, "cancel");
        await confirmEditing();
        const tools = await granted();
        await walk.capture("step-2", { notice });
        result = { asked, dialog, tools };
      }
      expect(result.asked.menu).toContain(m.capability_enable_editing());
      expect(result.asked.status).toBe(m.capability_authorizing());
      expect(result.dialog.text).toContain(
        "wants to modify your Zotero library",
      );
      expect(result.dialog.buttons).toEqual(["Allow", "Always Allow", "Deny"]);
      expect(result.tools).not.toContain("true");
      expect(await readNotices(walk.vaultId)).toContain(notice);
      await walk.compose("step-2");
    });

    it("step 3: drag across a passage in the PDF; a small toolbar under the passage", async () => {
      await raiseWindow(walk.vaultId);
      const popup = await walk.record("step-3", () =>
        obRun(
          walk.vaultId,
          async ({ app, page }, { file, from, to, pageNumber }) => {
            const pointer = page.scratch.docsWalkPointer;
            const pdf = (
              app.workspace.getLeavesOfType(page.reader.viewType) as PdfLeaf[]
            ).find((l) => decodeURI(l.view.file?.path ?? "").endsWith(file))!;
            app.workspace.setActiveLeaf(pdf, { focus: true });
            const pageEl = pdf.view.containerEl.querySelector<HTMLElement>(
              `.page[data-page-number="${pageNumber}"]`,
            )!;
            pageEl.scrollIntoView({ block: "start" });
            const layerOf = () =>
              pageEl.querySelector<HTMLElement>(".textLayer");
            const layer = await page.until(
              "text layer",
              () => (layerOf()?.textContent.length ?? 0) > 0 && layerOf(),
              20000,
            );
            const nodes: Text[] = [];
            const walker = document.createTreeWalker(
              layer,
              NodeFilter.SHOW_TEXT,
            );
            let n: Node | null;
            while ((n = walker.nextNode())) nodes.push(n as Text);
            let all = "";
            const starts = nodes.map((t) => {
              const s = all.length;
              all += t.data;
              return s;
            });
            const at = (k: number): [Text, number] => {
              const x = nodes.findIndex(
                (t, i) => starts[i]! <= k && k <= starts[i]! + t.data.length,
              );
              return [nodes[x]!, k - starts[x]!];
            };
            const i = all.indexOf(from);
            const j = all.indexOf(to, i) + to.length;
            const range = document.createRange();
            range.setStart(...at(i));
            range.setEnd(...at(j));
            range.startContainer.parentElement!.scrollIntoView({
              block: "center",
            });
            await new Promise((r) => setTimeout(r, 500));
            const rects = [...range.getClientRects()];
            const first = rects[0]!;
            const x = first.left + 2;
            const y = first.top + first.height / 2;
            const last = rects.at(-1)!;
            if (pointer) {
              await pointer.drag(
                { x, y },
                { x: last.right, y: last.top + last.height / 2 },
              );
            }
            const pressed = page.fire("pointerdown", x, y);
            getSelection()!.removeAllRanges();
            getSelection()!.addRange(range);
            page.fire("pointerup", x, y, pressed);
            const row = await page.until(
              "create popup",
              () =>
                document.querySelector(
                  '.zt-pdf-mark-popup [data-zt-verb="highlight"]',
                ) && document.querySelector<HTMLElement>(".zt-pdf-mark-popup"),
              5000,
            );
            const box = row.getBoundingClientRect();
            await pointer?.look([...rects, row]);
            return {
              verbs: [...row.querySelectorAll("[data-zt-verb]")].map((b) =>
                b.getAttribute("aria-label"),
              ),
              selected: range.toString().replaceAll(/\s+/g, " "),
              popupTop: Math.round(box.top),
              selectionBottom: Math.round(
                Math.max(...rects.map((r) => r.bottom)),
              ),
            };
          },
          {
            file: PAPER.file,
            from: PASSAGE.from,
            to: PASSAGE.to,
            pageNumber: PASSAGE.page,
          },
          STEP,
        ),
      );
      console.log("[walk] popup", JSON.stringify(popup));
      expect(popup.selected).toContain(PASSAGE.from);
      expect(popup.verbs).toEqual(
        expect.arrayContaining([
          m.pdf_toolbar_highlight(),
          m.annot_view_card_add_comment(),
        ]),
      );
      expect(popup.popupTop).toBeGreaterThanOrEqual(popup.selectionBottom - 2);
      await walk.capture("step-3");
      await walk.compose("step-3");
    });

    it("step 4: select Add comment, type a comment, and select Highlight; the passage turns yellow and a card appears in the sidebar", async () => {
      const { typed, created } = await walk.record("step-4", async () => {
        const typed = await obRun(
          walk.vaultId,
          async ({ page }, { comment, highlight }) => {
            const pointer = page.scratch.docsWalkPointer;
            const add = await page.stands(
              document.querySelector<HTMLElement>(
                '.zt-pdf-mark-popup [data-zt-verb="comment"]',
              ),
              "Add comment",
            );
            await pointer?.point(add);
            page.press(add, "Add comment");
            const editor = await page.until(
              "comment editor",
              () =>
                document.querySelector<HTMLElement>(
                  ".zt-pdf-mark-popup .cm-content",
                ),
              5000,
            );
            editor.focus();
            if (pointer) {
              const b = editor.getBoundingClientRect();
              await pointer.park(b.right - 20, b.bottom + 30);
              await pointer.keys(
                comment,
                (ch) => page.input.insertText(document, ch),
                { speed: 2 },
              );
            } else page.input.insertText(document, comment);
            await page.until(
              "comment typed",
              () => editor.innerText === comment,
              5000,
            );
            const commit = [
              ...document.querySelectorAll(".zt-pdf-mark-popup button"),
            ].find((b) => b.textContent === highlight);
            return { commit: commit?.textContent ?? null };
          },
          { comment: COMMENT, highlight: m.pdf_toolbar_highlight() },
          STEP,
        );
        const created = await obRun(
          walk.vaultId,
          async ({ app, page }, { comment, highlight, before, file }) => {
            const pointer = page.scratch.docsWalkPointer;
            const commit = await page.stands(
              [
                ...document.querySelectorAll<HTMLElement>(
                  ".zt-pdf-mark-popup button",
                ),
              ].find((b) => b.textContent === highlight),
              "Highlight",
            );
            await pointer?.point(commit);
            page.press(commit, "Highlight");
            const sideOf = () =>
              (
                app.workspace.getLeavesOfType("zotero-annotation-view")[0] as
                  | AnnotationLeaf
                  | undefined
              )?.view.contentEl;
            const card = await page.until(
              "new card",
              () =>
                [
                  ...(sideOf()?.querySelectorAll<HTMLElement>(
                    ".zt-annot-card[data-zotero-annotation-key]",
                  ) ?? []),
                ].find((c) => !before.includes(c.dataset.zoteroAnnotationKey!)),
              20000,
            );
            await page.until(
              "card comment",
              () => card.innerText.includes(comment),
              10000,
            );
            const key = card.dataset.zoteroAnnotationKey!;
            getSelection()!.removeAllRanges();
            const pdf = (
              app.workspace.getLeavesOfType(page.reader.viewType) as PdfLeaf[]
            ).find((l) => decodeURI(l.view.file?.path ?? "").endsWith(file))!;
            const mark = await page.until(
              "mark on the page",
              () =>
                pdf.view.containerEl.querySelector<HTMLElement>(
                  `.zt-pdf-annotation-mark[data-zotero-annotation-key="${key}"]`,
                ),
              10000,
            );
            const painted = mark.matches("[fill],[stroke]")
              ? mark
              : mark.querySelector("[fill],[stroke]");
            card.scrollIntoView({ block: "center" });
            await new Promise((r) => setTimeout(r, 500));
            await pointer?.look([mark, card]);
            return {
              key,
              text: card.innerText,
              colour:
                painted?.getAttribute("fill") ??
                painted?.getAttribute("stroke") ??
                null,
            };
          },
          {
            comment: COMMENT,
            highlight: m.pdf_toolbar_highlight(),
            before: keysBefore,
            file: PAPER.file,
          },
          STEP,
        );
        return { typed, created };
      });
      expect(typed.commit).toBe(m.pdf_toolbar_highlight());
      annotationKey = created.key;
      expect(created.colour?.toLowerCase()).toBe(YELLOW);
      expect(created.text.replaceAll(/\s+/g, " ")).toContain(PASSAGE.words);
      expect(created.text).toContain(COMMENT);
      const stored = await walk.zotero.json<{
        text: string;
        comment: string;
        color: string;
        page: string;
      }>(
        `(()=>{const i=Zotero.Items.getByLibraryAndKey(1,${JSON.stringify(annotationKey)});return {text:i.annotationText,comment:i.annotationComment,color:i.annotationColor,page:i.annotationPageLabel};})()`,
      );
      expect(stored).toMatchObject({
        comment: COMMENT,
        color: YELLOW,
        page: String(PASSAGE.page),
      });
      expect(stored.text).toContain(PASSAGE.words);
      await walk.capture("step-4");
      await walk.compose("step-4");
    });

    it("step 5: open the same PDF in Zotero; the same highlight is there", async () => {
      const title = await walk.zotero.json<string>(
        `(()=>{const w=Zotero.getMainWindow();w.resizeTo(1440,900);return w.document.title;})()`,
      );
      const shown = await walk.recordZotero("step-5", exactly(title), () =>
        walk.zotero.json<{
          listed: boolean;
          comment: string | null;
        }>(
          `(async()=>{const att=Zotero.Items.getByLibraryAndKey(1,${JSON.stringify(PAPER.attachmentKey)});
      const reader=await Zotero.Reader.open(att.id);await reader._initPromise;await new Promise(r=>setTimeout(r,2000));
      reader.toggleSidebar(true);for(let i=0;i<2;i++){await reader.navigate({annotationID:${JSON.stringify(annotationKey)}});await new Promise(r=>setTimeout(r,2000));}
      const a=reader._internalReader._state.annotations.find(x=>x.id===${JSON.stringify(annotationKey)});
      return {listed:!!a,comment:a?.comment??null};})()`,
        ),
      );
      expect(shown).toEqual({ listed: true, comment: COMMENT });
      await captureZotero("step-5", "main");
      await walk.compose("step-5");
    });

    it("step 6: open your literature note from Lesson 1; the new highlight is in the Annotations section, with no update", async () => {
      await raiseWindow(walk.vaultId);
      const note = await walk.record("step-6", async () => {
        const popupState = await obRun(
          walk.vaultId,
          async ({ app, page }, { note, name }) => {
            const pointer = page.scratch.docsWalkPointer;
            app.workspace.setActiveLeaf(
              app.workspace.getLeavesOfType(page.reader.viewType)[0]!,
              {
                focus: true,
              },
            );
            const popup = () =>
              document.querySelector<HTMLElement>(".zt-pdf-mark-popup");
            const before = popup()?.checkVisibility() ?? false;
            app.commands.executeCommandById("workspace:new-tab");
            await page.until(
              "empty tab",
              () => app.workspace.getLeavesOfType("empty").length > 0,
              5000,
            );
            app.commands.executeCommandById("switcher:open");
            const input = await page.until(
              "quick switcher",
              () => document.querySelector<HTMLInputElement>(".prompt-input"),
              5000,
            );
            if (pointer) await pointer.type(input, name);
            else {
              input.value = name;
              input.dispatchEvent(new Event("input", { bubbles: true }));
            }
            const item = await page.until(
              "the note in the quick switcher",
              () =>
                [
                  ...document.querySelectorAll<HTMLElement>(
                    ".prompt .suggestion-item",
                  ),
                ].find((i) => i.innerText.includes(name)),
              5000,
            );
            await pointer?.point(item, { inset: 40 });
            page.press(item, "the note");
            await page.until(
              "the note",
              () => app.workspace.getActiveFile()?.path === note,
              10000,
            );
            return {
              before,
              after: {
                mounted: !!popup(),
                covered: popup()?.hasAttribute("data-zt-covered") ?? false,
                shown: popup()?.checkVisibility() ?? false,
              },
            };
          },
          { note: NOTE, name: PAPER.citekey },
          STEP,
        );
        expect(popupState).toEqual({
          before: true,
          after: { mounted: true, covered: true, shown: false },
        });
        return obRunUntil(
          walk.vaultId,
          async ({ app, page }, { note, key }) => {
            let leaf = app.workspace
              .getLeavesOfType("markdown")
              .find((l) => (l.view as MarkdownView).file?.path === note) as
              | NoteLeaf
              | undefined;
            if (!leaf) {
              leaf = app.workspace.getLeaf("tab") as NoteLeaf;
              await leaf.openFile(app.vault.getFileByPath(note)!);
            }
            app.workspace.setActiveLeaf(leaf, { focus: true });
            const card = leaf.view.contentEl.querySelector<HTMLElement>(
              `.zt-annot-card[data-zotero-annotation-key="${key}"]`,
            );
            if (!card) return null;
            card.scrollIntoView({
              block: "center",
              behavior: page.scratch.docsWalkPointer ? "smooth" : "instant",
            });
            await new Promise((r) => setTimeout(r, 900));
            await page.until("settled", () => true);
            await page.scratch.docsWalkPointer?.look(card);
            return {
              cards: leaf.view.contentEl.querySelectorAll(
                ".zt-annot-card[data-zotero-annotation-key]",
              ).length,
              text: card.innerText,
              body: await app.vault.read(leaf.view.file!),
            };
          },
          { note: NOTE, key: annotationKey },
          { what: "the new highlight in the note", ready: (v) => v !== null },
        );
      });
      expect(note!.body).toBe(noteBefore);
      expect(note!.cards).toBe(PAPER.annotations + 1);
      expect(note!.text).toContain(COMMENT);
      expect(
        await obRun(
          walk.vaultId,
          ({ page }) => page.scratch.annotatePdfsLinks!.passed,
        ),
      ).toEqual([]);
      await walk.capture("step-6");
      await walk.compose("step-6");
    });
  },
);

function exactly(title: string): RegExp {
  return regex(`^${RegExp.escape(title)}$`);
}
