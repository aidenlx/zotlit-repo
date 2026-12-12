import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vitest";

import { ATTACHMENTS, ITEMS, LIBRARIES, NOTES } from "@zotlit/scripts/fixture";

import { annotationOpenKeys } from "./annotation-open-subpath.ts";
import { reachable } from "./e2e-run-fixture.ts";
import {
  annotationAttachment,
  booksProfile,
  booksProfileTargetItem,
  positionDocumentItem,
} from "./e2e-run-fixture.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import { pressPromptKey, selectSuggestion } from "./e2e-run-note-helpers.ts";
import type { ItemQueryReport } from "./e2e-run-query-types.ts";
import { revealQueryView } from "./note-query-view.ts";
import { obRun } from "./obsidian-cli.ts";
import { obRunUntil } from "./obsidian-cli.ts";
import { cliCommand, waitFor } from "./obsidian-cli.ts";
import { raiseWindow } from "./reader-gestures.ts";
import { expectEditorSide, openEditorAt } from "./vault-editor-side.ts";
describe.skipIf(!reachable)("End-to-end Run", () => {
  registerEndToEndRunHooks();

  it("switches a Fixture Query File view to Items and the Table, expands an Item into its Attachments, Annotations and Child Notes, and creates a Literature Note from its column", async () => {
    const path = "query-files/Reading annotations.zotquery";
    const layout = await obRun(
      run.vaultId,
      async ({ app }) => {
        return JSON.stringify(app.workspace.getLayout());
      },
      undefined,
    );
    const original = await obRun(
      run.vaultId,
      async ({ app }, { path }) => {
        return await app.vault.read(app.vault.getFileByPath(path)!);
      },
      { path },
    );
    const created: string[] = [];
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async (
          { app, page: pageHelpers },
          { filePath, original, created, layout },
        ) => {
          pageHelpers.closePopovers(activeDocument);
          for (const leaf of app.workspace.getLeavesOfType("zotlit-query-file"))
            leaf.detach();
          await app.vault.modify(app.vault.getFileByPath(filePath)!, original);
          for (const path of created) {
            const file = app.vault.getFileByPath(path)!;
            if (file != null) await app.vault.delete(file);
          }
          await app.workspace.changeLayout(JSON.parse(layout));
        },
        { filePath: path, original, created, layout },
      );
    });

    await obRun(
      run.vaultId,
      async ({ app }, { path }) => {
        const leaf = app.workspace.getLeaf("tab");
        await leaf.openFile(app.vault.getFileByPath(path)!);
        app.workspace.setActiveLeaf(leaf, { focus: true });
      },
      { path },
    );
    await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        const view = app.workspace.getMostRecentLeaf()!.view;
        if (view.getViewType() !== "zotlit-query-file") return "none";
        await (
          view as import("@zotlit/query-views/obsidian/query-view/file-view.ts").QueryFileView
        ).query.settled;
        return (
          (
            view as import("obsidian").ItemView
          ).contentEl.querySelectorAll<HTMLElement>(".zt-annot-card").length > 0
        );
      },
      undefined,
      {
        what: "the expanded Item in the Query File view to list its annotation cards",
      },
    );

    interface Table {
      header: string[];
      rows: [string, string][];
      items: string[];
      attachments: string[];
      annotations: string[];
      childNotes: [string, string][];
      notes: Record<string, string>;
      create: string[];
    }
    const tableWhen = async (ready: (table: Table) => boolean) => {
      let table: Table | null = null;
      const settled = await waitFor(async () => {
        table = JSON.parse(
          await obRun(
            run.vaultId,
            async ({ app }, { expectedPath }) => {
              const view = app.workspace.getMostRecentLeaf()!.view;
              if (
                view.getViewType() !== "zotlit-query-file" ||
                (view as import("obsidian").FileView).file?.path !==
                  expectedPath
              )
                return "null";
              await (
                view as import("@zotlit/query-views/obsidian/query-view/file-view.ts").QueryFileView
              ).query.settled;
              const el = (view as import("obsidian").ItemView).contentEl;
              const keys = (kind: string) =>
                [
                  ...el.querySelectorAll<HTMLTableRowElement>(
                    `[data-query-table-row="${kind}"]`,
                  ),
                ].map((n) => n.getAttribute("data-query-key"));
              return JSON.stringify({
                header: [
                  ...el.querySelectorAll<HTMLTableCellElement>(
                    "[data-query-table] thead th",
                  ),
                ].map((n) => n.textContent),
                rows: [
                  ...el.querySelectorAll<HTMLTableRowElement>(
                    "[data-query-table-row]",
                  ),
                ].map((n) => [
                  n.getAttribute("data-query-table-row"),
                  n.getAttribute("data-query-key"),
                ]),
                items: keys("item"),
                attachments: keys("attachment"),
                annotations: keys("annotation"),
                childNotes: [
                  ...el.querySelectorAll<HTMLTableRowElement>(
                    '[data-query-table-row="note"]',
                  ),
                ].map((n) => [n.getAttribute("data-query-key"), n.textContent]),
                notes: Object.fromEntries(
                  [
                    ...el.querySelectorAll<HTMLElement>("[data-query-note]"),
                  ].map((n) => [
                    String(
                      n
                        .closest<HTMLTableRowElement>("tr")!
                        .getAttribute("data-query-key"),
                    ),
                    n.getAttribute("data-query-note"),
                  ]),
                ),
                create: [
                  ...el.querySelectorAll<HTMLElement>(
                    "[data-query-create-note]",
                  ),
                ].map((n) => n.getAttribute("data-query-create-note")),
              });
            },
            { expectedPath: path },
          ),
        ) as Table | null;
        return table !== null && ready(table);
      }, 120);
      if (!settled)
        throw new Error(`Query File Table: ${JSON.stringify(table)}`);
      return table!;
    };
    const query = async (args: Record<string, string>) => {
      const report = JSON.parse(
        await cliCommand(run.vaultId, "zotlit:query", { args }),
      ) as ItemQueryReport;
      expect(report.ok).toBe(true);
      return report.rows!;
    };

    await obRun(
      run.vaultId,
      async ({ app }) => {
        (
          app.workspace.getMostRecentLeaf()!.view as import("obsidian").ItemView
        ).contentEl
          .querySelector<HTMLElement>("[data-query-view-menu]")!
          .dispatchEvent(
            new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
          );
      },
      undefined,
    );

    await obRunUntil(
      run.vaultId,
      async (_context, { expectedValue }) => {
        return (
          activeDocument
            .querySelector<HTMLElement>(
              "[data-query-view-list] [data-chooser-page]",
            )
            ?.querySelector<HTMLInputElement>("[data-query-view-name]")
            ?.value === expectedValue
        );
      },
      { expectedValue: "All annotations" },
      {
        what: "the view name field in the Configure view page to show the expected name",
      },
    );
    await obRun(
      run.vaultId,
      async (_context) => {
        const select = activeDocument
          .querySelector<HTMLElement>(
            "[data-query-view-list] [data-chooser-page]",
          )!
          .querySelector<HTMLSelectElement>("[data-query-view-dataset]")!;
        select.value = "items";
        select.dispatchEvent(new Event("change", { bubbles: true }));
      },
      undefined,
    );
    await obRunUntil(
      run.vaultId,
      async (_context) => {
        return [
          ...activeDocument
            .querySelector<HTMLElement>(
              "[data-query-view-list] [data-chooser-page]",
            )!
            .querySelectorAll<HTMLOptionElement>(
              "[data-query-view-layout] option",
            ),
        ].map((n) => [n.textContent, n.selected]);
      },
      undefined,
      {
        ready: (value) =>
          isDeepStrictEqual(value, [
            [run.m.query_view_layout_table(), true],
            [run.m.query_view_layout_list(), false],
            [run.m.query_view_layout_cards(), false],
            [run.m.query_view_layout_papers(), false],
          ]),
        what: "the view layout options in the Configure view page to select Table",
      },
    );
    await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        return (
          app.workspace.getMostRecentLeaf()!.view as import("obsidian").ItemView
        ).contentEl.querySelector<HTMLElement>("[data-query-unused]")
          ?.textContent;
      },
      undefined,
      {
        ready: (value) =>
          value ===
          run.m.query_view_unused({
            dataset: run.m.query_view_dataset_items(),
            properties: run.m.query_view_property_parent_item(),
          }),
        what: "the unused properties line in the Query File view to match the expected text",
      },
    );
    await obRun(
      run.vaultId,
      async ({ page: pageHelpers }) => {
        const { press } = pageHelpers;
        press(
          activeDocument
            .querySelector<HTMLElement>(
              "[data-query-view-list] [data-chooser-page]",
            )!
            .querySelector<HTMLElement>("[data-chooser-page-close]"),
          "Close",
        );
      },
      undefined,
    );
    await obRunUntil(
      run.vaultId,
      async ({ app }, { path, expectedBlock }) => {
        const text = await app.vault.read(app.vault.getFileByPath(path)!);
        const first = text.split("name: Figures")[0];
        return first!.includes(expectedBlock) && first!.includes("groupBy");
      },
      {
        path,
        expectedBlock:
          "  - type: table\n    name: All annotations\n    from: items\n",
      },
      {
        what: "the saved Query File to contain the Table of Items block with its grouping",
      },
    );

    const items = await query({
      from: "items",
      fields: "title",
      limit: "100",
    });
    const shown = await tableWhen((table) => table.items.length > 0);
    expect(shown.items).toEqual(items.map((row) => row.indexedKey));
    expect(shown.header.at(-1)).toBe(run.m.query_view_table_literature_note());

    const item = ITEMS.find(
      ({ itemID }) => itemID === annotationAttachment.parentItemID,
    )!.key;
    const attachments = await query({
      from: "attachments",
      filter: `item.indexedKey == "${item}"`,
      fields: "title",
      limit: "all",
    });
    const annotations = await query({
      from: "annotations",
      filter: `attachment.indexedKey == "${annotationAttachment.key}"`,
      fields: "text,pageIndex",
      sort: "sortIndex",
      limit: "all",
    });
    expect(annotations.length).toBeGreaterThan(0);
    const click = (selector: string) =>
      obRun(
        run.vaultId,
        async ({ app, page: pageHelpers }, { selector }) => {
          const { press } = pageHelpers;
          press(
            (
              app.workspace.getMostRecentLeaf()!
                .view as import("obsidian").ItemView
            ).contentEl.querySelector<HTMLElement>(selector),
            selector,
          );
          return String(true);
        },
        { selector },
      );
    await click(`[data-query-expand="item:${item}"]`);
    await tableWhen((table) => table.attachments.length === attachments.length);
    await click(`[data-query-expand="attachment:${annotationAttachment.key}"]`);
    const expanded = await tableWhen(
      (table) => table.annotations.length === annotations.length,
    );
    expect(expanded.attachments).toEqual(
      attachments.map((row) => row.indexedKey),
    );
    expect(expanded.annotations).toEqual(
      annotations.map((row) => row.indexedKey),
    );

    const pdfName = annotationAttachment.path!.split("/").pop()!;

    const before = await obRun(
      run.vaultId,
      async ({ app, page }, { pdfName }) => {
        return app.workspace
          .getLeavesOfType(page.reader.viewType)
          .filter(
            (l) =>
              (l.view as import("obsidian").FileView).file?.name === pdfName,
          ).length;
      },
      { pdfName },
    );
    await obRun(
      run.vaultId,
      async ({ app }, { annotationAttachmentKey }) => {
        {
          const el = (
            app.workspace.getLeavesOfType("zotlit-query-file")[0]!
              .view as import("obsidian").ItemView
          ).contentEl.querySelector<HTMLTableRowElement>(
            `[data-query-table-row="attachment"][data-query-key="${annotationAttachmentKey}"] [data-query-open="attachment"]`,
          )!;
          el.dispatchEvent(
            new el.ownerDocument.defaultView!.MouseEvent("click", {
              bubbles: true,
              cancelable: true,
              button: 0,
              metaKey: process.platform === "darwin",
              ctrlKey: process.platform !== "darwin",
            }),
          );
        }
      },
      { annotationAttachmentKey: annotationAttachment.key },
    );
    await obRunUntil(
      run.vaultId,
      async ({ app, page }, { pdfName }) => {
        return app.workspace
          .getLeavesOfType(page.reader.viewType)
          .filter(
            (l) =>
              (l.view as import("obsidian").FileView).file?.name === pdfName,
          ).length;
      },
      { pdfName },
      {
        ready: (value) => value === before + 1,
        what: "the PDF tab for the attachment to open one more time",
      },
    );
    await obRun(
      run.vaultId,
      async ({ app }, { annotationAttachmentKey }) => {
        {
          const el = (
            app.workspace.getLeavesOfType("zotlit-query-file")[0]!
              .view as import("obsidian").ItemView
          ).contentEl.querySelector<HTMLTableRowElement>(
            `[data-query-table-row="attachment"][data-query-key="${annotationAttachmentKey}"] [data-query-open="attachment"]`,
          )!;
          el.dispatchEvent(
            new el.ownerDocument.defaultView!.MouseEvent("auxclick", {
              bubbles: true,
              cancelable: true,
              button: 1,
            }),
          );
        }
      },
      { annotationAttachmentKey: annotationAttachment.key },
    );
    await obRunUntil(
      run.vaultId,
      async ({ app, page }, { pdfName }) => {
        return app.workspace
          .getLeavesOfType(page.reader.viewType)
          .filter(
            (l) =>
              (l.view as import("obsidian").FileView).file?.name === pdfName,
          ).length;
      },
      { pdfName },
      {
        ready: (value) => value === before + 2,
        what: "the PDF tab for the attachment to open a second time",
      },
    );
    expect(
      await obRun(
        run.vaultId,
        async ({ app }) => {
          return app.workspace.getLeavesOfType("zotlit-query-file").length;
        },
        undefined,
      ),
    ).toBe(1);

    const anchored = annotations.find(
      (row) => typeof row.values.pageIndex === "number",
    )!;
    expect(anchored, "an Annotation has a PDF page").toBeDefined();
    expect(
      await obRun(
        run.vaultId,
        async ({ app, page }, { key }) =>
          await page.annotationOpenSubpath(() => {
            const el = (
              app.workspace.getLeavesOfType("zotlit-query-file")[0]!
                .view as import("obsidian").ItemView
            ).contentEl.querySelector<HTMLElement>(
              `[data-query-table-row="annotation"][data-query-key="${key}"] [data-query-open="annotation"]`,
            )!;
            el.dispatchEvent(
              new (
                el.ownerDocument.defaultView as Window & typeof globalThis
              ).MouseEvent("auxclick", {
                bubbles: true,
                cancelable: true,
                button: 1,
              }),
            );
          }),
        { key: anchored.indexedKey },
      ),
    ).toEqual(
      annotationOpenKeys({
        page: (anchored.values.pageIndex as number) + 1,
        annotation: anchored.indexedKey,
        attachment: annotationAttachment.key,
      }),
    );

    await obRun(
      run.vaultId,
      async ({ app }) => {
        app.workspace.setActiveLeaf(
          app.workspace.getLeavesOfType("zotlit-query-file")[0]!,
          { focus: true },
        );
      },
      undefined,
    );

    const snapshot = ATTACHMENTS.find(({ key }) => key === "HTMLSNAP")!;
    expect(snapshot.parentItemID).toBe(positionDocumentItem.itemID);
    await click(`[data-query-expand="item:${positionDocumentItem.key}"]`);
    await tableWhen((table) => table.attachments.includes(snapshot.key));
    expect(
      await obRun(
        run.vaultId,
        async ({ app, page: pageHelpers }, { snapshotKey }) => {
          const { press, until } = pageHelpers;
          const native = window.open;
          let opened: string | null = null;
          window.open = (url) => {
            opened = String(url);
            return null;
          };
          try {
            press(
              (
                app.workspace.getLeavesOfType("zotlit-query-file")[0]!
                  .view as import("obsidian").ItemView
              ).contentEl.querySelector<HTMLTableRowElement>(
                `[data-query-table-row="attachment"][data-query-key="${snapshotKey}"] [data-query-open="attachment"]`,
              ),
              "snapshot link",
            );
            return await until(
              "Zotero opens the snapshot",
              () => opened,
              10000,
            );
          } finally {
            window.open = native;
          }
        },
        { snapshotKey: snapshot.key },
      ),
    ).toBe(`zotero://open/library/items/${snapshot.key}`);

    const noted = ITEMS.find(({ itemID }) => itemID === 1)!.key;
    const live = NOTES.filter(
      (note) => note.parentItemID === 1 && !note.trashed,
    );
    expect(
      NOTES.some((note) => note.parentItemID === 1 && note.trashed),
      "the Fixture Item has a trashed Child Note",
    ).toBe(true);
    await click(`[data-query-expand="item:${noted}"]`);
    const withNotes = await tableWhen(
      (table) => table.childNotes.length === live.length,
    );
    expect(withNotes.childNotes).toEqual(
      live.map((note) => [note.key, note.title]),
    );

    const both = ITEMS.find(({ itemID }) => itemID === 57)!;
    const bothNotes = NOTES.filter(
      (note) => note.parentItemID === both.itemID && !note.trashed,
    );
    const bothAttachments = await query({
      from: "attachments",
      filter: `item.indexedKey == "${both.key}"`,
      fields: "title",
      limit: "all",
    });
    expect(bothNotes.length, "the Fixture Item has a Child Note").toBe(1);
    expect(
      bothAttachments.length,
      "the Fixture Item has Attachments",
    ).toBeGreaterThan(0);
    await click(`[data-query-expand="item:${both.key}"]`);
    const childRows = (table: Table) => {
      const start = table.rows.findIndex(
        ([kind, key]) => kind === "item" && key === both.key,
      );
      const end = table.rows.findIndex(
        ([kind], index) => index > start && kind === "item",
      );
      return table.rows.slice(start + 1, end === -1 ? undefined : end);
    };
    const withBoth = await tableWhen(
      (table) =>
        childRows(table).length === bothAttachments.length + bothNotes.length,
    );
    expect(childRows(withBoth)).toEqual([
      ...bothAttachments.map((row) => ["attachment", row.indexedKey]),
      ...bothNotes.map((note) => ["note", note.key]),
    ]);

    const book = shown.create.find(
      (key) =>
        key === booksProfileTargetItem.key ||
        key.startsWith(`${booksProfileTargetItem.key}g`),
    )!;
    expect(book, "the Item has no Literature Note yet").toBeDefined();
    await click(`[data-query-create-note="${book}"]`);
    expect(await selectSuggestion(run.vaultId, booksProfile.label)).toContain(
      booksProfile.label,
    );
    await pressPromptKey(run.vaultId, "Enter");
    const linked = await tableWhen((table) => book in table.notes);
    created.push(linked.notes[book]!);
    expect(linked.create).not.toContain(book);
    expect(linked.notes[book]).toMatch(/^books\//);
    expect(
      await obRun(
        run.vaultId,
        async ({ app }, { notePath }) => {
          return String(
            app.metadataCache.getFileCache(app.vault.getFileByPath(notePath!)!)
              ?.frontmatter?.["zotero-key"],
          );
        },
        { notePath: linked.notes[book] },
      ),
    ).toBe(book);
  }, 180000);

  it("opens a PDF, a Literature Note and a Zotero note from the links of a Query Block in a note, in Live Preview and Reading view, each once, and gives Obsidian no note name to create", async () => {
    const notePath = "Table links.md";
    const item = ITEMS.find(
      ({ itemID }) => itemID === annotationAttachment.parentItemID,
    )!.key;
    const noted = ITEMS.find(({ itemID }) => itemID === 1)!.key;
    const childNote = NOTES.find(
      (note) => note.parentItemID === 1 && !note.trashed,
    )!.key;
    const pdfName = annotationAttachment.path!.split("/").pop()!;
    const layout = await obRun(
      run.vaultId,
      async ({ app }) => {
        return JSON.stringify(app.workspace.getLayout());
      },
      undefined,
    );
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ app, page: pageHelpers }, { notePath, layout }) => {
          pageHelpers.closePopovers(activeDocument);
          const file = app.vault.getFileByPath(notePath);
          if (file) await app.vault.delete(file);
          await app.workspace.changeLayout(JSON.parse(layout));
        },
        { notePath, layout },
      );
    });
    await obRun(
      run.vaultId,
      async ({ app }, { notePath, item, noted }) => {
        const block = (lines: string[]) =>
          ["```zotquery", "views:", ...lines, "```", ""].join("\n");
        await app.vault.create(
          notePath,
          [
            block([
              "  - type: table",
              "    name: Links",
              "    from: items",
              `    filters: '${JSON.stringify([item, noted])}.contains(indexedKey)'`,
            ]),
            block([
              "  - type: papers",
              "    name: Papers",
              "    from: items",
              `    filters: indexedKey == "${noted}"`,
            ]),
          ].join("\n"),
        );
      },
      { notePath, item, noted },
    );

    for (const mode of ["source", "preview"] as const) {
      await obRun(
        run.vaultId,
        async ({ app }, { notePath, mode }) => {
          const leaf = app.workspace.getLeaf("tab");
          await leaf.openFile(app.vault.getFileByPath(notePath)!, {
            state: mode === "source" ? { mode, source: false } : { mode },
          });
          app.workspace.setActiveLeaf(leaf, { focus: true });
        },
        { notePath, mode },
      );
      const table = await revealQueryView(run.vaultId, notePath, { block: 0 });
      const papers = await revealQueryView(run.vaultId, notePath, {
        block: 1,
      });
      const gestures = await obRun(
        run.vaultId,
        async (
          { app, page: pageHelpers },
          { table, papers, item, noted, childNote, attachmentKey, pdfName },
        ) => {
          const { press, until, observeFor } = pageHelpers;
          const note = app.workspace.getMostRecentLeaf()!;
          const shown = async (
            block: typeof table,
            expand: string,
            selector: string,
          ) => {
            const host = await pageHelpers.revealQueryView(block);
            if (!host.querySelector(selector))
              press(
                host.querySelector<HTMLElement>(
                  `[data-query-expand="item:${expand}"]`,
                ),
                `the expander of ${expand}`,
              );
            return await until(
              selector,
              () => host.querySelector<HTMLElement>(selector),
              10_000,
            );
          };
          const pdf = await shown(
            table,
            item,
            `[data-query-table-row="attachment"][data-query-key="${attachmentKey}"] [data-query-open="attachment"]`,
          );
          const zoteroNote = await shown(
            table,
            noted,
            `[data-query-table-row="note"][data-query-key="${childNote}"] [data-query-open="note"]`,
          );
          const tableNote = await shown(
            table,
            noted,
            `[data-query-table-row="item"][data-query-key="${noted}"] [data-query-note]`,
          );
          const papersNote = await shown(
            papers,
            noted,
            '[data-query-papers-child="literature-note"] [data-query-note]',
          );
          const pdfTabs = () =>
            app.workspace
              .getLeavesOfType(pageHelpers.reader.viewType)
              .filter(
                (leaf) =>
                  (leaf.view as import("obsidian").FileView).file?.name ===
                  pdfName,
              ).length;
          const tabs = () => {
            let count = 0;
            app.workspace.iterateRootLeaves(() => {
              count++;
            });
            return count;
          };
          const notices: string[] = [];
          const observer = new MutationObserver((records) => {
            for (const record of records)
              for (const node of record.addedNodes)
                if (node instanceof HTMLElement && node.matches(".notice"))
                  notices.push(node.textContent);
          });
          observer.observe(activeDocument.body, {
            childList: true,
            subtree: true,
          });
          const hovered: string[] = [];
          const hover = (app.workspace as import("obsidian").Events).on(
            "hover-link",
            (info) => {
              hovered.push((info as { linktext: string }).linktext);
            },
          );
          const native = window.open;
          const opened: string[] = [];
          try {
            const mod = {
              metaKey: process.platform === "darwin",
              ctrlKey: process.platform !== "darwin",
            };
            const fire = (
              link: HTMLElement,
              type: string,
              init: MouseEventInit,
            ) =>
              link.dispatchEvent(
                new (
                  link.ownerDocument.defaultView as Window & typeof globalThis
                ).MouseEvent(type, {
                  bubbles: true,
                  cancelable: true,
                  ...init,
                }),
              );
            const newTabs = async (
              link: HTMLElement,
              type: string,
              init: MouseEventInit,
            ) => {
              const before = { pdf: pdfTabs(), tabs: tabs() };
              fire(link, type, init);
              await until(
                `a ${type} opens a tab`,
                () => tabs() > before.tabs,
                10_000,
              );
              await observeFor(500, `a ${type} to open no second tab`);
              return {
                pdf: pdfTabs() - before.pdf,
                tabs: tabs() - before.tabs,
              };
            };

            fire(pdf, "mouseover", mod);
            pageHelpers.closePopovers(activeDocument);
            const menuOf = (el: HTMLElement, what: string) =>
              pageHelpers
                .menu(what, () => fire(el, "contextmenu", { button: 2 }), 1000)
                .then(
                  async (shown) => {
                    await shown.close();
                    return shown.rows.map(({ label }) => label);
                  },
                  () => null,
                );
            const linkMenu = await menuOf(pdf, "the PDF link's context menu");
            const cellMenu = await menuOf(
              pdf.closest("td")!,
              "the context menu of the PDF link's cell",
            );
            const modClick = await newTabs(pdf, "click", { button: 0, ...mod });
            const middleClick = await newTabs(pdf, "auxclick", { button: 1 });
            const literatureNote = {
              table: (await newTabs(tableNote, "click", { button: 0, ...mod }))
                .tabs,
              papers: (
                await newTabs(papersNote, "click", { button: 0, ...mod })
              ).tabs,
            };
            window.open = (url) => {
              opened.push(String(url));
              return null;
            };
            fire(zoteroNote, "click", { button: 0 });
            await observeFor(500, "Zotero to open the note once");
            window.open = native;

            app.workspace.setActiveLeaf(note, { focus: true });
            const beforePlain = tabs();
            fire(pdf, "click", { button: 0 });
            await until(
              "a click opens the PDF in the note's tab",
              () =>
                (note.view as import("obsidian").FileView).file?.name ===
                pdfName,
              10_000,
            );
            await observeFor(1000, "Obsidian to raise no notice for the links");
            return {
              notices: notices.filter((text) =>
                text.includes("File name cannot contain"),
              ),
              hovered: hovered.filter((text) => text.startsWith("zotero:")),
              menu:
                JSON.stringify(linkMenu) === JSON.stringify(cellMenu)
                  ? "the menu of its cell"
                  : linkMenu,
              modClick,
              middleClick,
              plainClick: {
                pdf: note.view.getViewType() === pageHelpers.reader.viewType,
                tabs: tabs() - beforePlain,
              },
              literatureNote,
              zoteroNote: opened,
            };
          } finally {
            window.open = native;
            observer.disconnect();
            app.workspace.offref(hover);
          }
        },
        {
          table,
          papers,
          item,
          noted,
          childNote,
          attachmentKey: annotationAttachment.key,
          pdfName,
        },
      );
      expect(gestures, mode).toEqual({
        notices: [],
        hovered: [],
        menu: "the menu of its cell",
        modClick: { pdf: 1, tabs: 1 },
        middleClick: { pdf: 1, tabs: 1 },
        plainClick: { pdf: true, tabs: 0 },
        literatureNote: { table: 1, papers: 1 },
        zoteroNote: [`zotero://select/library/items/${childNote}`],
      });
    }
  }, 180000);

  it("edits vault properties in the Table with real input, creates a note on a first edit, and sorts and filters by them", async () => {
    const path = "query-files/Vault properties.zotquery";
    const [tieFirst, tieSecond] = [11, 12].map(
      (itemID) => ITEMS.find((item) => item.itemID === itemID)!.key,
    ) as [string, string];
    const lab = LIBRARIES.find(({ libraryID }) => libraryID === 3)!;
    const fresh = `${ITEMS.find((item) => item.itemID === 9)!.key}g${lab.groupID}`;
    const notePath = (key: string) => `literatures/${key}.md`;
    const keys = JSON.stringify([tieFirst, tieSecond, fresh]);
    const viewText = (extra: string) =>
      `${[
        "views:",
        "  - type: table",
        "    name: Vault properties",
        "    from: items",
        "    filters:",
        "      and:",
        `        - '${keys}.contains(indexedKey)'`,
        extra,
        "    order:",
        "      - title",
        "      - vault.zt-status",
        "      - vault.zt-done",
        "      - vault.zt-projects",
        "      - vault.zt-rank",
        "      - vault.zt-due",
        "",
      ]
        .filter((line) => line !== "")
        .join("\n")}\n`;
    const layout = await obRun(
      run.vaultId,
      async ({ app }) => {
        return JSON.stringify(app.workspace.getLayout());
      },
      undefined,
    );
    const seeded = [notePath(tieFirst), notePath(tieSecond)];
    const originals = await obRun(
      run.vaultId,
      async ({ app }, { seeded }) => {
        return await Promise.all(
          seeded.map((path) => app.vault.read(app.vault.getFileByPath(path)!)),
        );
      },
      { seeded },
    );
    const created: string[] = [path];
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ app }, { created, originals, seeded, layout }) => {
          for (const leaf of app.workspace.getLeavesOfType("zotlit-query-file"))
            leaf.detach();
          for (const path of created) {
            const file = app.vault.getFileByPath(path)!;
            if (file != null) await app.vault.delete(file);
          }
          for (const [at, path] of seeded.entries())
            await app.vault.modify(
              app.vault.getFileByPath(path)!,
              originals[at]!,
            );
          await app.workspace.changeLayout(JSON.parse(layout));
        },
        { created, originals, seeded, layout },
      );
    });
    await obRun(
      run.vaultId,
      async (
        { app },
        { firstNotePath, secondNotePath, newFilePath, newFileContent },
      ) => {
        const set = (
          path: string,
          props: Record<string, string | number | boolean | string[]>,
        ) =>
          app.fileManager.processFrontMatter(
            app.vault.getFileByPath(path)!,
            (fm: Record<string, unknown>) => Object.assign(fm, props),
          );
        await set(firstNotePath, {
          "zt-status": "unread",
          "zt-done": false,
          "zt-projects": ["a"],
          "zt-rank": 1,
          "zt-due": "2024-05-01",
        });
        await set(secondNotePath, { "zt-done": true, "zt-rank": 2 });
        await app.vault.create(newFilePath, newFileContent);
      },
      {
        firstNotePath: notePath(tieFirst),
        secondNotePath: notePath(tieSecond),
        newFilePath: path,
        newFileContent: viewText(""),
      },
    );

    let indexed = "";
    expect(
      await waitFor(async () => {
        indexed = await obRun(
          run.vaultId,
          async ({ app, zotlit }, { tieFirst, tieSecond }) => {
            return JSON.stringify(
              [tieFirst, tieSecond].map((key) => {
                const rank: unknown = app.metadataCache.getCache(
                  `literatures/${key}.md`,
                )?.frontmatter?.["zt-rank"];
                return [
                  key,
                  zotlit.services.bridge
                    .runSync(zotlit.services.noteIndex.getNotesByItemKey(key))
                    .map((file) => file.path),
                  rank ?? null,
                ];
              }),
            );
          },
          { tieFirst, tieSecond },
        );
        return (JSON.parse(indexed) as [string, string[], unknown][]).every(
          ([key, paths, rank]) =>
            paths.join() === notePath(key) && rank !== null,
        );
      }),
      indexed,
    ).toBe(true);
    await obRun(
      run.vaultId,
      async ({ app }, { path }) => {
        const leaf = app.workspace.getLeaf("tab");
        await leaf.openFile(app.vault.getFileByPath(path)!);
        app.workspace.setActiveLeaf(leaf, { focus: true });
      },
      { path },
    );
    await raiseWindow(run.vaultId);

    interface Table {
      rows: string[];
      editing: boolean;
      cells: Record<string, string>;
    }
    const tableWhen = async (ready: (table: Table) => boolean) => {
      let table: Table | null = null;
      const settled = await waitFor(async () => {
        table = JSON.parse(
          await obRun(
            run.vaultId,
            async ({ app }) => {
              const view =
                app.workspace.getLeavesOfType("zotlit-query-file")[0]!.view;
              if (view == null) return "null";
              await (
                view as import("@zotlit/query-views/obsidian/query-view/file-view.ts").QueryFileView
              ).query.settled;
              const el = (view as import("obsidian").ItemView).contentEl;
              return JSON.stringify({
                rows: [
                  ...el.querySelectorAll<HTMLTableRowElement>(
                    '[data-query-table-row="item"]',
                  ),
                ].map((n) => n.getAttribute("data-query-key")),
                editing:
                  el.querySelector<HTMLInputElement>(
                    "[data-query-vault-input]",
                  ) != null,
                cells: Object.fromEntries(
                  [
                    ...el.querySelectorAll<HTMLElement>(
                      "[data-query-vault-cell]",
                    ),
                  ].map((n) => [
                    `${n.closest<HTMLTableRowElement>("tr")!.getAttribute("data-query-key")}/${n.getAttribute("data-query-vault-name")}`,
                    n.textContent,
                  ]),
                ),
              });
            },
            undefined,
          ),
        ) as Table | null;
        return table !== null && ready(table);
      }, 80);
      if (!settled) throw new Error(`Vault Table: ${JSON.stringify(table)}`);
      return table!;
    };
    await tableWhen((table) => table.rows.length === 3);
    const frontmatter = async (path: string) =>
      await obRun(
        run.vaultId,
        async ({ app }, { path }) => {
          return (
            app.metadataCache.getFileCache(app.vault.getFileByPath(path)!)
              ?.frontmatter ?? null
          );
        },
        { path },
      );
    const frontmatterWhen = async (
      path: string,
      ready: (properties: Record<string, unknown>) => boolean,
    ) => {
      let properties: Record<string, unknown> | null = null;
      const settled = await waitFor(async () => {
        properties = await frontmatter(path);
        return properties !== null && ready(properties);
      }, 80);
      if (!settled)
        throw new Error(`${path} frontmatter: ${JSON.stringify(properties)}`);
      return properties!;
    };

    const click = async (
      target: {
        key?: string;
        name?: string;
        part?: string;
        menuLabel?: string;
      },
      button: "left" | "right" = "left",
    ) =>
      expect(
        await obRun(
          run.vaultId,
          async (
            { app, page },
            { target: { key, name, part, menuLabel }, button },
          ) => {
            const cell = (
              app.workspace.getLeavesOfType("zotlit-query-file")[0]!
                .view as import("obsidian").ItemView
            ).contentEl.querySelector<HTMLElement>(
              `[data-query-key="${key}"] [data-query-vault-cell][data-query-vault-name="${name}"]`,
            )!;
            const target = menuLabel
              ? (await page.menu("the vault value menu")).rows.find(
                  (row) => row.label === menuLabel,
                )?.el
              : part === "td"
                ? cell?.closest<HTMLElement>("td")
                : part
                  ? cell?.querySelector<HTMLElement>(part)
                  : cell;
            if (!target) return "missing";
            target.scrollIntoView({
              block: "center",
              inline: "nearest",
              behavior: "instant",
            });
            const rect = target.getBoundingClientRect();
            const zoom = (
              require("electron") as { webFrame: { getZoomFactor(): number } }
            ).webFrame.getZoomFactor();
            const x = Math.round((rect.left + rect.width / 2) * zoom),
              y = Math.round((rect.top + rect.height / 2) * zoom);
            const contents = (
              require("@electron/remote") as {
                getCurrentWebContents(): {
                  sendInputEvent(event: object): void;
                };
              }
            ).getCurrentWebContents();
            contents.sendInputEvent({ type: "mouseMove", x, y });
            contents.sendInputEvent({
              type: "mouseDown",
              x,
              y,
              button,
              clickCount: 1,
            });
            contents.sendInputEvent({
              type: "mouseUp",
              x,
              y,
              button,
              clickCount: 1,
            });
            return "clicked";
          },
          { target, button },
        ),
      ).toBe("clicked");
    const key = async (name: string, modifiers: string[] = []) =>
      obRun(
        run.vaultId,
        async ({ page }, { name, modifiers }) => {
          page.input.sendKey(name, { modifiers });
          return String(true);
        },
        { name, modifiers },
      );
    const typeText = async (text: string) =>
      obRun(
        run.vaultId,
        async ({ require }, { text }) => {
          await require("@electron/remote")
            .getCurrentWebContents()
            .insertText(text);
          return String(true);
        },
        { text },
      );

    await click({ key: tieSecond, name: "zt-status", part: "td" });
    await obRunUntil(
      run.vaultId,
      async (_context) => {
        return (
          activeDocument.activeElement?.matches("[data-query-vault-input]") ??
          false
        );
      },
      undefined,
      { what: "the vault property input in the Table to take focus" },
    );
    await typeText("to-read");
    await key("Enter");
    await frontmatterWhen(
      notePath(tieSecond),
      (properties) => properties["zt-status"] === "to-read",
    );

    const sameLine = async (name: string) => {
      const restLine = await obRun(
        run.vaultId,
        async ({ app }, { tieFirst, name }) => {
          const el = (
            app.workspace.getLeavesOfType("zotlit-query-file")[0]!
              .view as import("obsidian").ItemView
          ).contentEl.querySelector<HTMLElement>(
            `[data-query-key="${tieFirst}"] [data-query-vault-cell][data-query-vault-name="${name}"]`,
          )!;
          const row = el
            .closest<HTMLTableRowElement>("tr")!
            .getBoundingClientRect().top;
          const editor = el.querySelector<HTMLElement>(
            "[data-query-vault-editor]",
          )!;
          const chip = (editor ?? el).querySelector<HTMLElement>(
            "[data-query-vault-chip]",
          )!;
          if (chip != null) return chip.getBoundingClientRect().top - row;
          const field =
            editor != null
              ? editor.querySelector<HTMLInputElement>("textarea,input")!
              : el.querySelector<HTMLElement>("[data-query-vault-date]")!;
          if (field != null) {
            const style = getComputedStyle(field);
            return (
              field.getBoundingClientRect().top +
              Number.parseFloat(style.borderTopWidth) +
              Number.parseFloat(style.paddingTop) -
              row
            );
          }
          const walker = activeDocument.createTreeWalker(
            el,
            NodeFilter.SHOW_TEXT,
            { acceptNode: (n) => (n.textContent!.trim() ? 1 : 3) },
          );
          const host = walker.nextNode()!.parentElement!;
          const style = getComputedStyle(host);
          return (
            host.getBoundingClientRect().top +
            Number.parseFloat(style.borderTopWidth) +
            Number.parseFloat(style.paddingTop) -
            row
          );
        },
        { tieFirst, name },
      );
      await click({ key: tieFirst, name });
      await obRunUntil(
        run.vaultId,
        async (_context) => {
          return (
            activeDocument.activeElement?.matches("[data-query-vault-input]") ??
            false
          );
        },
        undefined,
        {
          what: "the vault property input in the Table to take focus after the first edit",
        },
      );
      const editLine = await obRun(
        run.vaultId,
        async ({ app }, { tieFirst, name }) => {
          const el = (
            app.workspace.getLeavesOfType("zotlit-query-file")[0]!
              .view as import("obsidian").ItemView
          ).contentEl.querySelector<HTMLElement>(
            `[data-query-key="${tieFirst}"] [data-query-vault-cell][data-query-vault-name="${name}"]`,
          )!;
          const row = el
            .closest<HTMLTableRowElement>("tr")!
            .getBoundingClientRect().top;
          const editor = el.querySelector<HTMLElement>(
            "[data-query-vault-editor]",
          )!;
          const chip = (editor ?? el).querySelector<HTMLElement>(
            "[data-query-vault-chip]",
          )!;
          if (chip != null) return chip.getBoundingClientRect().top - row;
          const field =
            editor != null
              ? editor.querySelector<HTMLInputElement>("textarea,input")!
              : el.querySelector<HTMLElement>("[data-query-vault-date]")!;
          if (field != null) {
            const style = getComputedStyle(field);
            return (
              field.getBoundingClientRect().top +
              Number.parseFloat(style.borderTopWidth) +
              Number.parseFloat(style.paddingTop) -
              row
            );
          }
          const walker = activeDocument.createTreeWalker(
            el,
            NodeFilter.SHOW_TEXT,
            { acceptNode: (n) => (n.textContent!.trim() ? 1 : 3) },
          );
          const host = walker.nextNode()!.parentElement!;
          const style = getComputedStyle(host);
          return (
            host.getBoundingClientRect().top +
            Number.parseFloat(style.borderTopWidth) +
            Number.parseFloat(style.paddingTop) -
            row
          );
        },
        { tieFirst, name },
      );
      expect(
        Math.abs(editLine - restLine),
        `${name}: first line ${restLine} at rest, ${editLine} editing`,
      ).toBeLessThan(0.5);
    };
    expect(
      await obRun(
        run.vaultId,
        async ({ app }, { propertyNames, tieFirst }) => {
          return propertyNames
            .map((name) =>
              (
                app.workspace.getLeavesOfType("zotlit-query-file")[0]!
                  .view as import("obsidian").ItemView
              ).contentEl
                .querySelector<HTMLElement>(
                  `[data-query-key="${tieFirst}"] [data-query-vault-name="${name}"]`,
                )
                ?.getAttribute("data-query-vault-type"),
            )
            .join();
        },
        { propertyNames: ["zt-rank", "zt-due", "zt-projects"], tieFirst },
      ),
    ).toBe("number,date,multitext");
    for (const name of ["zt-rank", "zt-due", "zt-projects"]) {
      await sameLine(name);
      await key("Escape");
      try {
        await obRunUntil(
          run.vaultId,
          async (_context) => {
            return (
              activeDocument.querySelector<HTMLElement>(
                "[data-query-vault-editor]",
              ) != null
            );
          },
          undefined,
          {
            ready: (value) => value === false,
            tries: 5,
            what: "the vault property editor in the Table to close",
          },
        );
        continue;
      } catch {
        // The first Escape ended a text edit; a second one closes the editor.
      }
      await key("Escape");
      await obRunUntil(
        run.vaultId,
        async (_context) => {
          return (
            activeDocument.querySelector<HTMLElement>(
              "[data-query-vault-editor]",
            ) != null
          );
        },
        undefined,
        {
          ready: (value) => value === false,
          what: "the vault property editor in the Table to close after the edit commits",
        },
      );
    }
    await sameLine("zt-status");
    await obRunUntil(
      run.vaultId,
      async (_context) => {
        return [
          ...activeDocument.querySelectorAll<HTMLElement>(
            ".suggestion-container .suggestion-item",
          ),
        ]
          .map((item) => item.textContent)
          .join("|");
      },
      undefined,
      {
        ready: (value) => value === "unread",
        what: "the vault value suggestions to list only the matching unread value",
      },
    );
    await obRun(
      run.vaultId,
      async (_context) => {
        (activeDocument.activeElement as HTMLInputElement).select();
      },
      undefined,
    );
    await typeText("read");
    await key("Enter", ["shift"]);
    await frontmatterWhen(
      notePath(tieFirst),
      (properties) => properties["zt-status"] === "read",
    );

    await click({
      key: tieFirst,
      name: "zt-done",
      part: "[data-query-vault-checkbox]",
    });
    await frontmatterWhen(
      notePath(tieFirst),
      (properties) => properties["zt-done"] === true,
    );

    await click({ key: tieFirst, name: "zt-projects" });
    await obRunUntil(
      run.vaultId,
      async (_context) => {
        return (
          activeDocument.activeElement?.matches("[data-query-vault-input]") ??
          false
        );
      },
      undefined,
      { what: "the vault property input in the Table to take focus again" },
    );
    await typeText("c");
    await key("Enter");
    await key("Backspace");

    await obRunUntil(
      run.vaultId,
      async (_context) => {
        return (
          activeDocument.activeElement?.matches(
            '[data-query-vault-chip="c"]',
          ) ?? false
        );
      },
      undefined,
      { what: "the vault property chip labelled c to take focus" },
    );
    await key("F10", ["shift"]);

    await obRun(run.vaultId, async ({ page }) => {
      await page.menu("the vault value menu");
    });
    await key("Delete");
    expect(
      await obRun(
        run.vaultId,
        async ({ app }, { tieFirst }) => {
          return (
            (
              app.workspace.getLeavesOfType("zotlit-query-file")[0]!
                .view as import("obsidian").ItemView
            ).contentEl
              .querySelector<HTMLElement>(
                `[data-query-key="${tieFirst}"] [data-query-vault-cell][data-query-vault-name="zt-projects"]`,
              )!
              .querySelector<HTMLElement>('[data-query-vault-chip="c"]') !=
              null &&
            activeDocument.querySelector<HTMLElement>("body > .menu") != null
          );
        },
        { tieFirst },
      ),
    ).toBe(true);
    await key("Escape");
    await obRunUntil(
      run.vaultId,
      async (_context) => {
        return (
          activeDocument.querySelector<HTMLElement>("body > .menu") != null
        );
      },
      undefined,
      {
        ready: (value) => value === false,
        what: "the vault value menu to close",
      },
    );
    expect(
      await obRun(
        run.vaultId,
        async (_context) => {
          return (
            activeDocument.activeElement?.matches(
              '[data-query-vault-chip="c"]',
            ) ?? false
          );
        },
        undefined,
      ),
    ).toBe(true);
    await key("Escape");
    await obRunUntil(
      run.vaultId,
      async (_context) => {
        return (
          activeDocument.activeElement?.matches("[data-query-vault-input]") ??
          false
        );
      },
      undefined,
      { what: "the vault property input to take focus after the menu closes" },
    );
    await key("Backspace");
    await obRunUntil(
      run.vaultId,
      async (_context) => {
        return (
          activeDocument.activeElement?.matches(
            '[data-query-vault-chip="c"]',
          ) ?? false
        );
      },
      undefined,
      {
        what: "the vault property chip labelled c to take focus after the menu closes",
      },
    );
    await click(
      {
        key: tieFirst,
        name: "zt-projects",
        part: '[data-query-vault-chip="c"]',
      },
      "right",
    );

    await click({ menuLabel: run.m.query_view_vault_chip_edit() });
    await obRunUntil(
      run.vaultId,
      async (_context) => {
        return (
          activeDocument.activeElement?.matches(
            "[data-query-vault-chip-input]",
          ) ?? false
        );
      },
      undefined,
      { what: "the vault chip input to take focus" },
    );
    await typeText(", d");
    await obRunUntil(
      run.vaultId,
      async (_context) => {
        const focused = activeDocument.activeElement;
        return focused?.matches("[data-query-vault-chip-input]")
          ? (focused as HTMLInputElement).value
          : null;
      },
      undefined,
      {
        ready: (value) => value === "c, d",
        what: "the vault chip input to hold the expected typed value",
      },
    );
    await key("Enter");
    await obRunUntil(
      run.vaultId,
      async (_context) => {
        return (
          activeDocument.activeElement?.matches(
            '[data-query-vault-chip="c, d"]',
          ) ?? false
        );
      },
      undefined,
      { what: "the vault property chip labelled c, d to take focus" },
    );
    expect(
      await obRun(
        run.vaultId,
        async ({ app, require }) => {
          const el = (
            app.workspace.getLeavesOfType("zotlit-query-file")[0]!
              .view as import("obsidian").ItemView
          ).contentEl;
          const table = el.querySelector<HTMLElement>("[data-query-table]")!;
          const box = el.getBoundingClientRect();
          let x = 0,
            y = 0,
            found = false;
          for (let dy = 8; dy < box.height && !found; dy += 8)
            for (let dx = 8; dx < box.width && !found; dx += 16) {
              x = box.left + dx;
              y = box.bottom - dy;
              const hit = activeDocument.elementFromPoint(x, y);
              found =
                !!hit &&
                el.contains(hit) &&
                !table.contains(hit) &&
                hit.closest<HTMLInputElement>(
                  "button,input,select,a,[role],[tabindex],[popover]",
                ) == null;
            }
          if (!found) return "no empty space";
          const zoom = require("electron").webFrame.getZoomFactor();
          const point = { x: Math.round(x * zoom), y: Math.round(y * zoom) };
          const contents = require("@electron/remote").getCurrentWebContents();
          contents.sendInputEvent({ type: "mouseMove", ...point });
          contents.sendInputEvent({
            type: "mouseDown",
            button: "left",
            clickCount: 1,
            ...point,
          });
          contents.sendInputEvent({
            type: "mouseUp",
            button: "left",
            clickCount: 1,
            ...point,
          });
          return "clicked";
        },
        undefined,
      ),
    ).toBe("clicked");
    await frontmatterWhen(notePath(tieFirst), (properties) =>
      ["a", "c, d"].every((item) =>
        (properties["zt-projects"] as string[] | undefined)?.includes(item),
      ),
    );
    await tableWhen((table) => !table.editing);

    await click({ key: fresh, name: "zt-status", part: "td" });
    await obRunUntil(
      run.vaultId,
      async (_context) => {
        return (
          activeDocument.activeElement?.matches("[data-query-vault-input]") ??
          false
        );
      },
      undefined,
      {
        what: "the vault property input in the Query Table to take keyboard focus",
      },
    );
    await typeText("queued");
    await key("Enter");
    let createdPath: string | null = null;
    expect(
      await waitFor(async () => {
        const found = await obRun(
          run.vaultId,
          async ({ zotlit, page }, { fresh }) => {
            const note = zotlit.services.bridge.runSync(
              zotlit.services.noteIndex.getNotesByItemKey(fresh),
            )[0];
            if (note) return note.path;
            const prompt =
              activeDocument.querySelector<HTMLInputElement>(".prompt input")!;
            if (prompt != null) page.input.legacyKeydown(prompt, "Enter");
            return "none";
          },
          { fresh },
        );
        if (found !== "none") createdPath = found;
        return found !== "none";
      }, 80),
    ).toBe(true);
    created.push(createdPath!);
    await frontmatterWhen(
      createdPath!,
      (properties) => properties["zt-status"] === "queued",
    );

    await obRun(
      run.vaultId,
      async ({ app }, { path, viewYaml }) => {
        await app.vault.modify(app.vault.getFileByPath(path)!, viewYaml);
      },
      {
        path,
        viewYaml: viewText(
          [
            "        - 'vault[\"zt-done\"] == true'",
            "    sort:",
            "      - property: date",
            "        direction: ASC",
            "      - property: vault.zt-rank",
            "        direction: DESC",
          ].join("\n"),
        ),
      },
    );
    const sorted = await tableWhen(
      (table) =>
        table.rows.length === 2 &&
        table.rows.join() === [tieSecond, tieFirst].join(),
    );
    expect(sorted.rows).toEqual([tieSecond, tieFirst]);
  }, 180000);

  it("opens a vault cell's editor down from a middle row and up from the last row, inside the box, with no row moved", async () => {
    const path = "query-files/Editor side.zotquery";
    const keys = [
      "BUSH45AA",
      "GRFLD55A",
      "NELSN65A",
      "SMALL73A",
      "LHMNN82A",
      "BRNRS52A",
      "AHRNS27A",
      "MATSC29A",
    ];
    const [last, middle] = ["BUSH45AA", "NELSN65A"] as const;
    const layout = await obRun(run.vaultId, ({ app }) =>
      JSON.stringify(app.workspace.getLayout()),
    );
    const seeded = await obRun(
      run.vaultId,
      async ({ app, zotlit }, { last, middle }) => {
        const noteOf = (key: string) =>
          zotlit.services.bridge.runSync(
            zotlit.services.noteIndex.getNotesByItemKey(key),
          )[0]!;
        const target = noteOf(middle);
        const original = await app.vault.read(target);
        const text = app.metadataCache.getFileCache(noteOf(last))!.frontmatter![
          "note"
        ] as string;
        await app.fileManager.processFrontMatter(
          target,
          (fm: Record<string, unknown>) => {
            fm["note"] = text;
          },
        );
        return { path: target.path, original, text };
      },
      { last, middle },
    );
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ app }, { path, seeded, layout }) => {
          for (const leaf of app.workspace.getLeavesOfType("zotlit-query-file"))
            leaf.detach();
          const file = app.vault.getFileByPath(path);
          if (file) await app.vault.delete(file);
          await app.vault.modify(
            app.vault.getFileByPath(seeded.path)!,
            seeded.original,
          );
          await app.workspace.changeLayout(JSON.parse(layout));
        },
        { path, seeded, layout },
      );
    });
    await obRun(
      run.vaultId,
      async ({ app }, { path, keys }) => {
        await app.vault.create(
          path,
          [
            "views:",
            "  - type: table",
            "    name: Editor side",
            "    from: items",
            `    filters: '${JSON.stringify(keys)}.contains(indexedKey)'`,
            "    sort:",
            "      - property: title",
            "        direction: DESC",
            "    order:",
            "      - title",
            "      - vault.note",
            "      - vault.summary",
            "",
          ].join("\n"),
        );
        const leaf = app.workspace.getLeaf("tab");
        await leaf.openFile(app.vault.getFileByPath(path)!);
        app.workspace.setActiveLeaf(leaf, { focus: true });
      },
      { path, keys },
    );
    await raiseWindow(run.vaultId);
    const rows = await obRunUntil(
      run.vaultId,
      async ({ app }, { middle, text }) => {
        const view = app.workspace.getLeavesOfType("zotlit-query-file")[0]
          ?.view as import("@zotlit/query-views/obsidian/query-view/file-view.ts").QueryFileView;
        if (view == null) return [];
        await view.query.settled;
        const box =
          view.contentEl.querySelector<HTMLElement>(".zt-table-scroller");
        const rows = [
          ...(box?.querySelectorAll<HTMLElement>(
            'tr[data-query-table-row="item"]',
          ) ?? []),
        ];
        const shown = box
          ?.querySelector(
            `[data-query-key="${middle}"] [data-query-vault-name="note"]`,
          )
          ?.textContent?.includes(text);
        if (!box || !shown || rows.length === 0) return [];
        box.style.flex = "none";
        box.style.height = `${box.querySelector("thead")!.offsetHeight + 5 * rows[0]!.offsetHeight}px`;
        return rows.map((row) => row.getAttribute("data-query-key")!);
      },
      { middle, text: seeded.text },
      {
        what: "the Editor side Table with the long note on its middle row",
        ready: (rows) => rows.length === keys.length,
      },
    );
    expect(rows.at(-1)).toBe(last);
    expect(rows.indexOf(middle)).toBeGreaterThan(0);
    expect(rows.indexOf(middle)).toBeLessThan(keys.length - 2);

    expectEditorSide(
      await openEditorAt(run.vaultId, {
        key: middle,
        name: "note",
        place: "top",
      }),
      false,
    );
    expectEditorSide(
      await openEditorAt(run.vaultId, {
        key: last,
        name: "note",
        place: "end",
      }),
      true,
    );
    const typed = await openEditorAt(run.vaultId, {
      key: last,
      name: "summary",
      place: "end",
      lines: 3,
    });
    expectEditorSide(typed, true);
    expect(typed.caret, "the caret shown at the end of the text").toBe(true);
  }, 120_000);

  it("groups a List and Cards view of Items by item type, Collection and tag, as the Table does", async () => {
    const layout = await obRun(
      run.vaultId,
      async ({ app }) => {
        return JSON.stringify(app.workspace.getLayout());
      },
      undefined,
    );
    const paths: string[] = [];
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ app }, { paths, layout }) => {
          for (const leaf of app.workspace.getLeavesOfType("zotlit-query-file"))
            leaf.detach();
          for (const path of paths) {
            const file = app.vault.getFileByPath(path)!;
            if (file != null) await app.vault.delete(file);
          }
          await app.workspace.changeLayout(JSON.parse(layout));
        },
        { paths, layout },
      );
    });
    const itemTypes = [
      "Book",
      "Book Section",
      "Conference Paper",
      "Journal Article",
      "Letter",
      "Preprint",
      "Thesis",
    ];
    const none = run.m.query_view_group_none();
    const cases: {
      name: string;
      type: "list" | "cards" | "table";
      group: string;
      order?: string[];
      headings: string[];
      unused?: string;
    }[] = [
      {
        name: "List by item type",
        type: "list",
        group: "itemType",
        order: ["title"],
        headings: itemTypes,
      },
      {
        name: "Cards by Collection",
        type: "cards",
        group: "collections[]",
        headings: [
          "Personal only",
          "Personal only/Personal child",
          "Shared key",
          none,
        ],
      },
      {
        name: "List by tag",
        type: "list",
        group: "tags[]",
        headings: [
          "fixture-core",
          "methodology",
          "read-later",
          "research-practice",
          "visualization",
          none,
        ],
      },
      {
        name: "List by tag showing tags",
        type: "list",
        group: "tags[]",
        order: ["title", "tags"],
        headings: [
          "fixture-core",
          "methodology",
          "read-later",
          "research-practice",
          "visualization",
          none,
        ],
        unused: run.m.query_view_unshown({
          dataset: run.m.query_view_dataset_items(),
          properties: run.m.query_view_property_tag(),
        }),
      },
      {
        name: "Table by item type",
        type: "table",
        group: "itemType",
        order: ["title"],
        headings: itemTypes,
      },
    ];
    for (const { name, type, group, order, unused, headings } of cases) {
      const path = `query-files/${name}.zotquery`;
      paths.push(path);
      const text = [
        "views:",
        `  - type: ${type}`,
        `    name: ${name}`,
        "    from: items",
        "    groupBy:",
        `      property: ${group}`,
        "      direction: ASC",
        ...(order ? ["    order:", ...order.map((p) => `      - ${p}`)] : []),
        "    limit: 100",
        "",
      ].join("\n");
      await obRun(
        run.vaultId,
        async ({ app }, { path, text }) => {
          const file = await app.vault.create(path, text);
          const leaf = app.workspace.getLeaf("tab");
          await leaf.openFile(file);
          app.workspace.setActiveLeaf(leaf, { focus: true });
        },
        { path, text },
      );

      let shown: {
        rows: number;
        headings: string[];
        unused: string | null;
      } | null = null;
      const settled = await waitFor(async () => {
        shown = JSON.parse(
          await obRun(
            run.vaultId,
            async ({ app }, { expectedPath }) => {
              const view = app.workspace.getMostRecentLeaf()!.view;
              if (
                view.getViewType() !== "zotlit-query-file" ||
                (view as import("obsidian").FileView).file?.path !==
                  expectedPath
              )
                return "null";
              await (
                view as import("@zotlit/query-views/obsidian/query-view/file-view.ts").QueryFileView
              ).query.settled;
              const el = (view as import("obsidian").ItemView).contentEl;
              return JSON.stringify({
                rows: el.querySelectorAll<HTMLTableRowElement>(
                  '[data-query-row], [data-query-table-row="item"]',
                ).length,
                headings: [
                  ...el.querySelectorAll<HTMLElement>("[data-query-group]"),
                ].map((n) => n.textContent),
                unused:
                  el.querySelector<HTMLElement>("[data-query-unused]")
                    ?.textContent ?? null,
              });
            },
            { expectedPath: path },
          ),
        ) as typeof shown;
        return shown !== null && shown.rows > 0;
      }, 120);
      if (!settled) throw new Error(`${name}: ${JSON.stringify(shown)}`);
      expect({ name, ...shown! }).toMatchObject({
        name,
        headings,
        unused: unused ?? null,
      });
    }
  }, 180000);
});
