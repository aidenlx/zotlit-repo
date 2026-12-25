import { describe, expect, it } from "vitest";

import { parseQueryFile } from "@zotlit/query-views/core/query-view/query-file.ts";
import { ANNOTATIONS, ATTACHMENTS, ITEMS } from "@zotlit/scripts/fixture";

import { reachable } from "./e2e-run-fixture.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import { obRun, obRunUntil } from "./obsidian-cli.ts";

/** Two papers have a purple annotation, and one of them has this tag on it. */
const TAG = "figure";
const COLORS = { purple: "#a28ae5", yellow: "#ffd400" } as const;

/** The papers that have one annotation with the color and the tag. */
const taggedIn = (color: keyof typeof COLORS) =>
  ITEMS.filter(({ itemID }) =>
    ANNOTATIONS.some(
      (annotation) =>
        annotation.color === COLORS[color] &&
        annotation.tags?.some(({ name }) => name === TAG) &&
        ATTACHMENTS.find((pdf) => pdf.itemID === annotation.parentItemID)
          ?.parentItemID === itemID,
    ),
  ).map(({ key }) => key);

describe.skipIf(!reachable)("End-to-end Run", () => {
  registerEndToEndRunHooks();

  it("finds a Zotero field by a common word in the Filter's property list, reads a saved match-case row, and stores the default text row", async () => {
    const path = "query-files/Filter by journal.zotquery";
    const source = `views:\n  - type: table\n    name: Items\n    from: items\n    order:\n      - title\n    limit: 5\n    filters:\n      and:\n        - title.contains("Nature")\n`;
    const result = await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }, { path, source }) => {
        const { press, until } = pageHelpers;
        await using cleanup = new AsyncDisposableStack();
        const layout = app.workspace.getLayout();
        cleanup.defer(() => app.workspace.changeLayout(layout));
        const file = cleanup.adopt(
          await app.vault.create(path, source),
          (file) => app.vault.delete(file),
        );
        const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (leaf) =>
          leaf.detach(),
        );
        cleanup.defer(() => {
          pageHelpers.closePopovers(document);
        });
        await leaf.openFile(file);
        app.workspace.setActiveLeaf(leaf, { focus: true });
        await (
          leaf.view as import("@zotlit/query-views/obsidian/query-view/file-view.ts").QueryFileView
        ).query.settled;
        const el = (leaf.view as import("obsidian").ItemView).contentEl;
        const popover = await pageHelpers.openToolbarPopover(el, "filter");
        const savedOperator = await until("saved match-case operator", () => {
          const select = popover.querySelector<HTMLSelectElement>(
            '[data-filter-section="view"] [data-condition-row] select',
          );
          return select?.value === "contains-match-case" ? select : null!;
        });
        const savedRow = {
          operator: savedOperator.value,
          firstOperators: [...savedOperator.options]
            .slice(0, 4)
            .map((option) => option.value),
          value: popover.querySelector<HTMLInputElement>(
            '[data-filter-section="view"] [data-condition-row] input',
          )?.value,
        };
        const kind = await until("property select", () =>
          popover.querySelector<HTMLButtonElement>(
            '[data-filter-section="view"] [data-condition-row] [role=combobox]',
          )!,
        );
        press(kind, "property select");
        const list = await until("property list", () =>
          el.doc.querySelector<HTMLElement>("[data-select-popup]")!,
        );
        const search = await until("search field", () =>
          list.querySelector<HTMLInputElement>("input")!,
        );
        search.focus();
        await until(
          "focus in the search",
          () => el.doc.activeElement === search,
        );
        pageHelpers.input.insertText(el.doc, "journal");
        const row = await until("the journal row", () =>
          list.querySelector<HTMLElement>(
            '[role=option][data-value="field:publicationTitle"]',
          )!,
        );
        const offered = [
          ...list.querySelectorAll<HTMLElement>("[role=option]"),
        ].map((option) => option.dataset.value ?? "");
        press(row, "the journal row");
        await until(
          "the row reads the field",
          () => kind.dataset.value === "field:publicationTitle",
        );
        const value = await until("value field", () =>
          popover.querySelector<HTMLInputElement>(
            '[data-filter-section="view"] [data-condition-row] input',
          )!,
        );
        value.focus();
        await until("focus in the value", () => el.doc.activeElement === value);
        pageHelpers.input.insertText(el.doc, "Nature");
        const saved = await until("the file saves", async () => {
          const text = await app.vault.read(file);
          return text.includes('publicationTitle.icontains("Nature")') && text;
        });
        return { offered, saved, savedRow };
      },
      { path, source },
    );
    expect(result.savedRow).toEqual({
      operator: "contains-match-case",
      firstOperators: [
        "contains",
        "does-not-contain",
        "contains-match-case",
        "does-not-contain-match-case",
      ],
      value: "Nature",
    });
    expect(result.offered).toContain("field:journalAbbreviation");
    expect(result.offered).not.toContain("item-title");
    expect(result.saved).toContain('publicationTitle.icontains("Nature")');
    expect(result.saved).not.toMatch(/journal\b/);
  });

  it("reads a saved list of types as one is one of row, adds a type by its name, and turns a collection row into a within one of row", async () => {
    const path = "query-files/Filter lists.zotquery";
    const source = `views:\n  - type: table\n    name: Items\n    from: items\n    order:\n      - title\n    limit: 5\n    filters:\n      and:\n        - (itemType == "journalArticle" || itemType == "book")\n        - collections.within("Thesis")\n        - (date.year >= 2015 && date.year <= 2024)\n`;
    const result = await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }, { path, source }) => {
        const { until, pick } = pageHelpers;
        await using cleanup = new AsyncDisposableStack();
        const layout = app.workspace.getLayout();
        cleanup.defer(() => app.workspace.changeLayout(layout));
        const file = cleanup.adopt(
          await app.vault.create(path, source),
          (file) => app.vault.delete(file),
        );
        const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (leaf) =>
          leaf.detach(),
        );
        cleanup.defer(() => {
          pageHelpers.closePopovers(document);
        });
        await leaf.openFile(file);
        app.workspace.setActiveLeaf(leaf, { focus: true });
        await (
          leaf.view as import("@zotlit/query-views/obsidian/query-view/file-view.ts").QueryFileView
        ).query.settled;
        const el = (leaf.view as import("obsidian").ItemView).contentEl;
        const popover = await pageHelpers.openToolbarPopover(el, "filter");
        const rows = () => [
          ...popover.querySelectorAll<HTMLElement>(
            '[data-filter-section="view"] [data-condition-row]',
          ),
        ];
        const chips = (row: HTMLElement | undefined) =>
          [
            ...(row?.querySelectorAll<HTMLElement>(
              "[data-chip-input] .multi-select-pill-content",
            ) ?? []),
          ].map((chip) => chip.textContent);
        const addChip = async (row: HTMLElement, text: string) => {
          const input = await until(`the chip field for ${text}`, () =>
            row.querySelector<HTMLInputElement>("[data-part=chip-input]")!,
          );
          input.focus();
          await until(
            "focus in the chip field",
            () => el.doc.activeElement === input,
          );
          pageHelpers.input.insertText(el.doc, text);
          await until(`the chip ${text}`, () => {
            pageHelpers.input.keydown(input, "Enter");
            return chips(row).includes(text);
          });
        };
        const saved = (text: string) =>
          until(`the file saves ${text}`, async () => {
            const read = await app.vault.read(file);
            return read.includes(text) && read;
          });
        const [types, , span] = await until("the three rows", () =>
          rows().length === 3 ? rows() : null!,
        );
        const spanBoxes = [
          ...span!.querySelectorAll<HTMLInputElement>("input[type=number]"),
        ].map((box) => [box.getAttribute("aria-label"), box.value]);
        const typeRow = {
          operator: types!.querySelector("select")?.value,
        };
        await addChip(types!, "Thesis");
        const typesSaved = await saved(
          '(itemType == "journalArticle" || itemType == "book" || itemType == "thesis")',
        );
        await pick(
          rows()[1]!.querySelector("select"),
          "within-any-of",
          "the operator of the collection row",
        );
        await addChip(
          await until("the chips of the collection row", () =>
            rows()[1]?.querySelector("[data-part=chip-input]")
              ? rows()[1]!
              : null!,
          ),
          "Reading",
        );
        const collectionsSaved = await saved(
          '(collections.within("Thesis") || collections.within("Reading"))',
        );
        return {
          spanBoxes,
          typeRow,
          typesSaved,
          collectionRow: {
            operator: rows()[1]?.querySelector("select")?.value,
          },
          collectionsSaved,
        };
      },
      { path, source },
    );
    expect(result.spanBoxes).toEqual([
      ["From", "2015"],
      ["To", "2024"],
    ]);
    expect(result.typeRow).toEqual({
      operator: "is-any-of",
    });
    expect(result.typesSaved).toContain(
      '(itemType == "journalArticle" || itemType == "book" || itemType == "thesis")',
    );
    expect(result.collectionRow).toEqual({
      operator: "within-any-of",
    });
    expect(result.collectionsSaved).toContain(
      '(collections.within("Thesis") || collections.within("Reading"))',
    );
  });

  it("finds the papers with one annotation that has a color and a tag, keeps the group when the file opens again, and takes another color", async () => {
    const path = "query-files/One annotation.zotquery";
    await using cleanup = new AsyncDisposableStack();
    const open = () =>
      obRun(
        run.vaultId,
        async ({ app }, { path }) => {
          const leaf = app.workspace.getLeaf("tab");
          for (const old of app.workspace.getLeavesOfType("zotlit-query-file"))
            old.detach();
          await leaf.openFile(app.vault.getFileByPath(path)!);
          app.workspace.setActiveLeaf(leaf, { focus: true });
        },
        { path },
      );
    const untilSaved = async (color: keyof typeof COLORS) => {
      const papers = taggedIn(color).toSorted();
      expect(papers.length).toBeGreaterThan(0);
      const group = `annotations.filter(value.colorName == "${color}" && (value.tags.contains("${TAG}") || value.attachment.tags.contains("${TAG}") || tags.contains("${TAG}"))).length > 0`;
      await obRunUntil(
        run.vaultId,
        async ({ app }, { path }) => {
          const { contentEl } = app.workspace.getLeavesOfType(
            "zotlit-query-file",
          )[0]!.view as import("obsidian").ItemView;
          return {
            text: await app.vault.adapter.read(path),
            rows: Array.from(
              contentEl.querySelectorAll('tr[data-query-table-row="item"]'),
              (row) => row.getAttribute("data-query-key")!,
            ).toSorted(),
          };
        },
        { path },
        {
          ready: ({ text, rows }) =>
            JSON.stringify(parseQueryFile(text).views[0]?.filters) ===
              JSON.stringify({ and: [group] }) &&
            JSON.stringify(rows) === JSON.stringify(papers),
          what: `one annotation in ${color} with the tag ${TAG} in the file, and its papers`,
          tries: 120,
        },
      );
    };
    cleanup.defer(() =>
      obRun(
        run.vaultId,
        async ({ app, page }, { path }) => {
          page.closePopovers(document);
          for (const leaf of app.workspace.getLeavesOfType("zotlit-query-file"))
            leaf.detach();
          const file = app.vault.getFileByPath(path);
          if (file) await app.vault.delete(file);
        },
        { path },
      ),
    );
    await obRun(
      run.vaultId,
      async ({ app }, { path }) => {
        await app.vault.create(
          path,
          "views:\n  - type: table\n    name: Items\n    from: items\n    order:\n      - title\n    limit: 100\n",
        );
      },
      { path },
    );
    await open();
    await obRun(
      run.vaultId,
      async ({ app, page }, { addGroup, addCondition, tag }) => {
        const { press, until, pick } = page;
        const { contentEl } = app.workspace.getLeavesOfType(
          "zotlit-query-file",
        )[0]!.view as import("obsidian").ItemView;
        const popover = await page.openToolbarPopover(contentEl, "filter");
        const button = (within: Element, name: string) =>
          Array.from(within.querySelectorAll("button")).find(
            ({ textContent }) => textContent.trim() === name,
          );
        const view = popover.querySelector('[data-filter-section="view"]')!;
        press(button(view, addGroup), addGroup);
        const group = await until("the group about one annotation", () =>
          view.querySelector<HTMLElement>(
            '[data-part="group"][data-state="nested"]',
          ),
        );
        const rows = () =>
          group.querySelectorAll<HTMLElement>("[data-condition-row]");
        await pick(
          rows()[0]!.querySelector<HTMLSelectElement>(
            'select[data-part="control"]',
          ),
          "purple",
          "the color",
        );
        press(button(group, addCondition), addCondition);
        const second = await until("the second condition", () => rows()[1]);
        await pick(
          second.querySelector<HTMLButtonElement>("[role=combobox]"),
          "tag-line",
          "the property of the second condition",
        );
        const value = await until("the field of the tag", () =>
          second.querySelector("input"),
        );
        value.focus();
        page.input.insertText(document, tag);
      },
      {
        addGroup: run.m.workbench_match_add_annotation_group(),
        addCondition: run.m.workbench_match_add_condition(),
        tag: TAG,
      },
    );
    await untilSaved("purple");

    await open();
    await obRun(run.vaultId, async ({ app, page }) => {
      const { contentEl } = app.workspace.getLeavesOfType(
        "zotlit-query-file",
      )[0]!.view as import("obsidian").ItemView;
      const popover = await page.openToolbarPopover(contentEl, "filter");
      await page.pick(
        await page.until("the color of the saved group", () =>
          popover.querySelector<HTMLSelectElement>(
            '[data-part="group"][data-state="nested"] select[data-part="control"]',
          ),
        ),
        "yellow",
        "the color of the saved group",
      );
    });
    await untilSaved("yellow");
  });
});
