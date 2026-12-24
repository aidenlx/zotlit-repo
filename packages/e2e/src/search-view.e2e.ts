import type { TFile } from "obsidian";
import { describe, expect, it } from "vitest";

import { ANNOTATIONS, ATTACHMENTS, ITEMS } from "@zotlit/scripts/fixture";

import { openProfilesSettings } from "./e2e-run-helpers.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import { obRun, obRunUntil } from "./obsidian-cli.ts";
import * as walk from "./walk/walk.ts";

declare module "./page-helpers.ts" {
  interface PageScratch {
    searchViewReaders?: ReadonlySet<object>;
  }
}

const OPENED = ANNOTATIONS.find(({ key }) => key === "HRK7BG32")!;
const OPENED_WORD = "hard";
const PDF = ATTACHMENTS.find(({ itemID }) => itemID === OPENED.parentItemID)!;
const PAPER = ITEMS.find(({ itemID }) => itemID === PDF.parentItemID)!;

/** Letters inside "visualization", a word of the text of this annotation. */
const INSIDE_WORD = { text: "sualiz", annotation: "K3JRFLFQ" };

/** A word that only the body of the PDF has, on this page of it. */
const PDF_WORD = { text: "networks", page: 7 };

const CITED = {
  ...ITEMS.find(({ citationKey }) => citationKey === "tufte1983")!,
  search: "quantitative information",
  referencePage: 7,
};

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

async function searchFor(text: string): Promise<void> {
  await walk.command(run.vaultId, "zotlit:open-search-view");
  await walk.fill(
    run.vaultId,
    { sel: "[data-search-field]", name: run.m.search_view_field_label() },
    text,
  );
}

const focusOnTitle = () =>
  obRun(
    run.vaultId,
    (_context, row) =>
      activeDocument.activeElement?.matches(`${row} [data-search-title]`) ===
      true,
    PAPER_ROW,
  );

/** Notes the open readers, so that the next one is the one that the step opens, and closes that one at the end. */
async function newReader(cleanup: AsyncDisposableStack): Promise<void> {
  await obRun(run.vaultId, ({ page }) => {
    page.scratch.searchViewReaders = new Set(page.reader.views());
  });
  cleanup.defer(() =>
    obRun(run.vaultId, ({ page }) => {
      const known = page.scratch.searchViewReaders;
      for (const view of page.reader.views())
        if (!known?.has(view)) view.leaf.detach();
      delete page.scratch.searchViewReaders;
    }),
  );
}

/** Waits for that reader, and gives its attachment, its page and its selected annotations. */
const landedAt = (annotationKey: string | null, pageNumber = 1) =>
  obRun(
    run.vaultId,
    async ({ zotlit, page }, { annotationKey, pageNumber }) => {
      await using cleanup = new AsyncDisposableStack();
      const links = page.annotationLinkTools(() => zotlit.services);
      links.restoreLedger(cleanup);
      const known = page.scratch.searchViewReaders;
      const view = await page.until("the Reader's new tab", () =>
        page.reader.views().find((candidate) => !known?.has(candidate)),
      );
      const {
        page: at,
        selected,
        attachment,
      } = await links.landedIn(view.leaf, annotationKey, pageNumber);
      return { page: at, selected, attachment };
    },
    { annotationKey, pageNumber },
    { timeoutMs: 60_000 },
  );

/** A line end of a PDF has no space, or divides a word. */
const lettersOf = (text: string) =>
  text.toLowerCase().replaceAll(/[^\p{L}\p{N}]/gu, "");

const untilOnlyMarked = (words: string) =>
  obRunUntil(
    run.vaultId,
    ({ page }) => {
      const known = page.scratch.searchViewReaders;
      const view = page.reader.views().find((each) => !known?.has(each));
      return Array.from(
        view?.containerEl.querySelectorAll('[data-zpr-highlight="text"]') ?? [],
        (mark) => mark.textContent,
      ).join("");
    },
    undefined,
    {
      ready: (marked) => lettersOf(marked) === lettersOf(words),
      what: `the words "${words}" marked in the PDF`,
    },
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

  it("finds a paper by a word of the comment of an annotation, and opens the annotation at its page", async () => {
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

  it("finds a paper by a word in the text of its PDF, and opens the PDF at the page of the word with the word marked", async () => {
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
    await walk.sees(run.vaultId, { sel: '[data-zpr-highlight="text"]' });
  }, 180_000);

  it("counts the papers of the library that cite a paper, and opens the PDF of one at its reference with the reference marked", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(closeViews);
    const within = `${VIEW} [data-search-paper="${CITED.key}"]`;
    await searchFor(CITED.search);
    // Three items of the library hold the PDF that cites the book.
    await walk.click(run.vaultId, {
      role: "button",
      name: run.m.search_view_cited_by({ count: 1 }),
      within,
    });
    await newReader(cleanup);
    await walk.click(run.vaultId, {
      sel: `[data-search-citing="${PAPER.key}"]`,
      within,
    });
    expect(await landedAt(null, CITED.referencePage)).toMatchObject({
      page: CITED.referencePage,
      attachment: PDF.key,
    });
    await untilOnlyMarked(CITED.title);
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

  it("finds the papers of a condition and an OR, and opens the note of one from the keyboard", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(closeViews);
    const year = "2005";
    const inYear = (key: string) =>
      ITEMS.find((each) => each.key === key)?.date === year;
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

  it("narrows a search with a value that the field completes, and goes to the results from the keyboard", async () => {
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
    await walk.type(run.vaultId, "droe");
    await walk.sees(run.vaultId, {
      sel: '[role="option"][aria-selected="true"]',
      textIncludes: author,
    });
    await walk.press(run.vaultId, "Enter");
    const narrow = wide.filter(wrote).toSorted();
    await obRunUntil(
      run.vaultId,
      ({ app }) => {
        const view =
          app.workspace.getLeavesOfType("zotlit-search")[0]?.view.containerEl;
        return {
          text: view?.querySelector("[data-search-field]")?.textContent ?? "",
          papers: Array.from(
            view?.querySelectorAll<HTMLElement>("[data-search-paper]") ?? [],
            (paper) => paper.dataset.searchPaper ?? "",
          ).toSorted(),
        };
      },
      undefined,
      {
        ready: ({ text, papers }) =>
          text.trim() === `the author:${author}` &&
          JSON.stringify(papers) === JSON.stringify(narrow),
        what: "the papers of the completed author",
      },
    );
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
    await obRun(
      run.vaultId,
      async ({ page }, label) => {
        (await page.menu("the menu of Shift+F10")).press(label);
      },
      run.m.library_view_menu_open_pdf(),
    );
    expect(await landedAt(null)).toMatchObject({ attachment: PDF.key });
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
    const turnReadingOn = () =>
      obRun(run.vaultId, ({ zotlit }) => {
        const { bridge, settings } = zotlit.services;
        bridge.runSync(settings.update({ "search.read-pdfs": true }));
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
