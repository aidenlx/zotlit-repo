import { describe, expect, it } from "vitest";

import { searchQueryFileText } from "@zotlit/query-views/core/query-view/search-query-file.ts";
import type { QueryFileView } from "@zotlit/query-views/obsidian/query-view/file-view.ts";
import { LIBRARIES } from "@zotlit/scripts/fixture";
import { stringContaining } from "@zotlit/shared/__fixtures__/matchers";

import { reachable } from "./e2e-run-fixture.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import type {
  ItemQueryReport,
  LibraryScopeReport,
} from "./e2e-run-query-types.ts";
import { byItem, itemsByModified } from "./e2e-run-query-types.ts";
import { revealQueryView, readQueryViewUntil } from "./note-query-view.ts";
import { cliCommand, obRun, obRunUntil, waitFor } from "./obsidian-cli.ts";
import type { EmptyView } from "./page-host.ts";
describe.skipIf(!reachable)("End-to-end Run", () => {
  registerEndToEndRunHooks();
  it("opens a Query File in a tab with cards grouped by Item, with Zotero closed", async () => {
    const layout = await obRun(run.vaultId, ({ app }) => {
      return JSON.stringify(app.workspace.getLayout());
    });
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ app }, { layout }) => {
          await app.workspace.changeLayout(JSON.parse(layout));
          return true;
        },
        { layout: layout },
      );
    });
    const scratchFiles: string[] = [];
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ app }, { paths }) => {
          for (const path of paths) {
            const file = app.vault.getFileByPath(path);
            if (file) await app.vault.delete(file);
          }
          return true;
        },
        { paths: scratchFiles },
      );
    });
    interface Tab {
      file: string;
      view: string | null;
      count: string | null;
      cards: string[];
      headings: string[];
      rows: string[];
      columns: {
        path: string;
        label: string;
      }[];
      diagnostic: string | null;
      problems: string | null;
      unresolved: string | null;
    }
    const tabWhen = async (ready: (tab: Tab) => boolean): Promise<Tab> => {
      let tab: Tab | null = null;
      const settled = await waitFor(async () => {
        tab = await obRun(run.vaultId, async ({ app }) => {
          const view = app.workspace.getMostRecentLeaf()!.view as QueryFileView;
          if (view.getViewType() !== "zotlit-query-file") return null;
          await view.query.settled;
          const el = view.contentEl;
          const cards = [...el.querySelectorAll(".zt-annot-card")].map((n) =>
            n.getAttribute("data-zotero-annotation-key")!,
          );
          const headings = [...el.querySelectorAll("[data-query-group]")].map(
            (n) => n.textContent,
          );
          const rows = [
            ...el.querySelectorAll('tr[data-query-table-row="item"]'),
          ].map((n) => n.getAttribute("data-query-key")!);
          const columns = [...el.querySelectorAll("th[data-query-column]")].map(
            (n) => ({
              path: n.getAttribute("data-query-column")!,
              label: n.textContent,
            }),
          );
          return {
            file: view.file!.path,
            view:
              el.querySelector<HTMLElement>("[data-query-view-menu]")
                ?.textContent ?? null,
            rows,
            columns,
            count:
              el
                .querySelector("[data-query-count]")
                ?.getAttribute("data-query-count") ?? null,
            cards,
            headings,
            diagnostic:
              el
                .querySelector("[data-query-diagnostic]")
                ?.getAttribute("data-query-diagnostic") ?? null,
            problems:
              el.querySelector("[data-query-problems]")?.textContent ?? null,
            unresolved:
              el.querySelector("[data-query-unresolved]")?.textContent ?? null,
          };
        });
        return tab !== null && ready(tab);
      }, 120);
      if (!settled) throw new Error(`Query File tab: ${JSON.stringify(tab)}`);
      return tab!;
    };
    const queryRows = async (filter?: string) => {
      const report = JSON.parse(
        await cliCommand(run.vaultId, "zotlit:query", {
          args: {
            from: "annotations",
            fields: "item.title",
            limit: "100",
            ...(filter === undefined ? {} : { filter }),
          },
        }),
      ) as ItemQueryReport;
      expect(report.ok).toBe(true);
      return report.rows!;
    };
    const before = await obRun(run.vaultId, ({ app }) => {
      return app.vault.getFiles().map((f) => f.path);
    });
    await obRun(run.vaultId, ({ app }) => {
      app.commands.executeCommandById("zotlit:new-query-file");
      return true;
    });
    const created = await tabWhen((tab) => tab.rows.length > 0);
    expect(before).not.toContain(created.file);
    scratchFiles.push(created.file);
    expect(created.file).toMatch(/\.zotquery$/);
    const scope = JSON.parse(
      await cliCommand(run.vaultId, "zotlit:library-scope"),
    ) as LibraryScopeReport;
    const newest = itemsByModified(
      (scope.available ?? []).map((entry) =>
        LIBRARIES.find((library) => library.libraryID === entry.libraryID)!,
      ),
    ).slice(0, 100);
    expect(newest.length).toBeGreaterThan(1);
    expect(created).toMatchObject({
      view: run.m.query_file_items_view_name(),
      count: String(newest.length),
      rows: newest,
      columns: [
        { path: "title", label: stringContaining("Title") },
        {
          path: "creators",
          label: stringContaining(run.m.query_view_property_creators()),
        },
        {
          path: "date.year",
          label: stringContaining(run.m.query_view_property_year()),
        },
        {
          path: "vault.literatureNote",
          label: stringContaining(run.m.query_view_table_literature_note()),
        },
      ],
      diagnostic: null,
      problems: null,
      unresolved: null,
    });
    const annotationsView = run.m.query_file_annotations_view_name();
    await obRun(
      run.vaultId,
      async ({ app, page }, { viewName }) => {
        await page.pickQueryView(
          app.workspace.getMostRecentLeaf()!.view as QueryFileView,
          viewName,
        );
        return true;
      },
      { viewName: annotationsView },
    );
    const all = await queryRows();
    expect(all.length).toBeGreaterThan(0);
    const annotations = await tabWhen(
      (tab) => tab.view === annotationsView && tab.count !== null,
    );
    expect(annotations).toMatchObject({
      file: created.file,
      count: String(all.length),
      ...byItem(all),
      diagnostic: null,
      problems: null,
      unresolved: null,
    });
    const edited = await obRun(run.vaultId, async ({ app }) => {
      const view = app.workspace.getMostRecentLeaf()!.view as QueryFileView;
      view.query.document.addView("Saved edit");
      await view.query.flush();
      return app.vault.read(view.file!);
    });
    expect(edited).toContain("name: Saved edit");
    await obRun(run.vaultId, async ({ app }) => {
      const leaf = app.workspace.getLeaf("tab");
      await leaf.openFile(
        app.vault.getFileByPath("query-files/Reading annotations.zotquery")!,
      );
      app.workspace.setActiveLeaf(leaf, { focus: true });
      return true;
    });
    await tabWhen(
      (tab) => tab.view === "All annotations" && tab.count !== null,
    );
    const menu = await obRun(run.vaultId, async ({ app, page }) => {
      const { press, until } = page;
      const view = app.workspace.getMostRecentLeaf()!.view as QueryFileView;
      press(
        view.contentEl.querySelector<HTMLElement>("[data-query-view-menu]"),
        "View menu",
      );
      const rows = await until("view menu rows", () => {
        const found = [
          ...view.contentEl.doc.querySelectorAll<HTMLElement>(
            "[data-query-view-list] [data-query-view-row]",
          ),
        ];
        return found.length > 0 && found;
      });
      const titles = rows.map((n) => n.getAttribute("data-query-view-row"));
      press(
        rows.find((n) => n.getAttribute("data-query-view-row") === "Figures"),
        "Figures",
      );
      return titles;
    });
    expect(menu).toEqual(["All annotations", "Figures"]);
    const figureRows = await queryRows('tags.contains("figure")');
    expect(figureRows.length).toBeGreaterThan(0);
    const figures = await tabWhen((tab) => tab.view === "Figures");
    expect(figures).toMatchObject({
      count: String(figureRows.length),
      ...byItem(figureRows),
    });
    expect(
      await obRun(
        run.vaultId,
        ({ app }) => {
          return String(
            app.workspace.getMostRecentLeaf()!.getViewState().state!.view,
          );
        },
        undefined,
      ),
    ).toBe("Figures");
    for (const [name, filter, code] of [
      ["this", "item == this.item", "unbound-context"],
      ["bad", "colorName ==", "invalid-filter"],
      ["unknown", "nosuchfield == 1", "unknown-field"],
    ] as const) {
      const path = `query-files/${name}.zotquery`;
      scratchFiles.push(path);
      await obRun(
        run.vaultId,
        async ({ app }, { path, source }) => {
          const file = await app.vault.create(path, source);
          const leaf = app.workspace.getLeaf("tab");
          await leaf.openFile(file);
          app.workspace.setActiveLeaf(leaf, { focus: true });
          return true;
        },
        {
          path,
          source: `views:\n  - type: annotations\n    name: Broken\n    from: annotations\n    filters: ${filter}\n`,
        },
      );
      const broken = await tabWhen(
        (tab) => tab.file === path && tab.diagnostic !== null,
      );
      expect(broken).toMatchObject({
        diagnostic: code,
        cards: [],
        count: null,
      });
    }
    const folderMenu = await obRun(run.vaultId, async ({ app, page }) => {
      app.workspace.leftSplit.expand();
      const explorer = app.workspace.getLeavesOfType("file-explorer")[0]!;
      await app.workspace.revealLeaf(explorer);
      const title = explorer.view.containerEl.querySelector(
        '.nav-folder-title[data-path="query-files"]',
      );
      const menu = await page.menu("folder menu", () =>
        title!.dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            clientX: 10,
            clientY: 10,
          }),
        ),
      );
      await menu.close();
      return menu.rows.map((row) => row.label);
    });
    expect(folderMenu).toContain(run.m.query_file_new());
  }, 180000);
  it("shows New Zotero query table with its hotkey after Obsidian's New pills on a new tab, and creates a Query File there ready to rename", async () => {
    const command = "zotlit:new-query-file";
    const layout = await obRun(run.vaultId, ({ app }) => {
      return JSON.stringify(app.workspace.getLayout());
    });
    const hotkeys = await obRun(
      run.vaultId,
      ({ app }, { id }) => {
        return app.hotkeyManager.getHotkeys(id) ?? null;
      },
      { id: command },
    );
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ app }, { id, saved }) => {
          if (saved) app.hotkeyManager.setHotkeys(id, saved);
          else app.hotkeyManager.removeHotkeys(id);
          await app.hotkeyManager.save();
        },
        { id: command, saved: hotkeys },
      );
    });
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ app }, { layout }) => {
          await app.workspace.changeLayout(JSON.parse(layout));
          return true;
        },
        { layout: layout },
      );
    });
    const scratchFiles: string[] = [];
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ app }, { paths }) => {
          for (const path of paths) {
            const file = app.vault.getFileByPath(path);
            if (file) await app.vault.delete(file);
          }
          return true;
        },
        { paths: scratchFiles },
      );
    });
    const printed = await obRun(
      run.vaultId,
      ({ app }, { id }) => {
        app.hotkeyManager.setHotkeys(id, [
          { modifiers: ["Mod", "Shift"], key: "Q" },
        ]);
        return app.hotkeyManager.printHotkeyForCommand(id);
      },
      { id: command },
    );
    expect(printed).not.toBe("");
    await obRun(run.vaultId, ({ app }) => {
      app.commands.executeCommandById("workspace:new-tab");
      return true;
    });
    interface Pill {
      icon: string | null;
      label: string | null;
      hotkey: string | null;
      classes: string[];
      ours: boolean;
    }
    let pills: Pill[] = [];
    const shown = await waitFor(async () => {
      pills =
        (await obRun(
          run.vaultId,
          ({ app }) => {
            const view = app.workspace.getMostRecentLeaf()!.view as EmptyView;
            if (view.getViewType() !== "empty") return null;
            return [...view.actionListEl.children].map((b) => ({
              icon:
                [
                  ...(b.querySelector(".text-button-icon svg")?.classList ??
                    []),
                ].find((c) => c.startsWith("lucide-")) ?? null,
              label: b.querySelector(".text-button-label")?.textContent ?? null,
              hotkey:
                b.querySelector(".empty-state-hotkey")?.textContent ?? null,
              classes: [...b.classList]
                .filter((c) => c !== "zt-empty-state-new-query")
                .sort(),
              ours: b.classList.contains("zt-empty-state-new-query"),
            }));
          },
          undefined,
        )) ?? [];
      return pills.some((pill) => pill.ours);
    });
    expect(shown, JSON.stringify(pills)).toBe(true);
    expect(pills.map((pill) => pill.icon)).toEqual([
      "lucide-square-pen",
      "lucide-layout-list",
      "lucide-layout-dashboard",
      "lucide-list-filter",
      "lucide-search",
    ]);
    const ours = pills.find((pill) => pill.ours)!;
    const newNote = pills[0]!;
    expect(ours).toMatchObject({
      label: run.m.empty_state_new_query(),
      hotkey: ` ${printed}`,
      classes: newNote.classes,
    });
    expect(newNote.hotkey).toMatch(/^ \S/);
    const created = await obRun(run.vaultId, async ({ app, page }) => {
      const { press, until } = page;
      const leaf = app.workspace.getMostRecentLeaf()!;
      press(
        (leaf.view as EmptyView).actionListEl.querySelector<HTMLElement>(
          ".zt-empty-state-new-query",
        ),
        "New Zotero query table",
      );
      await until(
        "the title of the new Query File takes the focus",
        () =>
          leaf.view.getViewType() === "zotlit-query-file" &&
          (leaf.view as QueryFileView).file &&
          (leaf.view as QueryFileView).titleEl.doc.activeElement ===
            (leaf.view as QueryFileView).titleEl,
        10000,
      );
      const view = leaf.view as QueryFileView;
      const title = view.titleEl;
      const selection = title.win.getSelection();
      return {
        sameTab: app.workspace.getMostRecentLeaf() === leaf,
        file: view.file!.path,
        title: title.textContent,
        focused: title.doc.activeElement === title,
        selected:
          selection && title.contains(selection.anchorNode)
            ? selection.toString()
            : null,
      };
    });
    scratchFiles.push(created.file);
    expect(created.file).toMatch(/\.zotquery$/);
    expect(created).toMatchObject({
      sameTab: true,
      title: created.file.replace(/^.*\//, "").replace(/\.zotquery$/, ""),
      focused: true,
      selected: created.title,
    });
    const note = "Hidden empty tab.md";
    scratchFiles.push(note);
    const restarted = await obRun(
      run.vaultId,
      async ({ app, page }, { path }) => {
        const leaf = app.workspace.getMostRecentLeaf()!;
        await leaf.openFile(
          app.vault.getFileByPath(path) ?? (await app.vault.create(path, "")),
        );
        const buttons = () =>
          leaf._empty?.actionListEl.querySelectorAll(
            ".zt-empty-state-new-query",
          ).length ?? 0;
        const hidden = buttons();
        await app.plugins.disablePlugin("zotlit");
        const unloaded = buttons();
        await app.plugins.enablePlugin("zotlit");
        await leaf.setViewState({ type: "empty" });
        await page.until(
          "New Zotero query table on the empty tab shown again",
          () => buttons() > 0,
          10000,
        );
        return { hidden, unloaded, shown: buttons() };
      },
      { path: note },
    );
    expect(restarted).toEqual({ hidden: 1, unloaded: 0, shown: 1 });
    for (const gesture of ["key", "click"] as const) {
      const opened = await obRun(
        run.vaultId,
        async ({ app, page }, { gesture }) => {
          const leaf = app.workspace.getMostRecentLeaf()!;
          if (leaf.view.getViewType() !== "empty")
            await leaf.setViewState({ type: "empty" });
          const button = await page.until(
            "New Zotero query table",
            () =>
              leaf._empty?.actionListEl.querySelector<HTMLElement>(
                ".zt-empty-state-new-query",
              ),
            10000,
          );
          const input = page.trusted(button.win);
          if (gesture === "key") {
            button.focus();
            await input.key("Enter");
          } else await input.click(button);
          await page.until(
            "Query File opens",
            () =>
              leaf.view.getViewType() === "zotlit-query-file" &&
              (leaf.view as QueryFileView).file,
            10000,
          );
          return (leaf.view as QueryFileView).file!.path;
        },
        { gesture },
      );
      scratchFiles.push(opened);
      expect(opened, gesture).toMatch(/\.zotquery$/);
    }
  }, 180000);
  it("opens a query file, a query block and an embed with a search: best match first, the matched words in the Matches column, a line when the index gave part of the matches, and the rows of a search from the file that its answer writes", async () => {
    const scratchFiles: string[] = [];
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() =>
      obRun(
        run.vaultId,
        async ({ app }, { paths }) => {
          for (const path of paths) {
            const file = app.vault.getFileByPath(path);
            if (file) await app.vault.delete(file);
          }
        },
        { paths: scratchFiles },
      ),
    );
    interface Answered {
      readonly rows: { key: string; marks: string[] }[];
      readonly rest: string | null;
      readonly filter: string | null;
    }
    const answered = (search: string) =>
      obRunUntil(
        run.vaultId,
        async ({ zotlit }, { search }) => {
          const outcome = await zotlit.services.query.run(
            { from: "items", search, fields: ["matches"] },
            new AbortController().signal,
          );
          if (outcome.kind !== "result") return null;
          const { rows = [], search: read } = outcome.result;
          if (
            !read?.indexes.every(
              ({ state }) => state._tag === "Ready" && !state.updating,
            )
          )
            return null;
          return {
            rows: rows.map(({ indexedKey, values }) => ({
              key: indexedKey,
              marks: (
                values.matches as {
                  snippet: string;
                  ranges: [number, number][];
                }[]
              ).flatMap(({ snippet, ranges }) =>
                ranges.map(([from, to]) => snippet.slice(from, to)),
              ),
            })),
            rest: read.rest,
            filter: read.filter,
          } satisfies Answered;
        },
        { search },
        {
          ready: (answer): answer is Answered => answer !== null,
          what: `the answer of the search ${search} on ready indexes`,
          tries: 120,
        },
      ) as Promise<Answered>;
    const openFile = (path: string, source: string) => {
      scratchFiles.push(path);
      return obRun(
        run.vaultId,
        async ({ app }, { path, source }) => {
          const file = await app.vault.create(path, source);
          const leaf = app.workspace.getLeaf("tab");
          await leaf.openFile(file);
          app.workspace.setActiveLeaf(leaf, { focus: true });
        },
        { path, source },
      );
    };
    const shownWhen = (ready: (shown: Shown) => boolean) =>
      obRunUntil(
        run.vaultId,
        async ({ app }) => {
          const view = app.workspace.getMostRecentLeaf()!.view as QueryFileView;
          if (view.getViewType() !== "zotlit-query-file") return null;
          await view.query.settled;
          const el = view.contentEl;
          return {
            file: view.file!.path,
            rows: [
              ...el.querySelectorAll('tr[data-query-table-row="item"]'),
            ].map((row) => ({
              key: row.getAttribute("data-query-key")!,
              marks: [...row.querySelectorAll("[data-query-matches] mark")].map(
                (mark) => mark.textContent,
              ),
            })),
            sort:
              el
                .querySelector('[data-query-toolbar="sort"]')
                ?.getAttribute("aria-label") ?? null,
            coverage:
              el
                .querySelector("[data-query-search-coverage]")
                ?.getAttribute("data-query-search-coverage") ?? null,
            coverageText:
              el.querySelector("[data-query-search-coverage]")?.textContent ??
              null,
            problems:
              el.querySelector("[data-query-problems]")?.textContent ?? null,
            diagnostic:
              el
                .querySelector("[data-query-diagnostic]")
                ?.getAttribute("data-query-diagnostic") ?? null,
          };
        },
        undefined,
        {
          ready: (shown): shown is Shown => shown !== null && ready(shown),
          what: "the Query File with a search",
          tries: 120,
        },
      ) as Promise<Shown>;
    interface Shown {
      readonly file: string;
      readonly rows: { key: string; marks: string[] }[];
      readonly sort: string | null;
      readonly coverage: string | null;
      readonly coverageText: string | null;
      readonly problems: string | null;
      readonly diagnostic: string | null;
    }

    const words = "data OR citation";
    const expected = await answered(words);
    expect(expected.rows.length).toBeGreaterThan(1);
    expect(expected.rows.every(({ marks }) => marks.length > 0)).toBe(true);
    const handWritten = `views:
  - type: table
    name: Search
    from: items
    search: ${words}
    order:
      - title
      - matches
      - matchCount
`;
    await openFile("query-files/Search.zotquery", handWritten);
    expect(
      await shownWhen(
        (shown) =>
          shown.file === "query-files/Search.zotquery" && shown.rows.length > 0,
      ),
    ).toEqual({
      file: "query-files/Search.zotquery",
      rows: expected.rows,
      sort: run.m.query_view_sort_best_match_label(),
      coverage: null,
      coverageText: null,
      problems: null,
      diagnostic: null,
    });

    const notePath = "query-files/Search in a note.md";
    scratchFiles.push(notePath);
    await obRun(
      run.vaultId,
      async ({ app }, { path, block }) => {
        await app.vault.create(
          path,
          `\`\`\`zotquery\n${block}\`\`\`\n\n![[Search.zotquery#Search]]\n`,
        );
        const leaf = app.workspace.getLeaf("tab");
        await leaf.openFile(app.vault.getFileByPath(path)!);
        app.workspace.setActiveLeaf(leaf, { focus: true });
      },
      { path: notePath, block: handWritten },
    );
    for (const target of [
      { block: 0 },
      { embed: "Search.zotquery#Search" },
    ] as const) {
      const view = await revealQueryView(run.vaultId, notePath, target);
      expect(
        await readQueryViewUntil(
          run.vaultId,
          async ({ page }, { view }) =>
            [
              ...(await page.revealQueryView(view)).querySelectorAll(
                'tr[data-query-table-row="item"]',
              ),
            ].map((row) => row.getAttribute("data-query-key")!),
          { view },
          {
            ready: (rows) => rows.length > 0,
            what: `the rows of the search in ${JSON.stringify(target)}`,
            tries: 120,
          },
        ),
      ).toEqual(expected.rows.map(({ key }) => key));
    }

    const many = [
      "data",
      "citation",
      "reading",
      "figure",
      "science",
      "visual",
      "network",
      "method",
      "theory",
      "review",
      "analysis",
      "model",
      "study",
      "design",
      "research",
      "information",
      "index",
    ].join(" OR ");
    const manyFile = (search: string) =>
      `views:\n  - type: table\n    name: Many\n    from: items\n    search: ${search}\n`;
    await openFile("query-files/Many words.zotquery", manyFile(many));
    const termsAdvice = [
      run.m.query_view_search_index_items(),
      run.m.query_view_search_index_units(),
      run.m.query_view_search_index_all(),
    ].map((index) =>
      run.m.query_view_search_cut_terms({ index, terms: 17, limit: 16 }),
    );
    const cutByTerms = await shownWhen(
      (shown) =>
        shown.file === "query-files/Many words.zotquery" &&
        shown.rows.length > 0,
    );
    expect(cutByTerms).toMatchObject({
      coverage: "cut",
      problems: null,
      diagnostic: null,
    });
    expect(termsAdvice).toContain(cutByTerms.coverageText);
    await obRun(
      run.vaultId,
      async ({ app }, { path, text }) => {
        await app.vault.modify(app.vault.getFileByPath(path)!, text);
      },
      {
        path: "query-files/Many words.zotquery",
        text: manyFile(many.split(" OR ").slice(0, 16).join(" OR ")),
      },
    );
    const sixteen = await shownWhen(
      (shown) =>
        shown.file === "query-files/Many words.zotquery" &&
        shown.rows.length > 0 &&
        shown.coverageText !== cutByTerms.coverageText,
    );
    expect(sixteen).toMatchObject({ coverage: null, coverageText: null });

    const condition = await answered("data tag:figure");
    expect(condition.rows.length).toBeGreaterThan(0);
    expect(condition.filter).toContain("match.");
    await openFile(
      "query-files/Data and figure.zotquery",
      searchQueryFileText({
        from: "items",
        name: "data tag:figure",
        search: condition.rest,
        filter: condition.filter,
      }),
    );
    expect(
      await shownWhen(
        (shown) =>
          shown.file === "query-files/Data and figure.zotquery" &&
          shown.rows.length > 0,
      ),
    ).toMatchObject({
      rows: condition.rows,
      problems: null,
      diagnostic: null,
    });
  }, 180000);

  it("shows the matched words of a search in the list, cards, papers and annotations layouts, the conditions on the match as filter rows, and best match first in the sort popover", async () => {
    const path = "query-files/Search layouts.zotquery";
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() =>
      obRun(
        run.vaultId,
        async ({ app }, { path }) => {
          const file = app.vault.getFileByPath(path);
          if (file) await app.vault.delete(file);
        },
        { path },
      ),
    );
    const found = (await obRunUntil(
      run.vaultId,
      async (
        { zotlit },
        { words },
      ): Promise<{ word: string | null } | null> => {
        for (const search of words) {
          const outcome = await zotlit.services.query.run(
            { from: "annotations", search, fields: ["matches"] },
            new AbortController().signal,
          );
          if (outcome.kind !== "result") return null;
          const { rows = [], search: read } = outcome.result;
          if (
            !read?.indexes.every(
              ({ state }) => state._tag === "Ready" && !state.updating,
            )
          )
            return null;
          if (rows.length > 0) return { word: search };
        }
        return { word: null };
      },
      { words: ["data", "citation", "reading", "figure", "science", "visual"] },
      {
        ready: (answer): answer is { word: string | null } => answer !== null,
        what: "a word that an annotation of the Fixture holds",
        tries: 120,
      },
    )) as { word: string | null };
    expect(found.word).not.toBeNull();
    await obRun(
      run.vaultId,
      async ({ app }, { path, text }) => {
        const file = await app.vault.create(path, text);
        const leaf = app.workspace.getLeaf("tab");
        await leaf.openFile(file);
        app.workspace.setActiveLeaf(leaf, { focus: true });
      },
      {
        path,
        text: `views:
  - type: list
    name: List
    from: items
    search: data
    order:
      - title
      - matches
  - type: cards
    name: Cards
    from: items
    search: data
    order:
      - title
      - creators
      - matches
  - type: papers
    name: Papers
    from: items
    search: data
    order:
      - title
      - matches
  - type: annotations
    name: Annotations
    from: annotations
    search: ${found.word}
    order:
      - matches
  - type: table
    name: Conditions
    from: items
    search: data
    filters:
      and:
        - match.colorName == "yellow"
        - match.tags.contains("figure")
        - (match.colorName == "red" || match.colorName == "yellow")
  - type: table
    name: No word
    from: items
    search: tag:figure
    filters: (match.colorName == "red" || match.colorName == "yellow")
`,
      },
    );
    interface Layout {
      readonly marked: number[];
      readonly lines: { label: string; wraps: boolean }[];
    }
    const layout = (name: string, rows: string) =>
      obRunUntil(
        run.vaultId,
        async ({ app }, { name, rows }) => {
          const view = app.workspace.getMostRecentLeaf()!.view as QueryFileView;
          if (view.getViewType() !== "zotlit-query-file") return null;
          view.query.selectView(name);
          await view.query.settled;
          const found = [...view.contentEl.querySelectorAll(rows)];
          const [card] = found;
          return {
            marked: found.map(
              (row) => row.querySelectorAll("[data-query-matches] mark").length,
            ),
            lines:
              name === "Cards" && card
                ? [...card.children].slice(1).map((line) => ({
                    label: line.children[0]!.textContent ?? "",
                    wraps:
                      line.win.getComputedStyle(line.children[1]!)
                        .whiteSpace !== "nowrap",
                  }))
                : [],
          } satisfies Layout;
        },
        { name, rows },
        {
          ready: (shown): shown is Layout =>
            shown !== null && shown.marked.length > 0,
          what: `the rows of the ${name} view`,
          tries: 120,
        },
      ) as Promise<Layout>;
    const marked = ({ marked }: Layout) => marked.some((count) => count > 0);

    expect(marked(await layout("List", "li[data-query-row]"))).toBe(true);
    const cards = await layout("Cards", "[role=listitem][data-query-row]");
    expect(marked(cards)).toBe(true);
    expect(cards.lines).toEqual([
      { label: run.m.query_view_property_creators(), wraps: false },
      { label: run.m.query_view_property_matches(), wraps: true },
    ]);
    expect(marked(await layout("Papers", "[data-query-papers-row]"))).toBe(
      true,
    );
    expect(
      marked(
        await layout(
          "Annotations",
          ".zt-annot-card[data-zotero-annotation-key]",
        ),
      ),
    ).toBe(true);

    const conditions = (name: string, count: number) =>
      obRun(
        run.vaultId,
        async ({ app, page }, { name, count }) => {
          const view = app.workspace.getMostRecentLeaf()!.view as QueryFileView;
          view.query.selectView(name);
          await view.query.settled;
          const el = view.contentEl;
          const filter = await page.openToolbarPopover(el, "filter");
          const rows = await page.until(`the conditions of ${name}`, () => {
            const found = filter.querySelectorAll(
              '[data-filter-section="view"] [data-condition-row]',
            );
            return found.length === count ? [...found] : null;
          });
          const shown = rows.map((row) => {
            const predicate = row.querySelector('[data-part="predicate"]');
            return predicate === null
              ? null
              : [...predicate.querySelectorAll("select, button")]
                  .map((control) =>
                    control instanceof HTMLSelectElement
                      ? (control.selectedOptions[0]?.textContent ?? "")
                      : (control.textContent ?? ""),
                  )
                  .join(" ");
          });
          await page.closeToolbarPopover(el, "filter");
          const sort = await page.openToolbarPopover(el, "sort");
          const bestMatch =
            sort.querySelector("[data-sort-best-match]")?.textContent ?? null;
          await page.closeToolbarPopover(el, "sort");
          return { shown, bestMatch };
        },
        { name, count },
      );
    const withWord = await conditions("Conditions", 3);
    expect(withWord.shown.map((row) => row !== null)).toEqual([
      true,
      true,
      true,
    ]);
    expect(withWord.shown[2]).toContain(run.m.workbench_filter_op_is_one_of());
    expect(withWord.bestMatch).toBe(run.m.query_view_sort_best_match());
    expect(await conditions("No word", 1)).toEqual({
      shown: [null],
      bestMatch: null,
    });
  }, 180000);
});
