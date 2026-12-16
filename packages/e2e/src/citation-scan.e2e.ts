import type { MarkdownView, WorkspaceLeaf } from "obsidian";
import { describe, expect, it } from "vitest";

import type { ReferencesView } from "@zotlit/citations/desktop/references/view.tsx";
import type { AnnotationView } from "@zotlit/query-views/desktop/annot-view/view.tsx";

import { measureCitationScan } from "./citation-scan-measure.ts";
import { annotationItem, reachable } from "./e2e-run-fixture.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import { EFFECT_MODULE_PATH } from "./effect-module.ts";
import { obRun, obRunUntil } from "./obsidian-cli.ts";
import { cli } from "./obsidian-cli.ts";
import type {
  CitationScanScratch,
  DebugListener,
  PageDebugger,
} from "./page-citation-types.ts";
import { parseJson } from "./parse-json.ts";
import { checkPerformanceBudgets } from "./performance-mode.ts";

describe.skipIf(!reachable)("Citation scan pipeline", () => {
  registerEndToEndRunHooks();

  it("keeps all citation syntaxes and annotation embeds across a parse worker restart", async ({
    annotate,
  }) => {
    await annotate(
      "https://github.com/aidenlx/zotlit-repo/issues/181",
      "issue",
    );
    const { vaultId } = run;
    const note = "Scan pipeline smoke.md";
    const literature = "Scan pipeline source.md";
    const uri =
      "zotero://open/library/items/RGRPDF24?annotation=FDRFQ7C2&page=2";
    const body = `[@rougierTenSimpleRules2014]\n\n[[Scan pipeline source]]\n\n[](${uri})\n\nDROP\n`;
    try {
      await obRun(
        vaultId,
        async (
          { app, zotlit, page },
          {
            templateText,
            literaturePath,
            literatureContent,
            note,
            draftContent,
            body,
          },
        ) => {
          const cleanup = new AsyncDisposableStack();
          const s: CitationScanScratch = (page.scratch.citationScan = {
            cleanup,
            sessions: [],
          });
          const services = zotlit.services;
          const layout = app.workspace.getLayout();
          cleanup.defer(() => app.workspace.changeLayout(layout));
          const settings = services.bridge.runSync(services.settings.current);
          const keys = [
            "citation.pandoc-citations",
            "citation.wikilink-citations",
            "citation.annotation-citations",
            "attachment.import",
          ] as const;
          cleanup.defer(() => {
            services.bridge.runSync(
              services.settings.update(
                Object.fromEntries(keys.map((key) => [key, settings[key]])),
              ),
            );
          });
          services.bridge.runSync(
            services.settings.update(
              Object.fromEntries(
                keys.map((key) => [key, key !== "attachment.import"]),
              ),
            ),
          );
          const profilePath = services.bridge.runSync(
            services.profile.defaultDocumentPath,
          );
          const existing = app.vault.getFileByPath(profilePath);
          const original = existing
            ? await app.vault.read(existing)
            : services.bridge.runSync(services.profile.getBuiltInSource);
          const header = "--- zotlit:annotation ---";
          if (!original.includes(header))
            throw Error("Default profile has no annotation section");
          const source =
            original.slice(0, original.indexOf(header) + header.length) +
            templateText;
          if (existing) {
            cleanup.defer(async () => {
              await app.vault.modify(existing, original);
              await services.bridge.runPromise(services.template.refresh);
            });
            await app.vault.modify(existing, source);
          } else {
            const folder = profilePath.slice(0, profilePath.lastIndexOf("/"));
            if (folder && !app.vault.getFolderByPath(folder)) {
              await app.vault.createFolder(folder);
              cleanup.defer(async () => {
                const made = app.vault.getFolderByPath(folder);
                if (made && made.children.length === 0)
                  await app.vault.delete(made);
              });
            }
            const created = await app.vault.create(profilePath, source);
            cleanup.defer(async () => {
              await app.vault.delete(created);
              await services.bridge.runPromise(services.template.refresh);
            });
          }
          await services.bridge.runPromise(services.template.refresh);
          s.annotations = cleanup.adopt(
            app.workspace.getRightLeaf(false)!,
            (leaf) => leaf.detach(),
          ) as WorkspaceLeaf & { view: AnnotationView };
          await s.annotations.setViewState({
            type: "zotero-annotation-view",
            state: { followMode: "pinned", pinnedItemKey: "RUGIER24" },
          });
          await s.annotations.view.read;
          const literature = await app.vault.create(
            literaturePath,
            literatureContent,
          );
          cleanup.defer(() => app.vault.delete(literature));
          s.file = await app.vault.create(note, draftContent);
          cleanup.defer(() => app.vault.delete(s.file!));
          s.leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (leaf) =>
            leaf.detach(),
          ) as WorkspaceLeaf & { view: MarkdownView };
          await s.leaf.setViewState({
            type: "markdown",
            state: { file: s.file.path, mode: "source", source: true },
            active: true,
          });
          cleanup.defer(() => s.leaf!.view.save());
          s.editor = s.leaf.view.editor;
          s.editor.setValue(body);
          await s.leaf.view.save();
        },
        {
          templateText: "\n![]({{ zt.backlink }})\n",
          literaturePath: literature,
          literatureContent: "---\nzotero-key: RUGIER24\n---\n",
          note,
          draftContent: "An empty draft.\n",
          body,
        },
      );
      await obRunUntil(
        vaultId,
        async ({ page }) => {
          return !!page.scratch.citationScan!.annotations!.view.contentEl.querySelector(
            '[data-zotero-annotation-key="FDRFQ7C2"] [draggable]',
          );
        },
        undefined,
        {
          what: "the annotation card FDRFQ7C2 drag handle in the citation scan annotations view",
        },
      );
      await obRun(
        vaultId,
        async ({ app, page }) => {
          const s = page.scratch.citationScan!;
          const button =
            s.annotations!.view.contentEl.querySelector<HTMLElement>(
              '[data-zotero-annotation-key="FDRFQ7C2"] [draggable]',
            )!;
          const win = button.ownerDocument.defaultView!;
          const transfer = new win.DataTransfer();
          button.dispatchEvent(
            new win.DragEvent("dragstart", {
              bubbles: true,
              cancelable: true,
              dataTransfer: transfer,
            }),
          );
          const position = s.editor!.getValue().indexOf("DROP");
          s.editor!.setSelection(
            s.editor!.offsetToPos(position),
            s.editor!.offsetToPos(position + 4),
          );
          const rect = s.editor!.cm.coordsAtPos(position);
          if (!rect) throw Error("Annotation drop coordinates unavailable");
          const drop = new win.DragEvent("drop", {
            bubbles: true,
            cancelable: true,
            dataTransfer: transfer,
            clientX: rect.left + 1,
            clientY: (rect.top + rect.bottom) / 2,
          });
          app.workspace.trigger("editor-drop", drop, s.editor, s.leaf!.view);
          if (!drop.defaultPrevented)
            throw Error("ZotLit did not accept the annotation drag");
        },
        undefined,
      );
      await obRunUntil(
        vaultId,
        async ({ page }, { expectedEmbed }) => {
          return page.scratch
            .citationScan!.editor!.getValue()
            .includes(expectedEmbed);
        },
        { expectedEmbed: `![](${uri})` },
        {
          what: "the citation scan editor to contain the expected annotation embed",
        },
      );
      await obRun(
        vaultId,
        async ({ app, page }) => {
          const s = page.scratch.citationScan!;
          await s.leaf!.view.save();
          s.references = s.cleanup.adopt(
            app.workspace.getRightLeaf(false)!,
            (leaf) => leaf.detach(),
          ) as WorkspaceLeaf & { view: ReferencesView };
          await s.references.setViewState({ type: "zotlit-references" });
          app.workspace.setActiveLeaf(s.leaf!, { focus: true });
        },
        undefined,
      );

      const readAnswers = async () => {
        const references = JSON.parse(
          await cli([`vault=${vaultId}`, "zotlit:references", `file=${note}`]),
        ) as {
          ok: boolean;
          entries: {
            kind: string;
            key: string;
            occurrences: {
              kind: string;
              position: { start: { offset: number } };
            }[];
          }[];
        };
        const uses = JSON.parse(
          await cli([
            `vault=${vaultId}`,
            "zotlit:annotation-uses",
            "key=FDRFQ7C2",
          ]),
        ) as {
          ok: boolean;
          groups: {
            path: string;
            occurrences: {
              form: string;
              position: { start: { offset: number } };
            }[];
          }[];
        };
        expect(references.ok).toBe(true);
        expect(references.entries).toHaveLength(1);
        expect(references.entries[0]).toMatchObject({
          kind: "resolved",
          key: "RUGIER24",
        });
        expect(
          references.entries[0]!.occurrences.map(
            (occurrence) => occurrence.kind,
          ),
        ).toEqual(["citekey", "wikilink", "annotation"]);
        expect(uses.ok).toBe(true);
        const group = uses.groups.find((group) => group.path === note);
        expect(group?.occurrences.map((occurrence) => occurrence.form)).toEqual(
          ["citation", "embed"],
        );
        await obRunUntil(
          vaultId,
          async ({ page }) => {
            return Array.from(
              page.scratch.citationScan!.references!.view.contentEl.querySelectorAll(
                "li",
              ),
            ).some(
              (row) =>
                row.textContent.includes(
                  "Ten Simple Rules for Better Figures",
                ) &&
                Array.from(row.querySelectorAll("[aria-hidden]")).some(
                  (badge) => badge.textContent === "3",
                ),
            );
          },
          undefined,
          {
            what: "the Ten Simple Rules reference row to show a count badge of 3",
          },
        );
        return { references: references.entries, uses: group!.occurrences };
      };
      await expect
        .poll(
          async () =>
            parseJson<{ entries?: { occurrences?: unknown[] }[] }>(
              await cli([
                `vault=${vaultId}`,
                "zotlit:references",
                `file=${note}`,
              ]),
            ).entries?.[0]?.occurrences?.length,
          { timeout: 15000 },
        )
        .toBe(3);
      const before = await readAnswers();
      await obRun(
        vaultId,
        async ({ page }) => {
          const s = page.scratch.citationScan!;
          const client = (
            require("@electron/remote") as {
              getCurrentWebContents(): { debugger: PageDebugger };
            }
          ).getCurrentWebContents().debugger;
          const attached = client.isAttached();
          if (!attached) client.attach("1.3");
          s.sessions = [];
          const found = Promise.withResolvers<void>();
          const listener: DebugListener = (_event, method, params) => {
            if (
              method === "Target.attachedToTarget" &&
              params.targetInfo.title === "zotlit-citation-parse"
            ) {
              s.sessions.push(params.sessionId);
              found.resolve();
            }
          };
          client.on("message", listener);
          s.cleanup.defer(async () => {
            await client.sendCommand("Target.setAutoAttach", {
              autoAttach: false,
              waitForDebuggerOnStart: false,
              flatten: true,
            });
            client.removeListener("message", listener);
            if (!attached) client.detach();
          });
          await client.sendCommand("Target.setAutoAttach", {
            autoAttach: true,
            waitForDebuggerOnStart: false,
            flatten: true,
          });
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([
              found.promise,
              new Promise((_, reject) => {
                timer = setTimeout(
                  () => reject(Error("Parse worker did not attach")),
                  3000,
                );
              }),
            ]);
          } finally {
            clearTimeout(timer);
          }
          if (s.sessions.length !== 1) throw Error("Expected one parse worker");
          await client.sendCommand(
            "Runtime.evaluate",
            {
              expression: `(${(() => {
                setTimeout(() => {
                  throw Error("Scan smoke worker restart");
                }, 0);
              }).toString()})()`,
            },
            s.sessions[0],
          );
        },
        undefined,
      );
      await obRunUntil(
        vaultId,
        async ({ page }) => {
          return (
            page.scratch.citationScan!.sessions.length === 2 &&
            page.scratch.citationScan!.sessions[0] !==
              page.scratch.citationScan!.sessions[1]
          );
        },
        undefined,
        { what: "the citation scan to record two distinct parse sessions" },
      );
      expect(await readAnswers()).toEqual(before);
      await obRun(
        vaultId,
        async ({ page }, { prependText }) => {
          const s = page.scratch.citationScan!;
          s.editor!.setValue(prependText + s.editor!.getValue());
          await s.leaf!.view.save();
        },
        { prependText: "After restart.\n\n" },
      );
      await expect
        .poll(
          async () =>
            parseJson<{
              entries?: {
                occurrences?: { position: { start: { offset: number } } }[];
              }[];
            }>(
              await cli([
                `vault=${vaultId}`,
                "zotlit:references",
                `file=${note}`,
              ]),
            ).entries?.[0]?.occurrences?.[0]?.position.start.offset,
          { timeout: 15000 },
        )
        .toBe(before.references[0]!.occurrences[0]!.position.start.offset + 16);
      const after = await readAnswers();
      expect(
        after.uses.map((occurrence) => occurrence.position.start.offset),
      ).toEqual(
        before.uses.map((occurrence) => occurrence.position.start.offset + 16),
      );
      const measurements = await measureCitationScan(vaultId);
      for (const measurement of measurements) {
        console.info(
          "Citation scan renderer post and apply, 100k characters",
          measurement,
        );
        checkPerformanceBudgets(() => {
          expect
            .soft(measurement.medianMs, measurement.density)
            .toBeLessThan(2);
        });
      }
    } finally {
      await obRun(
        vaultId,
        async ({ page }) => {
          try {
            await page.scratch.citationScan?.cleanup.disposeAsync();
          } finally {
            delete page.scratch.citationScan;
          }
        },
        undefined,
      );
    }
  }, 120_000);

  it("says when the References Sidebar cannot read the citations of a note, and reads them again after an edit and after Try again", async () => {
    const m = await import("@zotlit/plugin-messages/messages.ts");
    const shown = await obRun(
      run.vaultId,
      async (
        { app, page, zotlit },
        { citekey, title, failedText, retryText, effectModulePath },
      ) => {
        await using cleanup = new AsyncDisposableStack();
        const { Stream } = require(
          effectModulePath,
        ) as typeof import("@zotlit/plugin-kernel/effect.ts");
        const { citationIndex } = zotlit.services;
        const first = cleanup.adopt(
          await app.vault.create(
            "Unreadable citations A.md",
            `[@${citekey}]\n`,
          ),
          (file) => app.vault.delete(file),
        );
        const second = cleanup.adopt(
          await app.vault.create(
            "Unreadable citations B.md",
            `[@${citekey}]\n`,
          ),
          (file) => app.vault.delete(file),
        );
        const unreadable = new Set([first.path, second.path]);
        const followDocument = citationIndex.followDocument;
        citationIndex.followDocument = (file) =>
          unreadable.has(file.path)
            ? Stream.die(new Error("The citation index cannot read this note"))
            : followDocument(file);
        cleanup.defer(() => {
          citationIndex.followDocument = followDocument;
        });

        const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (leaf) =>
          leaf.detach(),
        ) as WorkspaceLeaf & { view: MarkdownView };
        await leaf.openFile(first, { state: { mode: "source" } });
        const sidebar = cleanup.adopt(
          app.workspace.getRightLeaf(false)!,
          (leaf) => leaf.detach(),
        );
        await sidebar.setViewState({ type: "zotlit-references" });
        await app.workspace.revealLeaf(sidebar);
        app.workspace.setActiveLeaf(leaf, { focus: true });
        const content = (sidebar.view as ReferencesView).contentEl;
        const retry = () =>
          [...content.querySelectorAll("button")].find(
            (button) => button.textContent === retryText,
          );
        const failure = () =>
          content.textContent.includes(failedText) && retry();
        const listed = () =>
          [...content.querySelectorAll("li")].some((row) =>
            row.textContent.includes(title),
          );

        await page.until(
          "the References Sidebar to say that it cannot read the citations of the first note, with a Try again button",
          failure,
        );
        unreadable.delete(first.path);
        leaf.view.editor.replaceRange("Edited.\n", { line: 1, ch: 0 });
        await leaf.view.save();
        await page.until(
          "the References Sidebar to show the list of the first note after an edit of the note (limit 15 s, for the first start of the citation engine)",
          listed,
          15_000,
        );

        await leaf.openFile(second, { state: { mode: "source" } });
        const button = await page.until(
          "the References Sidebar to say that it cannot read the citations of the second note, in place of the list of the first note",
          () => !listed() && failure(),
        );
        unreadable.delete(second.path);
        (await page.stands(button, "the Try again button")).click();
        await page.until(
          "the References Sidebar to show the list of the second note after Try again",
          listed,
        );
        return {
          active: app.workspace.getActiveFile()?.path,
          failed: content.textContent.includes(failedText),
        };
      },
      {
        citekey: annotationItem.citationKey,
        title: "Ten Simple Rules for Better Figures",
        failedText: m.references_scan_failed(),
        retryText: m.references_scan_retry(),
        effectModulePath: EFFECT_MODULE_PATH,
      },
      { timeoutMs: 60_000 },
    );
    expect(shown).toEqual({
      active: "Unreadable citations B.md",
      failed: false,
    });
  });
});
