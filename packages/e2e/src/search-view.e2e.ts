import { copyFile, mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { App, TFile } from "obsidian";
import { describe, expect, it } from "vitest";

import {
  ANNOTATIONS,
  ATTACHMENTS,
  COLLECTIONS,
  ITEMS,
} from "@zotlit/scripts/fixture";

import { e2eFixture, e2eVaultPath } from "./e2e-run-fixture.ts";
import { openProfilesSettings } from "./e2e-run-helpers.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import { startDatabaseRefresh } from "./e2e-run-note-helpers.ts";
import type { ItemQueryReport } from "./e2e-run-query-types.ts";
import { cliCommand, obRun, obRunUntil } from "./obsidian-cli.ts";
import { closeOtherWindow, focusMainWindow } from "./online-library.ts";
import type { ObsidianContext } from "./page-context.ts";
import {
  CITED,
  CITING,
  landedAt,
  newReader,
  untilOnlyMarked,
} from "./reader-landing.ts";
import * as walk from "./walk/walk.ts";
import { reloadWindow } from "./window-reload.ts";
import type { SavedTitle } from "./zotero-save-form.ts";
import { writeTitleAsZoteroSaves } from "./zotero-save-form.ts";
import { disableZotlitAndAwaitRelease } from "./zotlit-restart.ts";

const OPENED = ANNOTATIONS.find(({ key }) => key === "HRK7BG32")!;
const OPENED_WORD = "hard";
const PDF = ATTACHMENTS.find(({ itemID }) => itemID === OPENED.parentItemID)!;
const PAPER = ITEMS.find(({ itemID }) => itemID === PDF.parentItemID)!;

/** Letters inside "visualization", a word of the text of this annotation. */
const INSIDE_WORD = { text: "sualiz", annotation: "K3JRFLFQ" };

/** A word that only the body of the PDF has, on this page of it. */
const PDF_WORD = {
  text: "networks",
  page: 7,
  sentence:
    "Cytoscape is a software platform for visualizing complex networks and integrating these with any type of attribute data.",
};

const COPIED_PHRASE = '"software plat-form for visualizing complex networks"';

const COMMON_PHRASE = '"in order to dance"';
const RARE_PHRASE = '"software platform for visualizing simple networks"';

/** Letters inside "Marginalia", "argument" and "networks": in the title of one paper, in the abstract of {@link PAPER}, and in the body of its PDF. */
const INSIDE_TITLE = { text: "arginal", paper: "PUBJRNL3" };
const INSIDE_ABSTRACT = "rgument";
const INSIDE_PDF = "etworks";

const COMMON_WORD = "of";

/** The Fixture has no file for this PDF. */
const AWAY_PDF = ATTACHMENTS.find(({ key }) => key === "MISSLNK2")!;
const AWAY_PAPER = ITEMS.find(
  ({ itemID }) => itemID === AWAY_PDF.parentItemID,
)!;

const UNSPACED = ITEMS.find(({ title }) => title === "长江流域的城市化研究")!;

const WORDLESS_IMAGE = ANNOTATIONS.find(({ key }) => key === "FDRFQ7C2")!;

const VIEW = '.workspace-leaf-content[data-type="zotlit-search"]';
const PAPER_ROW = `${VIEW} [data-search-paper="${PAPER.key}"]`;
const title = { sel: "[data-search-title]", within: PAPER_ROW };

const paperKeys = () =>
  obRun(run.vaultId, ({ app }) =>
    Array.from(
      app.workspace
        .getLeavesOfType("zotlit-search")[0]
        ?.view.containerEl.querySelectorAll<HTMLElement>(
          "[data-search-paper]",
        ) ?? [],
      (paper) => paper.dataset.searchPaper ?? "",
    ),
  );

const searchShown = ({ app }: { app: App }) => {
  const view =
    app.workspace.getLeavesOfType("zotlit-search")[0]?.view.containerEl;
  return {
    text: view?.querySelector("[data-search-field]")?.textContent ?? "",
    papers: Array.from(
      view?.querySelectorAll<HTMLElement>("[data-search-paper]") ?? [],
      (paper) => paper.dataset.searchPaper ?? "",
    ).toSorted(),
  };
};

/** The number of PDFs whose file is not on this computer. Null: ZotLit still reads the PDFs. */
const countAwayPdfs = ({ zotlit }: ObsidianContext) =>
  new Promise<number | null>((resolve) => {
    const { bridge, pdfTextReading } = zotlit.services;
    const stop = bridge.subscribe(pdfTextReading.changes, (pdfs) => {
      resolve(
        pdfs?._tag === "On" && pdfs.unread + pdfs.unindexed === 0
          ? pdfs.fileMissing
          : null,
      );
      queueMicrotask(() => stop());
    });
  });

const turnReadingOn = () =>
  obRun(run.vaultId, ({ zotlit }) => {
    const { bridge, settings } = zotlit.services;
    bridge.runSync(settings.update({ "search.read-pdfs": true }));
  });

const clearSharedTextsAndReadPdfs = async () => {
  await obRun(run.vaultId, ({ zotlit }) => {
    const { bridge, pdfTextReading } = zotlit.services;
    return bridge.runPromise(pdfTextReading.deleteTexts);
  });
  await turnReadingOn();
};

const keysOfAnnotated = (
  matches: (annotation: (typeof ANNOTATIONS)[number]) => boolean,
) =>
  ITEMS.filter(({ itemID }) =>
    ANNOTATIONS.some(
      (annotation) =>
        matches(annotation) &&
        ATTACHMENTS.find((pdf) => pdf.itemID === annotation.parentItemID)
          ?.parentItemID === itemID,
    ),
  ).map(({ key }) => key);

const untilFound = (text: string, papers: readonly string[]) =>
  obRunUntil(run.vaultId, searchShown, undefined, {
    ready: (shown) =>
      shown.text.trim() === text &&
      shown.papers.join(" ") === papers.toSorted().join(" "),
    what: `the papers ${papers.join(" ")} for ${text}`,
  });

async function searchFor(text: string): Promise<void> {
  await walk.command(run.vaultId, "zotlit:open-search-view");
  await walk.fill(
    run.vaultId,
    { sel: "[data-search-field]", name: run.m.search_view_field_label() },
    text,
  );
}

const failNextSearch = (text: string) =>
  obRun(
    run.vaultId,
    async ({ zotlit }, { text }) => {
      const query = (await zotlit.services.runtime.context()).mapUnsafe.get(
        "zotlit/item-query/QueryService",
      ) as import("@zotlit/query-views/obsidian/item-query/service.ts").QueryService["Service"];
      const original = query.run.bind(query);
      query.run = (request) => {
        if (request.search !== text) return original(request);
        query.run = original;
        return original({ ...request, limit: -1 });
      };
    },
    { text },
  );

/** Presses Enter while an input method composes the text, then commits the text. */
async function composeWithEnter(text: string): Promise<void> {
  const window = await walk.focusedWindow(run.vaultId);
  await walk.inWindow(window, (session) =>
    session.send("Input.imeSetComposition", {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    }),
  );
  await walk.press(run.vaultId, "Enter");
  await walk.type(run.vaultId, text);
}

const focusOnTitle = (within = PAPER_ROW) =>
  obRun(
    run.vaultId,
    (_context, within) =>
      activeDocument.activeElement?.matches(`${within} [data-search-title]`) ===
      true,
    within,
  );

const closeViews = () =>
  obRun(
    run.vaultId,
    ({ app }, key) => {
      app.workspace.detachLeavesOfType("zotlit-search");
      for (const leaf of app.workspace.getLeavesOfType("markdown")) {
        const { file } = leaf.view as { file?: TFile | null };
        const note = file && app.metadataCache.getFileCache(file);
        if (note?.frontmatter?.["zotero-key"] === key) leaf.detach();
      }
    },
    PAPER.key,
  );

const chooseInMenu = (label: string) =>
  obRun(
    run.vaultId,
    async ({ page }, label) => {
      (await page.menu("the open menu")).press(label);
    },
    label,
  );

const activeNoteKey = () =>
  obRunUntil(
    run.vaultId,
    ({ app }) => {
      const file = app.workspace.getActiveFile();
      const key: unknown =
        file &&
        app.metadataCache.getFileCache(file)?.frontmatter?.["zotero-key"];
      return typeof key === "string" ? key : null;
    },
    undefined,
    {
      ready: (key) => key !== null,
      what: "the literature note of the paper",
    },
  );

describe("Search View", () => {
  registerEndToEndRunHooks();

  it("finds a paper by a word of the comment of an annotation, and opens the annotation at its page with the results still in sight", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(closeViews);
    await searchFor(OPENED_WORD);
    await newReader(cleanup);
    await walk.click(run.vaultId, {
      sel: '[data-search-hit="annotation"]',
      within: PAPER_ROW,
    });
    expect(await landedAt(OPENED.key)).toEqual({
      page: 1,
      selected: [OPENED.key],
      attachment: PDF.key,
    });
    await walk.sees(run.vaultId, title);
  }, 180_000);

  it("finds a paper by letters inside a word of an annotation, and opens the annotation", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(closeViews);
    await searchFor(INSIDE_WORD.text);
    await newReader(cleanup);
    await walk.click(run.vaultId, {
      sel: '[data-search-hit="annotation"]',
      within: PAPER_ROW,
    });
    expect(await landedAt(INSIDE_WORD.annotation)).toMatchObject({
      selected: [INSIDE_WORD.annotation],
      attachment: PDF.key,
    });
  }, 180_000);

  it("finds a paper by letters inside a word of its title, of its abstract and of a page of its PDF, and opens the PDF at the page", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(closeViews);
    await searchFor(INSIDE_TITLE.text);
    await untilFound(INSIDE_TITLE.text, [INSIDE_TITLE.paper]);

    await searchFor(INSIDE_ABSTRACT);
    await walk.sees(run.vaultId, {
      sel: '[data-search-hit="abstract"]',
      within: PAPER_ROW,
    });

    await searchFor(INSIDE_PDF);
    await newReader(cleanup);
    await walk.click(run.vaultId, {
      sel: '[data-search-hit="page"]',
      within: PAPER_ROW,
    });
    expect(await landedAt(null, PDF_WORD.page)).toMatchObject({
      page: PDF_WORD.page,
      attachment: PDF.key,
    });
  }, 180_000);

  it("marks the word on the PDF pages at the end of a long list when the person scrolls to them", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(closeViews);
    await searchFor(COMMON_WORD);
    await walk.sees(run.vaultId, { sel: "[data-search-page-reading]" });
    const lastPaper = `${VIEW} [data-search-paper]:last-of-type`;
    await obRun(
      run.vaultId,
      (_context, sel) => activeDocument.querySelector(sel)?.scrollIntoView(),
      lastPaper,
    );
    await obRunUntil(
      run.vaultId,
      (_context, sel) =>
        Array.from(
          activeDocument.querySelectorAll(`${sel} [data-search-hit="page"]`),
          (page) => page.querySelector("mark")?.textContent?.toLowerCase(),
        ),
      lastPaper,
      {
        ready: (marked) =>
          marked.length > 0 && marked.every((word) => word === COMMON_WORD),
        what: "the marked word on each page of the last paper",
      },
    );
  }, 180_000);

  it("finds a paper by a word in italics of its title, and names the paper with no tags", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(closeViews);
    const paper = ITEMS.find(({ key }) => key === INSIDE_TITLE.paper)!;
    const save = async (saved: SavedTitle) => {
      const before = writeTitleAsZoteroSaves(
        e2eFixture.databasePath,
        paper,
        saved,
      );
      await startDatabaseRefresh(run.vaultId);
      return before;
    };
    const before = await save({
      title: "Marginalia of <i>Drosophila</i> in H<sub>2</sub>O",
      dateModified: null,
      clientDateModified: null,
    });
    cleanup.defer(async () => {
      await save(before);
    });
    await searchFor("drosophila");
    await obRunUntil(
      run.vaultId,
      (_context, sel) =>
        document.querySelector(`${sel} [data-search-title]`)?.textContent ??
        null,
      `${VIEW} [data-search-paper="${paper.key}"]`,
      {
        ready: (shown) => shown === "Marginalia of Drosophila in H2O",
        what: "the paper with its new title",
      },
    );
  }, 180_000);

  it("finds a paper by a word in the text of its PDF, and opens the PDF at the sentence of the word with the word marked", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(closeViews);
    await searchFor(PDF_WORD.text);
    await newReader(cleanup);
    await walk.click(run.vaultId, {
      sel: '[data-search-hit="page"]',
      within: PAPER_ROW,
    });
    expect(await landedAt(null, PDF_WORD.page)).toMatchObject({
      page: PDF_WORD.page,
      attachment: PDF.key,
    });
    expect(await untilOnlyMarked(PDF_WORD.sentence)).toEqual([PDF_WORD.page]);
    await walk.sees(run.vaultId, { sel: '[data-zpr-highlight="term"]' });
  }, 180_000);

  it("finds the page of a phrase that the person copied with a hyphen of a line end, and opens the PDF at its sentence with the phrase marked", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(closeViews);
    await searchFor(COPIED_PHRASE);
    await newReader(cleanup);
    await walk.click(run.vaultId, {
      sel: '[data-search-hit="page"]',
      within: PAPER_ROW,
    });
    expect(await landedAt(null, PDF_WORD.page)).toMatchObject({
      page: PDF_WORD.page,
      attachment: PDF.key,
    });
    expect(await untilOnlyMarked(PDF_WORD.sentence)).toEqual([PDF_WORD.page]);
    await walk.sees(run.vaultId, { sel: '[data-zpr-highlight="term"]' });
  }, 180_000);

  it("tells that a phrase in no result can still be on a page that the search did not check, in the view and in a query, and not when it checked each page or found the phrase", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(closeViews);
    const shows = (textIncludes: string) =>
      walk.sees(run.vaultId, { any: true, within: VIEW, textIncludes });
    const warningsOf = async (search: string) => {
      const answer = JSON.parse(
        await cliCommand(run.vaultId, "zotlit:query", {
          args: { search, "search-in": "page" },
        }),
      ) as ItemQueryReport;
      return answer.warnings?.map(({ code }) => code);
    };

    await searchFor(COMMON_PHRASE);
    await shows(run.m.search_view_cut_unchecked());
    expect(await paperKeys()).toEqual([]);
    expect(await warningsOf(COMMON_PHRASE)).toEqual(["search-incomplete"]);

    await searchFor(RARE_PHRASE);
    await shows(run.m.search_view_nothing());
    expect(await warningsOf(RARE_PHRASE)).toEqual([]);

    await searchFor(COPIED_PHRASE);
    await walk.sees(run.vaultId, {
      sel: '[data-search-hit="page"]',
      within: PAPER_ROW,
    });
    expect(
      await obRun(
        run.vaultId,
        (_context, view) =>
          document.querySelector(`${view} [data-search-index]`) !== null,
        VIEW,
      ),
    ).toBe(false);
    expect(await warningsOf(COPIED_PHRASE)).toEqual([]);
  }, 180_000);

  it("tells that a long text with no spaces counts only in part, and finds the paper after the person shortens it", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(closeViews);
    await searchFor(`${UNSPACED.title}方法综述`);
    await walk.sees(run.vaultId, {
      any: true,
      within: VIEW,
      textIncludes: run.m.search_view_index_cut_run({ limit: 12 }),
    });
    expect(await paperKeys()).toEqual([]);
    await searchFor(UNSPACED.title);
    await obRunUntil(run.vaultId, searchShown, undefined, {
      ready: ({ text, papers }) =>
        text === UNSPACED.title &&
        papers.some((key) => key.startsWith(UNSPACED.key)),
      what: "the paper of the title",
    });
  }, 180_000);

  it("shows the papers of a search and of a query file when the Zotero database comes back after Obsidian started", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(closeViews);
    const queryFile = "Library back.zotquery";
    cleanup.defer(() =>
      obRun(
        run.vaultId,
        async ({ app }, path) => {
          app.workspace.detachLeavesOfType("zotlit-query-file");
          await app.vault.delete(app.vault.getFileByPath(path)!);
        },
        queryFile,
      ),
    );
    await obRun(
      run.vaultId,
      async ({ app }, path) => {
        const file = await app.vault.create(
          path,
          "views:\n  - type: table\n    name: All\n    from: items\n    order:\n      - title\n",
        );
        await app.workspace.getLeaf("tab").openFile(file);
      },
      queryFile,
    );
    const queryView = '.workspace-leaf-content[data-type="zotlit-query-file"]';
    const queryRow = {
      any: true,
      sel: `${queryView} tr[data-query-table-row="item"]`,
    };
    await walk.sees(run.vaultId, queryRow);

    const { databasePath } = e2eFixture;
    const away = `${databasePath}.away`;
    await rename(databasePath, away);
    let isAway = true;
    const bringBack = async () => {
      if (isAway) await rename(away, databasePath);
      isAway = false;
    };
    cleanup.defer(bringBack);
    await reloadWindow(run.vaultId);
    await walk.sees(run.vaultId, {
      any: true,
      within: queryView,
      textIncludes: run.m.query_view_failure_database_missing({
        view: run.m.library_view_name(),
        action: run.m.library_view_locate(),
      }),
    });
    await walk.click(run.vaultId, {
      any: true,
      within: ".notice",
      textIncludes: run.m.notice_db_not_found_on_device(),
    });
    await searchFor(OPENED_WORD);
    await walk.sees(run.vaultId, {
      any: true,
      within: VIEW,
      textIncludes: run.m.search_view_source_unreadable(),
    });

    await bringBack();
    await walk.sees(run.vaultId, title);
    await walk.sees(run.vaultId, queryRow);
  }, 180_000);

  it("runs a search that failed again with the same text, and goes on in the field", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(closeViews);
    await walk.command(run.vaultId, "zotlit:open-search-view");
    await failNextSearch(PDF_WORD.text);
    await searchFor(PDF_WORD.text);
    await walk.sees(run.vaultId, { sel: "[data-search-failed]" });
    expect(await paperKeys()).toEqual([]);

    await walk.click(run.vaultId, {
      role: "button",
      name: run.m.search_view_try_again(),
    });
    await obRunUntil(run.vaultId, searchShown, undefined, {
      ready: ({ text, papers }) =>
        text === PDF_WORD.text && papers.includes(PAPER.key),
      what: "the papers of the same text after Try again",
    });
    await walk.press(run.vaultId, "Enter");
    expect(await focusOnTitle(VIEW)).toBe(true);
  }, 180_000);

  it("counts the papers of the library that cite a paper, and opens the PDF of one at the sentence that cites the paper with the sentence marked", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(closeViews);
    const within = `${VIEW} [data-search-paper="${CITED.key}"]`;
    await searchFor(CITED.search);
    await walk.click(run.vaultId, {
      role: "button",
      name: run.m.search_view_cited_by({ count: CITING.count }),
      within,
    });
    await newReader(cleanup);
    await walk.click(run.vaultId, {
      sel: `[data-citing-paper="${CITING.paper.key}"] a`,
      within,
    });
    expect(await landedAt(null, null)).toMatchObject({
      attachment: CITING.pdf.key,
    });
    expect(await untilOnlyMarked(CITING.sentence.text)).toEqual([
      CITING.sentence.page,
    ]);
  }, 180_000);

  it("finds the papers that cite a paper that the person chooses by its title, one row for items with the same PDF, and opens the PDF at the sentence that cites the paper", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(closeViews);
    const search = `cites:${CITED.citationKey}`;

    await searchFor("cites:");
    await walk.type(run.vaultId, "quantitative");
    await walk.sees(run.vaultId, {
      sel: '[role="option"][aria-selected="true"]',
      textIncludes: CITED.title,
    });
    await walk.press(run.vaultId, "Enter");
    await untilFound(search, [CITING.paper.key]);

    await newReader(cleanup);
    await walk.click(run.vaultId, {
      sel: '[data-citation-place="Mention"]',
      within: `${VIEW} [data-search-paper="${CITING.paper.key}"]`,
    });
    expect(await landedAt(null, null)).toMatchObject({
      attachment: CITING.pdf.key,
    });
    expect(await untilOnlyMarked(CITING.sentence.text)).toEqual([
      CITING.sentence.page,
    ]);

    await walk.command(run.vaultId, "zotlit:open-search-view");
    const { date, key } = CITING.copy;
    await walk.type(run.vaultId, `year:${date}`);
    await untilFound(`${search} year:${date}`, [key]);
  }, 180_000);

  it("lists under a paper the annotation that meets the conditions of a search with no word, and opens it at its page", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(closeViews);
    await searchFor("color:yellow tag:figure");
    await walk.press(run.vaultId, "Escape");
    await newReader(cleanup);
    await walk.click(run.vaultId, {
      sel: '[data-search-hit="annotation"]',
      within: PAPER_ROW,
    });
    expect(await landedAt(WORDLESS_IMAGE.key, 2)).toEqual({
      page: 2,
      selected: [WORDLESS_IMAGE.key],
      attachment: PDF.key,
    });
  }, 180_000);

  it("finds the papers of a condition and an OR, after the field tells that a small or is a word, and opens the note of one from the keyboard", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(closeViews);
    const year = "2005";
    const inYear = (key: string) =>
      ITEMS.find((each) => each.key === key)?.date === year;
    await searchFor("figure or findings");
    await walk.sees(run.vaultId, {
      any: true,
      within: VIEW,
      textIncludes: run.m.search_input_hint_or_word({ operator: "or" }),
    });
    await searchFor("figure OR findings");
    await walk.sees(run.vaultId, title);
    const wide = await paperKeys();
    await searchFor(`year:${year} (figure OR findings)`);
    await walk.gone(run.vaultId, title);
    const narrow = await paperKeys();
    expect(narrow.length).toBeGreaterThan(0);
    expect(narrow.toSorted()).toEqual(wide.filter(inYear).toSorted());

    await searchFor("figure OR findings");
    await walk.sees(run.vaultId, title);
    let reached = false;
    for (let presses = 0; presses < 40 && !reached; presses++) {
      await walk.press(run.vaultId, "Tab");
      reached = await focusOnTitle();
    }
    expect(reached).toBe(true);
    await walk.press(run.vaultId, "Enter");
    expect(await activeNoteKey()).toBe(PAPER.key);
  }, 180_000);

  it("narrows a search from the keyboard with a value that the field completes, also while an input method composes it, and goes to the results", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(closeViews);
    const author = "Droettboom";
    const wrote = (key: string) =>
      ITEMS.find((each) => each.key === key)?.creators.some(
        ({ lastName }) => lastName === author,
      ) === true;
    await searchFor("the");
    await walk.sees(run.vaultId, title);
    const wide = await paperKeys();

    await walk.type(run.vaultId, " auth");
    await walk.press(run.vaultId, "ArrowDown");
    await walk.press(run.vaultId, "Enter");
    await composeWithEnter("droe");
    await walk.sees(run.vaultId, {
      sel: '[role="option"][aria-selected="true"]',
      textIncludes: author,
    });
    await walk.press(run.vaultId, "Enter");
    const narrow = wide.filter(wrote).toSorted();
    await untilFound(`the author:${author}`, narrow);
    expect(narrow.length).toBeGreaterThan(0);
    expect(narrow.length).toBeLessThan(wide.length);

    await walk.press(run.vaultId, "Enter");
    const reached = await obRun(
      run.vaultId,
      () =>
        activeDocument.activeElement?.closest<HTMLElement>(
          "[data-search-paper]",
        )?.dataset.searchPaper ?? null,
    );
    expect(narrow).toContain(reached);
  }, 180_000);

  it("narrows a search with the years, the collection and the colors that the person picks with the mouse", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(closeViews);
    const within = `${VIEW} [data-search-completion]`;
    const keysOf = (items: readonly { key: string }[]) =>
      items.map(({ key }) => key);

    const inVenue = ITEMS.filter(({ venue }) => /personal/iu.test(venue ?? ""));
    const inComment = keysOfAnnotated(({ comment }) =>
      /personal/iu.test(comment ?? ""),
    );
    const wide = [...keysOf(inVenue), ...inComment];
    await searchFor("personal");
    await untilFound("personal", wide);
    await walk.type(run.vaultId, " year:");
    const chart = { sel: "[data-year-chart]", within };
    await walk.sees(run.vaultId, chart);
    // The papers of this search are from 2017 to 2026, so the drag covers 2017 to 2021.
    await obRun(
      run.vaultId,
      async ({ page }, { sel, within }) => {
        const { left, top, width, height } = document
          .querySelector(`${within} ${sel}`)!
          .getBoundingClientRect();
        const y = top + height / 2;
        await page
          .trusted(window)
          .drag({ x: left + width * 0.05, y }, { x: left + width * 0.45, y });
      },
      chart,
    );
    const inYears = wide.filter((key) => {
      const year = Number.parseInt(
        ITEMS.find((item) => item.key === key)!.date ?? "",
        10,
      );
      return year >= 2017 && year <= 2021;
    });
    expect(inYears.length).toBeGreaterThan(0);
    expect(inYears.length).toBeLessThan(wide.length);
    await untilFound("personal year:2017..2021", inYears);

    const { collectionID, name } = COLLECTIONS.find(
      ({ parentCollectionID }) => parentCollectionID !== undefined,
    )!;
    await searchFor("personal collection:");
    await walk.click(run.vaultId, {
      role: "treeitem",
      textIncludes: name,
      within,
    });
    await untilFound(
      `personal collection:"${name}"`,
      keysOf(
        ITEMS.filter(({ collectionIDs }) =>
          collectionIDs.includes(collectionID),
        ),
      ),
    );

    const colored = (...hexes: readonly string[]) =>
      keysOfAnnotated(({ color }) => hexes.includes(color));
    await searchFor("color:");
    for (const [label, text, papers] of [
      ["Magenta", "color:magenta", colored("#e56eee")],
      ["Red", "color:magenta,red", colored("#e56eee", "#ff6666")],
    ] as const) {
      await walk.click(run.vaultId, {
        role: "option",
        textIncludes: label,
        within,
      });
      await untilFound(text, papers);
    }
  }, 180_000);

  it("opens the PDF of a paper from its menu while its note is open, and Escape gives the focus back to the paper", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(closeViews);
    await searchFor("figure");
    await walk.click(run.vaultId, title);
    await activeNoteKey();
    await walk.rightClick(run.vaultId, title);
    await walk.sees(run.vaultId, { sel: ".menu" });
    await walk.press(run.vaultId, "Escape");
    await walk.gone(run.vaultId, { sel: ".menu" });
    expect(await focusOnTitle()).toBe(true);

    await newReader(cleanup);
    await walk.press(run.vaultId, "Shift+F10");
    await chooseInMenu(run.m.library_view_menu_open_pdf());
    expect(await landedAt(null)).toMatchObject({ attachment: PDF.key });
  }, 180_000);

  it("inserts the citation of a paper into the open note, and copies the links of an annotation and of a passage, which a click in the note opens, from the menu of the match", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(closeViews);
    const path = "search-hit-menu.md";
    await obRun(
      run.vaultId,
      async ({ app }, path) => {
        const note = await app.vault.create(path, "");
        await app.workspace.getLeaf("tab").openFile(note);
      },
      path,
    );
    cleanup.defer(() =>
      obRun(
        run.vaultId,
        async ({ app }, path) => {
          await app.vault.delete(app.vault.getFileByPath(path)!);
        },
        path,
      ),
    );
    const hit = { sel: '[data-search-hit="annotation"]', within: PAPER_ROW };
    await searchFor(OPENED_WORD);
    await walk.rightClick(run.vaultId, hit);
    await chooseInMenu(run.m.library_view_menu_insert_citation());
    await obRunUntil(
      run.vaultId,
      ({ app }, path) => app.vault.read(app.vault.getFileByPath(path)!),
      path,
      {
        ready: (text) => text.includes(PAPER.citationKey!),
        what: "the citation of the paper in the note",
      },
    );

    await walk.hover(run.vaultId, hit);
    await walk.click(run.vaultId, {
      sel: "[data-search-hit-menu]",
      within: PAPER_ROW,
    });
    await chooseInMenu(run.m.search_view_menu_copy_link());
    await obRunUntil(
      run.vaultId,
      () => window.__ztMemoryClipboard?.readText() ?? "",
      undefined,
      {
        ready: (text) =>
          text.startsWith(`[${run.m.search_view_page({ page: "1" })} · `) &&
          text.includes(`](zotero://open/library/items/${PDF.key}`) &&
          text.includes(OPENED.key),
        what: "the labelled link of the annotation on the clipboard",
      },
    );

    await searchFor(PDF_WORD.text);
    const page = { sel: '[data-search-hit="page"]', within: PAPER_ROW };
    await walk.rightClick(run.vaultId, page);
    await chooseInMenu(run.m.search_view_menu_copy_link());
    // A link on two lines has no text at its middle, where the walk clicks.
    cleanup.defer(() =>
      obRun(run.vaultId, ({ app }) => app.workspace.leftSplit.expand()),
    );
    await obRun(run.vaultId, ({ app }) => app.workspace.leftSplit.collapse());
    const label = await obRunUntil(
      run.vaultId,
      async ({ app }, path) => {
        const link = window.__ztMemoryClipboard?.readText() ?? "";
        if (!link.includes("zotero://open-pdf/")) return null;
        await app.vault.modify(app.vault.getFileByPath(path)!, link);
        const leaf = app.workspace.getMostRecentLeaf()!;
        await leaf.setViewState({
          type: "markdown",
          state: { file: path, mode: "preview" },
          active: true,
        });
        return link.slice(1, link.indexOf("]")).replaceAll("\u00a0", " ");
      },
      path,
      {
        ready: (label) => label !== null,
        what: "the link of the passage in the note",
      },
    );
    expect(label).toMatch(/ · networks and /);
    await newReader(cleanup);
    // Obsidian names an external link by its address, not by its text.
    const passage = {
      sel: ".markdown-preview-view a.external-link",
      textIncludes: label!,
    };
    await walk.sees(run.vaultId, passage);
    await walk.click(run.vaultId, passage);
    expect(await landedAt(null, PDF_WORD.page)).toMatchObject({
      page: PDF_WORD.page,
      attachment: PDF.key,
    });
    expect(await untilOnlyMarked(PDF_WORD.sentence)).toEqual([PDF_WORD.page]);
  }, 180_000);

  it("finds a page of a PDF that comes back to the computer, when the person comes back to Obsidian and types nothing, and a query does not say that the reading is off once each PDF is there", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(closeViews);
    const word = "methods";
    const path = join(e2eFixture.linkedFilesDir, AWAY_PDF.path!);
    const bringBack = async (to: string) => {
      cleanup.defer(() => rm(to, { force: true }));
      await mkdir(dirname(to), { recursive: true });
      await copyFile(
        join(e2eVaultPath, "attachments/pdf-reader/chrome.pdf"),
        to,
      );
    };
    const query = async (args: Record<string, string>) =>
      JSON.parse(
        await cliCommand(run.vaultId, "zotlit:query", { args }),
      ) as ItemQueryReport;
    await clearSharedTextsAndReadPdfs();
    await searchFor(word);
    const away = await obRunUntil(run.vaultId, countAwayPdfs, undefined, {
      ready: (count) => count !== null && count > 0,
      what: "the count of the PDFs that are not on this computer",
      tries: 120,
    });
    expect(await paperKeys()).not.toContain(AWAY_PAPER.key);

    cleanup.defer(() => closeOtherWindow(run.vaultId));
    cleanup.defer(() => focusMainWindow(run.vaultId, true));
    await focusMainWindow(run.vaultId, false);
    await bringBack(path);
    await focusMainWindow(run.vaultId, true);
    await walk.sees(
      run.vaultId,
      {
        sel: '[data-search-hit="page"]',
        within: `${VIEW} [data-search-paper="${AWAY_PAPER.key}"]`,
      },
      30_000,
    );
    await obRunUntil(run.vaultId, countAwayPdfs, undefined, {
      ready: (count) => count === away! - 1,
      what: "one PDF less that is not on this computer",
    });
    await obRunUntil(run.vaultId, searchShown, undefined, {
      ready: ({ text, papers }) =>
        text === word && papers.includes(AWAY_PAPER.key),
      what: "the same search, with the paper of the PDF",
    });

    const { rows } = await query({
      from: "attachments",
      filter: "!exists",
      fields: "path",
      library: "all",
      limit: "all",
    });
    await focusMainWindow(run.vaultId, false);
    for (const { values } of rows!)
      if (typeof values.path === "string") await bringBack(values.path);
    await focusMainWindow(run.vaultId, true);
    await obRunUntil(run.vaultId, countAwayPdfs, undefined, {
      ready: (count) => count === 0,
      what: "each PDF on this computer",
      tries: 120,
    });
    await focusMainWindow(run.vaultId, false);
    await focusMainWindow(run.vaultId, true);
    const answer = await query({ search: word, "search-in": "page" });
    expect(answer).toMatchObject({ ok: true });
    expect(answer.warnings ?? []).toEqual([]);
  }, 180_000);

  it("finds the words of the annotations and of the PDFs again after both search files are damaged, and tells it in the row of the search index", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(closeViews);
    const pageHit = { sel: '[data-search-hit="page"]', within: PAPER_ROW };
    const annotationHit = {
      sel: '[data-search-hit="annotation"]',
      within: PAPER_ROW,
    };
    await searchFor(OPENED_WORD);
    await walk.sees(run.vaultId, annotationHit);
    await searchFor(PDF_WORD.text);
    await walk.sees(run.vaultId, pageHit);
    const files = await obRun(run.vaultId, ({ app }) => {
      const { join } = require("node:path") as typeof import("node:path");
      const { remote } = require("electron") as {
        remote: { app: { getPath(name: "userData"): string } };
      };
      return [
        join(
          remote.app.getPath("userData"),
          "zotlit",
          app.appId,
          "zotero-search.sqlite",
        ),
        app.loadLocalStorage("zotlit-pdf-text-path") as string,
      ];
    });

    await disableZotlitAndAwaitRelease(run.vaultId);
    for (const path of files)
      await writeFile(path, Buffer.alloc((await stat(path)).size, 0xab));
    await obRun(
      run.vaultId,
      ({ app }) => app.plugins.enablePlugin("zotlit"),
      undefined,
      { timeoutMs: 120_000 },
    );

    await searchFor(OPENED_WORD);
    await walk.sees(run.vaultId, annotationHit, 60_000);
    await searchFor(PDF_WORD.text);
    await walk.sees(run.vaultId, pageHit, 60_000);
    await openProfilesSettings(run.vaultId, "settings_page_zotero");
    for (const textIncludes of [
      run.m.settings_search_index_replaced(),
      run.m.settings_search_pdf_texts_replaced({
        setting: run.m.settings_search_read_pdfs_name(),
      }),
    ])
      await walk.sees(run.vaultId, { any: true, textIncludes });
    await obRun(run.vaultId, ({ app }) => app.setting.close());
  }, 180_000);

  it("finds no word in a PDF after the person deletes the text of the PDFs, until the setting is on again", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(closeViews);
    const pageHit = { sel: '[data-search-hit="page"]', within: PAPER_ROW };
    const readsPdfs = () =>
      obRun(run.vaultId, ({ zotlit }) => {
        const { bridge, settings } = zotlit.services;
        return bridge.runSync(settings.current)["search.read-pdfs"];
      });
    cleanup.defer(turnReadingOn);
    await searchFor(PDF_WORD.text);
    await walk.sees(run.vaultId, pageHit);

    const name = run.m.settings_search_read_pdfs_delete();
    await openProfilesSettings(run.vaultId, "settings_page_zotero");
    await walk.click(run.vaultId, { role: "button", name });
    await walk.click(run.vaultId, {
      role: "button",
      name,
      within: ".modal:not(.mod-settings)",
    });
    await walk.gone(run.vaultId, { role: "button", name });
    await obRun(run.vaultId, ({ app }) => app.setting.close());
    await walk.gone(run.vaultId, pageHit);
    expect(await readsPdfs()).toBe(false);

    await turnReadingOn();
    await walk.sees(run.vaultId, pageHit);
  }, 180_000);
});
