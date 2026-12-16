import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { reachable } from "./e2e-run-fixture.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import { obRun } from "./obsidian-cli.ts";

const CHINESE_OPERATORS: readonly string[] = Object.entries(
  JSON.parse(
    readFileSync(
      new URL("../../../messages/zh-CN.json", import.meta.url),
      "utf8",
    ),
  ) as Record<string, unknown>,
).flatMap(([key, text]) =>
  key.startsWith("workbench_filter_op_") && typeof text === "string"
    ? [text]
    : [],
);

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

  it("reads a saved list of types as one is one of row with the names of the types, adds a type by its name, and turns a collection row into a within one of row", async () => {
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
          chips: chips(types),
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
          typeChips: chips(rows()[0]),
          typesSaved,
          collectionRow: {
            operator: rows()[1]?.querySelector("select")?.value,
            chips: chips(rows()[1]),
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
      chips: ["Journal Article", "Book"],
    });
    expect(result.typeChips).toEqual(["Journal Article", "Book", "Thesis"]);
    expect(result.typesSaved).toContain(
      '(itemType == "journalArticle" || itemType == "book" || itemType == "thesis")',
    );
    expect(result.collectionRow).toEqual({
      operator: "within-any-of",
      chips: ["Thesis", "Reading"],
    });
    expect(result.collectionsSaved).toContain(
      '(collections.within("Thesis") || collections.within("Reading"))',
    );
  });

  it.each([412, 360, 320])(
    "shows each operator label whole, in English and in Chinese, in a window %i px wide",
    async (phone) => {
      const path = "query-files/Filter at phone width.zotquery";
      const source = `views:\n  - type: table\n    name: Items\n    from: items\n    order:\n      - title\n    limit: 5\n    filters:\n      and:\n        - title.contains("Nature")\n        - '!(date.year >= 2015 && date.year <= 2024)'\n        - (collections.within("Thesis") || collections.within("Reading"))\n        - '!creators.named("Posner")'\n        - hasColor("red", "yellow")\n`;
      const result = await obRun(
        run.vaultId,
        async (
          { app, page: pageHelpers },
          { path, source, phone, chinese },
        ) => {
          const { until } = pageHelpers;
          await using cleanup = new AsyncDisposableStack();
          const win = (
            require("@electron/remote") as {
              getCurrentWindow(): {
                getContentSize(): [number, number];
                setContentSize(w: number, h: number): void;
              };
            }
          ).getCurrentWindow();
          const [width, height] = win.getContentSize();
          cleanup.defer(() => win.setContentSize(width, height));
          win.setContentSize(phone, 860);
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
          app.workspace.leftSplit.collapse();
          app.workspace.rightSplit.collapse();
          await until("a window as narrow as a phone", () =>
            el.win.innerWidth === phone ? true : null!,
          );
          await until("the Filter button in view", () => {
            const button = el.querySelector<HTMLElement>(
              '[data-query-toolbar="filter"]',
            );
            const box = button?.getBoundingClientRect();
            return box &&
              button?.contains(
                el.doc.elementFromPoint(
                  (box.left + box.right) / 2,
                  (box.top + box.bottom) / 2,
                ),
              )
              ? true
              : null!;
          });
          const popover = await pageHelpers.openToolbarPopover(el, "filter");
          const operators = await until(
            "the operators of the five rows",
            () => {
              const found = [
                ...popover.querySelectorAll<HTMLSelectElement>(
                  '[data-filter-section="view"] [data-part=predicate] select',
                ),
              ];
              return found.length === 5 ? found : null!;
            },
          );
          const px = (value: string) => Number.parseFloat(value);
          const labels: string[] = [];
          const cut: string[] = [];
          const widest = (
            text: string,
            room: number,
            style: CSSStyleDeclaration,
          ) => {
            const measure = el.doc.body.createDiv();
            Object.assign(measure.style, {
              position: "absolute",
              visibility: "hidden",
              font: style.font,
              lineHeight: style.lineHeight,
              letterSpacing: style.letterSpacing,
              whiteSpace: style.whiteSpace,
              wordBreak: style.wordBreak,
              overflowWrap: style.overflowWrap,
              width: `${room + 0.5}px`,
            });
            const span = measure.createSpan({ text });
            const line = Math.max(
              ...[...span.getClientRects()].map((rect) => rect.width),
            );
            const lines = measure.getBoundingClientRect().height;
            measure.remove();
            return { line, lines };
          };
          const roomOf = (select: HTMLSelectElement) => {
            const style = getComputedStyle(select);
            const box = select.getBoundingClientRect();
            return {
              style,
              width:
                box.width -
                px(style.paddingLeft) -
                px(style.paddingRight) -
                px(style.borderLeftWidth) -
                px(style.borderRightWidth),
              height:
                box.height -
                px(style.paddingTop) -
                px(style.paddingBottom) -
                px(style.borderTopWidth) -
                px(style.borderBottomWidth),
            };
          };
          const isCut = (select: HTMLSelectElement, text: string) => {
            const room = roomOf(select);
            const { line, lines } = widest(text, room.width, room.style);
            return line > room.width + 0.5 || lines > room.height + 0.5;
          };
          for (const select of operators) {
            const shown = select.selectedIndex;
            for (const [at, option] of [...select.options].entries()) {
              select.selectedIndex = at;
              labels.push(option.text);
              if (isCut(select, option.text)) cut.push(option.text);
            }
            select.selectedIndex = shown;
            const option = select.options[shown]!;
            const english = option.text;
            for (const label of chinese) {
              option.text = label;
              if (isCut(select, label)) cut.push(label);
            }
            option.text = english;
          }
          return { labels, cut: [...new Set(cut)] };
        },
        { path, source, phone, chinese: CHINESE_OPERATORS },
      );
      expect(result.labels).toEqual(
        expect.arrayContaining([
          "does not contain, match case",
          "has no year, or is not between",
          "is in or under one of",
          "does not have the name",
          "has none of",
        ]),
      );
      expect(result.cut).toEqual([]);
    },
  );

  it("paints a condition's tooltip above the Filter popover, under its button", async () => {
    const path = "query-files/Filter tooltip.zotquery";
    const source = `views:\n  - type: table\n    name: Items\n    from: items\n    order:\n      - title\n    limit: 5\n    filters:\n      and:\n        - itemType == "journalArticle"\n`;
    const result = await obRun(
      run.vaultId,
      async ({ app, page: pageHelpers }, { path, source }) => {
        const { until } = pageHelpers;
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
        cleanup.defer(() => {
          document.body.dispatchEvent(new PointerEvent("pointerup"));
        });
        await leaf.openFile(file);
        app.workspace.setActiveLeaf(leaf, { focus: true });
        await (
          leaf.view as import("@zotlit/query-views/obsidian/query-view/file-view.ts").QueryFileView
        ).query.settled;
        const el = (leaf.view as import("obsidian").ItemView).contentEl;
        const popover = await pageHelpers.openToolbarPopover(el, "filter");
        const remove = await until("remove button", () =>
          popover.querySelector<HTMLElement>(
            '[data-filter-section="view"] [aria-label="Remove condition"]',
          )!,
        );
        const hover = { bubbles: true, pointerType: "mouse", view: el.win };
        remove.dispatchEvent(new PointerEvent("pointermove", hover));
        remove.dispatchEvent(new PointerEvent("pointermove", hover));
        remove.dispatchEvent(new PointerEvent("pointerover", hover));
        const tooltip = await until("tooltip", () =>
          el.doc.querySelector<HTMLElement>(".tooltip")!,
        );
        const box = tooltip.getBoundingClientRect();
        const button = remove.getBoundingClientRect();
        const shell = popover.getBoundingClientRect();
        const x =
          (Math.max(box.left, shell.left) + Math.min(box.right, shell.right)) /
          2;
        const y =
          (Math.max(box.top, shell.top) + Math.min(box.bottom, shell.bottom)) /
          2;
        tooltip.style.pointerEvents = "auto";
        const painted = el.doc.elementFromPoint(x, y);
        tooltip.style.pointerEvents = "";
        return {
          onTop: painted === tooltip,
          underButton:
            box.left <= (button.left + button.right) / 2 &&
            box.right >= (button.left + button.right) / 2,
          gap: box.top - button.bottom,
          arrowShown: getComputedStyle(tooltip).overflow === "visible",
          popoverOpen: popover.isConnected,
        };
      },
      { path, source },
    );
    expect(result.onTop).toBe(true);
    expect(result.underButton).toBe(true);
    expect(result.gap).toBeGreaterThanOrEqual(0);
    expect(result.gap).toBeLessThan(16);
    expect(result.arrowShown).toBe(true);
    expect(result.popoverOpen).toBe(true);
  });
});
