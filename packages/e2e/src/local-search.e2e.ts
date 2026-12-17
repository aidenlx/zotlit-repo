import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { FileView, MarkdownView } from "obsidian";
import { describe, expect, it } from "vitest";

import {
  ANNOTATIONS,
  ATTACHMENTS,
  ITEMS,
  NOTES,
} from "@zotlit/scripts/fixture";

import { e2eFixture } from "./e2e-run-fixture.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import { startDatabaseRefresh } from "./e2e-run-note-helpers.ts";
import { cli, obRun, obRunUntil } from "./obsidian-cli.ts";
import {
  heldSearchUntil,
  holdSearch,
  indexesReady,
  indexesReadyOf,
  readyIndexes,
  positiveColorIndexes,
  searchRequest,
  searchRow,
  oneCommentSearch,
} from "./query-search.ts";
import { e2eResultsDir } from "./results-dir.ts";
import type { SavedTitle } from "./zotero-save-form.ts";
import {
  writeCommentAsZoteroSaves,
  writeTitleAsZoteroSaves,
} from "./zotero-save-form.ts";
import { turnZotlitOff } from "./zotlit-restart.ts";

declare module "./page-helpers.ts" {
  interface PageScratch {
    localSearchPreparing?: { seen: boolean; stop(): Promise<void> };
    matchNote?: { stop(): Promise<void> };
    searchCoverage?: { seen(): string[]; stop(): void };
  }
}

const CJK_ITEM = ITEMS.find(({ key }) => key === "CHNSEG5A")!;
const PART = "城市";
const SPANNING_PART = "域的城";
const EDITED_ITEM = ITEMS.find(({ key }) => key === "AAAAAAAA")!;
const EDIT_WORD = "Quillwort";
const SMALL_ITEM = ITEMS.find(({ key }) => key === "SMALL73A")!;
const COMMENTED = ANNOTATIONS.find(({ key }) => key === "S8WTHP4F")!;
const COMMENTED_PDF = ATTACHMENTS.find(
  ({ itemID }) => itemID === COMMENTED.parentItemID,
)!;
const COMMENT_WORD = "Redraw";
const COMMENTED_PAPER = ITEMS.find(
  ({ itemID }) => itemID === COMMENTED_PDF.parentItemID,
)!;
const EDITED_COMMENT_WORD = "Recolour";
const PAPER_YEAR = "2014";
const NOTED = NOTES.find(
  ({ key, libraryID }) => key === "NNNNAAAA" && libraryID === 1,
)!;
const NOTED_PAPER = ITEMS.find(({ itemID }) => itemID === NOTED.parentItemID)!;
const NOTE_PHRASE = "filed in two collections";
const NOTE_IMAGE_KEY = "SNAP2345";
const ORANGE = "#f19837";

const saveTitle = (saved: SavedTitle) =>
  writeTitleAsZoteroSaves(
    e2eFixture.databasePath,
    { libraryID: EDITED_ITEM.libraryID, key: EDITED_ITEM.key },
    saved,
  );

describe("Search of the Zotero database file", () => {
  registerEndToEndRunHooks();

  it("finds a paper by a part of its Chinese title in Insert citation from the search index of the Zotero database, and cites it", async () => {
    expect(CJK_ITEM.title).toContain(PART);
    expect(CJK_ITEM.title).toContain(SPANNING_PART);
    expect(
      await obRunUntil(
        run.vaultId,
        async ({ zotlit }, { part }) =>
          (await zotlit.services.itemLookup.search(part, { limit: 5 })).map(
            (hit) => hit.item.key,
          ),
        { part: SPANNING_PART },
        {
          ready: (keys) => keys.length > 0,
          what: "the search index of the Zotero database to answer a part of a title that spans two Chinese words",
        },
      ),
    ).toContain(CJK_ITEM.key);
    const found = await obRunUntil(
      run.vaultId,
      async ({ zotlit }, { part, key }) =>
        (await zotlit.services.itemLookup.search(part, { limit: 5 })).find(
          (hit) => hit.item.key === key,
        )?.item.indexedKey ?? null,
      { part: PART, key: CJK_ITEM.key },
      {
        ready: (indexedKey) => indexedKey !== null,
        what: "the search index of the Zotero database to find the paper by a part of its Chinese title",
      },
    );
    await using cleanup = new AsyncDisposableStack();
    const ledger = await obRun(run.vaultId, ({ app }) =>
      JSON.stringify(app.loadLocalStorage("zotlit-use-ledger") ?? null),
    );
    cleanup.defer(async () => {
      await turnZotlitOff(run.vaultId);
      await obRun(
        run.vaultId,
        async ({ app }, { saved }) => {
          app.saveLocalStorage("zotlit-use-ledger", JSON.parse(saved));
          await app.plugins.enablePlugin("zotlit");
        },
        { saved: ledger },
        { timeoutMs: 120_000 },
      );
    });
    const inserted = await obRun(
      run.vaultId,
      async ({ app, page }, { part, key }) => {
        const { waitFor } = page;
        await using cleanup = new AsyncDisposableStack();
        const file = cleanup.adopt(
          await app.vault.create("Cite by a Chinese title part.md", ""),
          (file) => app.vault.delete(file),
        );
        const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (leaf) =>
          leaf.detach(),
        );
        await leaf.openFile(file);
        app.workspace.setActiveLeaf(leaf, { focus: true });
        const { editor } = leaf.view as MarkdownView;
        editor.focus();
        app.commands.executeCommandById("zotlit:insert-citation");
        await waitFor(
          () => !!activeDocument.querySelector(".prompt-input"),
          true,
          "Insert citation modal",
        );
        const input =
          activeDocument.querySelector<HTMLInputElement>(".prompt-input")!;
        input.value = part;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        const result = () =>
          activeDocument.querySelector<HTMLElement>(
            `.prompt-results [data-indexed-key="${key}"]`,
          );
        cleanup.defer(() =>
          activeDocument
            .querySelector<HTMLElement>(".modal-container .modal-close-button")
            ?.click(),
        );
        await waitFor(() => !!result(), true, "the paper in the results");
        result()!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        await waitFor(
          () => editor.getValue().includes("@"),
          true,
          "the citation in the note",
        );
        return editor.getValue();
      },
      { part: PART, key: found! },
      { timeoutMs: 60000 },
    );
    expect(inserted).toContain(`@${CJK_ITEM.citationKey}`);
  });

  it("finds an annotation by a word of its comment in the unit search of the Zotero database", async () => {
    const start = COMMENTED.comment!.indexOf(COMMENT_WORD);
    expect(start).toBeGreaterThanOrEqual(0);
    const answer = await obRunUntil(
      run.vaultId,
      async ({ zotlit }, { word, libraryID }) => {
        const services = zotlit.services;
        const { hits, state } = await services.bridge.runPromise(
          services.zoteroReads.reads.SearchUnits({
            terms: [[{ text: word, quoted: false, excluded: false }]],
            libraryIDs: [libraryID],
            limit: 10,
          }),
        );
        return {
          state: state._tag,
          hits: hits.map(({ kind, key, parentItemID, ranges }) => ({
            kind,
            key,
            parentItemID,
            ranges,
          })),
        };
      },
      { word: COMMENT_WORD.toLowerCase(), libraryID: COMMENTED.libraryID },
      {
        ready: ({ state }) => state === "Ready",
        what: "the unit index of the Zotero database to finish its build",
      },
    );
    expect(answer).toEqual({
      state: "Ready",
      hits: [
        {
          kind: "annotation",
          key: COMMENTED.key,
          parentItemID: COMMENTED_PDF.parentItemID,
          ranges: { comment: [[start, start + COMMENT_WORD.length]] },
        },
      ],
    });
  });

  it("answers a held ZotLit Query search by a word of an annotation comment with its paper and the comment as its match, and answers again when Zotero saves a new comment", async () => {
    const edited = COMMENTED.comment!.replace(
      COMMENT_WORD,
      EDITED_COMMENT_WORD,
    );
    const hitOf = (comment: string, word: string) => ({
      key: COMMENTED.key,
      comment,
      pageLabel: COMMENTED.pageLabel,
      word,
    });
    await using cleanup = new AsyncDisposableStack();
    cleanup.use(
      await holdSearch(run.vaultId, "old word", searchRequest(COMMENT_WORD)),
    );
    cleanup.use(
      await holdSearch(
        run.vaultId,
        "new word",
        searchRequest(EDITED_COMMENT_WORD),
      ),
    );
    expect(
      await heldSearchUntil(run.vaultId, {
        name: "old word",
        ready: indexesReady,
        what: "the held search of the comment word to answer from ready indexes",
      }),
    ).toEqual({
      kind: "result",
      rows: [
        searchRow(COMMENTED_PAPER, hitOf(COMMENTED.comment!, COMMENT_WORD)),
      ],
      search: oneCommentSearch(COMMENT_WORD),
    });
    {
      await using conditions = new AsyncDisposableStack();
      const answerOf = async (
        search: string,
        indexes: readonly { readonly index: string }[] = readyIndexes,
      ) => {
        conditions.use(
          await holdSearch(run.vaultId, search, searchRequest(search)),
        );
        return await heldSearchUntil(run.vaultId, {
          name: search,
          ready: indexesReadyOf(indexes),
          what: `the held search "${search}" to answer from ready indexes`,
        });
      };
      const rows = [
        searchRow(COMMENTED_PAPER, hitOf(COMMENTED.comment!, COMMENT_WORD)),
      ];
      expect(COMMENTED_PAPER.date).toBe(PAPER_YEAR);
      expect(COMMENTED.color).toBe(ORANGE);
      expect(await answerOf(`year:${PAPER_YEAR} ${COMMENT_WORD}`)).toEqual({
        kind: "result",
        rows,
        search: oneCommentSearch(COMMENT_WORD, {
          conditions: [[{ key: "year", value: PAPER_YEAR, excluded: false }]],
          filter: `date.year == ${PAPER_YEAR}`,
        }),
      });
      expect(
        await answerOf(`color:orange ${COMMENT_WORD}`, positiveColorIndexes),
      ).toEqual({
        kind: "result",
        rows,
        search: oneCommentSearch(COMMENT_WORD, {
          conditions: [[{ key: "color", value: "orange", excluded: false }]],
          filter: 'match.colorName == "orange"',
          indexes: positiveColorIndexes,
          found: { annotation: { count: 1, atLeast: false } },
        }),
      });
      expect(
        await answerOf(`color:red ${COMMENT_WORD}`, positiveColorIndexes),
      ).toMatchObject({ kind: "result", rows: [] });
    }
    expect(
      await heldSearchUntil(run.vaultId, {
        name: "new word",
        ready: indexesReady,
        what: "the held search of the new word to answer from ready indexes",
      }),
    ).toMatchObject({ kind: "result", rows: [] });

    const queryFile = "Search of the new comment word.zotquery";
    cleanup.defer(() =>
      obRun(
        run.vaultId,
        async ({ app, page }, { path }) => {
          page.scratch.searchCoverage?.stop();
          delete page.scratch.searchCoverage;
          for (const leaf of app.workspace.getLeavesOfType("zotlit-query-file"))
            if ((leaf.view as FileView).file?.path === path) leaf.detach();
          const file = app.vault.getFileByPath(path);
          if (file) await app.vault.delete(file);
        },
        { path: queryFile },
      ),
    );
    await obRun(
      run.vaultId,
      async ({ app, page }, { path, word }) => {
        const file = await app.vault.create(
          path,
          `views:\n  - type: table\n    name: New word\n    from: items\n    search: ${word}\n    order:\n      - title\n      - matches\n`,
        );
        const leaf = app.workspace.getLeaf("tab");
        await leaf.openFile(file);
        const seen = new Set<string>();
        const observer = new MutationObserver(() => {
          for (const line of leaf.view.containerEl.querySelectorAll(
            "[data-query-search-coverage]",
          ))
            seen.add(line.getAttribute("data-query-search-coverage")!);
        });
        observer.observe(leaf.view.containerEl, {
          childList: true,
          subtree: true,
          attributes: true,
        });
        page.scratch.searchCoverage = {
          seen: () => [...seen],
          stop: () => observer.disconnect(),
        };
      },
      { path: queryFile, word: EDITED_COMMENT_WORD },
    );
    const shownRows = (ready: (rows: ShownRow[]) => boolean, what: string) =>
      obRunUntil(
        run.vaultId,
        async ({ app, page }, { path }) => {
          const leaf = app.workspace
            .getLeavesOfType("zotlit-query-file")
            .find(
              (candidate) => (candidate.view as FileView).file?.path === path,
            );
          if (!leaf) return null;
          const el = leaf.view.containerEl;
          if (!el.querySelector("[data-query-count]")) return null;
          return {
            rows: [
              ...el.querySelectorAll('tr[data-query-table-row="item"]'),
            ].map((row) => ({
              key: row.getAttribute("data-query-key")!,
              marks: [...row.querySelectorAll("[data-query-matches] mark")].map(
                (mark) => mark.textContent,
              ),
            })),
            coverage: page.scratch.searchCoverage?.seen() ?? [],
          };
        },
        { path: queryFile },
        {
          ready: (shown) => shown !== null && ready(shown.rows),
          what,
          tries: 120,
        },
      );
    interface ShownRow {
      readonly key: string;
      readonly marks: string[];
    }
    expect(
      (
        await shownRows(
          (rows) => rows.length === 0,
          "the query file of the new word to show no row before the edit",
        )
      )?.rows,
    ).toEqual([]);

    const before = writeCommentAsZoteroSaves(
      e2eFixture.databasePath,
      COMMENTED,
      edited,
    );
    cleanup.defer(async () => {
      writeCommentAsZoteroSaves(e2eFixture.databasePath, COMMENTED, before);
      await startDatabaseRefresh(run.vaultId);
      await heldSearchUntil(run.vaultId, {
        name: "old word",
        ready: (answer) => answer?.kind === "result" && answer.rows.length > 0,
        what: "the held search of the comment word to find the paper after the comment is restored",
      });
    });
    await startDatabaseRefresh(run.vaultId);
    expect(
      await heldSearchUntil(run.vaultId, {
        name: "new word",
        ready: (answer) => answer?.kind === "result" && answer.rows.length > 0,
        what: "the held search of the new word to find the paper after Zotero saves the comment",
      }),
    ).toEqual({
      kind: "result",
      rows: [searchRow(COMMENTED_PAPER, hitOf(edited, EDITED_COMMENT_WORD))],
      search: oneCommentSearch(EDITED_COMMENT_WORD),
    });
    expect(
      await heldSearchUntil(run.vaultId, {
        name: "old word",
        ready: (answer) =>
          answer?.kind === "result" && answer.rows.length === 0,
        what: "the held search of the old word to lose the paper after Zotero saves the comment",
      }),
    ).toMatchObject({ kind: "result", rows: [] });
    const updated = await shownRows(
      (rows) => rows.length > 0,
      "the query file of the new word to show the paper by itself after Zotero saves the comment",
    );
    expect(updated?.rows).toEqual([
      { key: COMMENTED_PAPER.key, marks: [EDITED_COMMENT_WORD] },
    ]);
    console.log(
      `search coverage lines seen while the index took in the edit: ${JSON.stringify(updated?.coverage)}`,
    );
  }, 180_000);

  it("answers a held ZotLit Query search by a phrase of a child note with its paper and the text of the note as its match, and finds no paper by the key of an image in the note", async () => {
    expect(NOTED.note).toContain(NOTE_PHRASE);
    expect(NOTED.note).toContain(`data-attachment-key="${NOTE_IMAGE_KEY}"`);
    await using cleanup = new AsyncDisposableStack();
    const phrase = `"${NOTE_PHRASE}"`;
    cleanup.use(
      await holdSearch(run.vaultId, "note phrase", searchRequest(phrase)),
    );
    cleanup.use(
      await holdSearch(
        run.vaultId,
        "note image",
        searchRequest(NOTE_IMAGE_KEY),
      ),
    );
    const found = await heldSearchUntil(run.vaultId, {
      name: "note phrase",
      ready: indexesReady,
      what: "the held search of a phrase of a child note to answer from ready indexes",
    });
    const image = await heldSearchUntil(run.vaultId, {
      name: "note image",
      ready: indexesReady,
      what: "the held search of the key of an image in a child note to answer from ready indexes",
    });
    expect(found).toMatchObject({
      kind: "result",
      rows: [
        {
          indexedKey: NOTED_PAPER.key,
          values: {
            title: NOTED_PAPER.title,
            matches: [{ kind: "note", key: NOTED.key, field: "note" }],
          },
        },
      ],
    });
    const [match] =
      found?.kind === "result"
        ? (found.rows[0]!.values["matches"] as readonly {
            readonly snippet: string;
            readonly ranges: readonly (readonly [number, number])[];
          }[])
        : [];
    expect(
      match!.ranges.map(([start, end]) => match!.snippet.slice(start, end)),
    ).toEqual([NOTE_PHRASE]);
    expect(match!.snippet).not.toMatch(/[<>]/);
    expect(match!.snippet).not.toMatch(/\n\s*\n/);
    expect(image).toMatchObject({ kind: "result", rows: [] });
  });

  it("finds a title edited in Zotero after the first build, with no Preparing search line", async () => {
    await using cleanup = new AsyncDisposableStack();
    await obRunUntil(
      run.vaultId,
      async ({ zotlit }, { title }) =>
        (await zotlit.services.itemLookup.search(title, { limit: 5 })).length,
      { title: EDITED_ITEM.title },
      {
        ready: (found) => found > 0,
        what: "the search index of the Zotero database to answer before the edit",
      },
    );
    cleanup.defer(() =>
      obRun(
        run.vaultId,
        async ({ page }) => {
          const prompt =
            activeDocument.querySelector<HTMLElement>(".prompt-input");
          if (prompt !== null) page.input.legacyKeydown(prompt, "Escape");
          await page.scratch.localSearchPreparing?.stop();
          delete page.scratch.localSearchPreparing;
        },
        undefined,
      ),
    );
    await obRun(
      run.vaultId,
      async ({ app, page }) => {
        const { waitFor, scratch } = page;
        await using stack = new AsyncDisposableStack();
        const file = stack.adopt(
          await app.vault.create("Cite an edited title.md", ""),
          (file) => app.vault.delete(file),
        );
        const leaf = stack.adopt(app.workspace.getLeaf("tab"), (leaf) =>
          leaf.detach(),
        );
        await leaf.openFile(file);
        app.workspace.setActiveLeaf(leaf, { focus: true });
        (leaf.view as MarkdownView).editor.focus();
        const record = { seen: false, stop: async () => {} };
        const observer = stack.adopt(
          new MutationObserver(() => {
            if (activeDocument.querySelector('[data-search-index="building"]'))
              record.seen = true;
          }),
          (observer) => observer.disconnect(),
        );
        observer.observe(activeDocument.body, {
          childList: true,
          subtree: true,
        });
        const held = stack.move();
        record.stop = () => held.disposeAsync();
        scratch.localSearchPreparing = record;
        app.commands.executeCommandById("zotlit:insert-citation");
        await waitFor(
          () => !!activeDocument.querySelector(".prompt-input"),
          true,
          "Insert citation modal",
        );
      },
      undefined,
    );
    const before = saveTitle({
      title: `${EDITED_ITEM.title} ${EDIT_WORD}`,
      dateModified: null,
      clientDateModified: null,
    });
    cleanup.defer(async () => {
      saveTitle(before);
      await startDatabaseRefresh(run.vaultId);
    });
    await startDatabaseRefresh(run.vaultId);
    const shown = await obRunUntil(
      run.vaultId,
      async ({ page }, { word, key }) => {
        const input =
          activeDocument.querySelector<HTMLInputElement>(".prompt-input")!;
        input.value = word;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        const edited = () =>
          !activeDocument.querySelector(".prompt-results[aria-busy]") &&
          [
            ...activeDocument.querySelectorAll<HTMLElement>(
              `.prompt-results [data-indexed-key="${key}"]`,
            ),
          ].some((row) => row.textContent.includes(word));
        await page.until("the edited paper in the results", edited);
        return {
          found: edited(),
          preparing: page.scratch.localSearchPreparing?.seen ?? null,
        };
      },
      { word: EDIT_WORD, key: EDITED_ITEM.key },
      {
        ready: ({ found }) => found,
        what: "Insert citation to show the item with the title edited in Zotero",
      },
    );
    expect(shown).toEqual({ found: true, preparing: false });
  });
  it("shows each Citation Suggester match where the row shows it: in the publication, past the cut of a long title, or on a line for a creator name the row omits", async () => {
    await using cleanup = new AsyncDisposableStack();
    await obRunUntil(
      run.vaultId,
      async ({ zotlit }, { key }) =>
        (await zotlit.services.itemLookup.search("info", { limit: 20 })).some(
          (hit) => hit.item.key === key,
        ),
      { key: SMALL_ITEM.key },
      {
        ready: (found) => found,
        what: "the search index of the Zotero database to find Small 1973 by info",
      },
    );
    cleanup.defer(() =>
      obRun(
        run.vaultId,
        async ({ page }) => {
          await page.scratch.matchNote?.stop();
          delete page.scratch.matchNote;
        },
        undefined,
      ),
    );
    await obRun(
      run.vaultId,
      async ({ app, page }) => {
        await using stack = new AsyncDisposableStack();
        const file = stack.adopt(
          await app.vault.create("Cite by a match outside the title.md", ""),
          (file) => app.vault.delete(file),
        );
        const leaf = stack.adopt(app.workspace.getLeaf("tab"), (leaf) =>
          leaf.detach(),
        );
        await leaf.openFile(file);
        const held = stack.move();
        page.scratch.matchNote = { stop: () => held.disposeAsync() };
      },
      undefined,
    );
    const folder = join(e2eResultsDir(), "screenshots");
    await mkdir(folder, { recursive: true });
    const suggest = async (query: string) => {
      const row = await obRun(
        run.vaultId,
        async ({ app, page }, { query, title }) => {
          const view = app.workspace.getActiveFileView() as MarkdownView;
          app.workspace.setActiveLeaf(view.leaf, { focus: true });
          const { editor } = view;
          editor.setValue("");
          editor.focus();
          editor.cm.dispatch(editor.cm.state.replaceSelection(`[@${query}`), {
            userEvent: "input.type",
          });
          const citations = app.workspace.editorSuggest.suggests.find(
            (candidate) =>
              candidate.constructor.name === "CitationEditorSuggest",
          )!;
          const found = await page.until(
            `the row of Small 1973 for ${query}`,
            () =>
              citations.isOpen &&
              citations.context?.query === query &&
              !citations.suggestEl.hasAttribute("aria-busy") &&
              [
                ...citations.suggestEl.querySelectorAll<HTMLElement>(
                  ".suggestion-item",
                ),
              ].find((el) =>
                el
                  .querySelector(".suggestion-title")
                  ?.textContent.startsWith(title.slice(0, 18)),
              ),
            10_000,
          );
          const marked = (selector: string) =>
            [
              ...found.querySelectorAll(`${selector} .suggestion-highlight`),
            ].map((el) => el.textContent);
          return {
            title: found.querySelector(".suggestion-title > span")!.textContent,
            titleMarks: marked(".suggestion-title > span"),
            publicationMarks: marked('[data-hit-part="publication"]'),
            matchedField:
              found.querySelector('[data-hit-part="matched-field"]')
                ?.textContent ?? null,
            matchedFieldMarks: marked('[data-hit-part="matched-field"]'),
          };
        },
        { query, title: SMALL_ITEM.title },
      );
      await obRun(
        run.vaultId,
        async ({ app, page }, { query }) => {
          const citations = await page.until(
            `the Citation Suggester open on ${query}`,
            () =>
              app.workspace.editorSuggest.suggests.find(
                (candidate) =>
                  candidate.constructor.name === "CitationEditorSuggest" &&
                  candidate.isOpen &&
                  candidate.context?.query === query,
              ),
          );
          await page.stands(citations.suggestEl, "the Citation Suggester");
        },
        { query },
      );
      await cli([
        `vault=${run.vaultId}`,
        "dev:screenshot",
        `path=${join(folder, `citation-suggester-${query}.png`)}`,
      ]);
      return row;
    };

    expect(await suggest("info")).toEqual({
      title: "Co-citation in the Scientific Literature: A New Measure of…",
      titleMarks: [],
      publicationMarks: ["Information"],
      matchedField: null,
      matchedFieldMarks: [],
    });
    expect(await suggest("relationship")).toMatchObject({
      title: "Co-citation in the … the Relationship between Two Documents",
      titleMarks: ["Relationship"],
    });
    expect(await suggest("henry")).toMatchObject({
      titleMarks: [],
      matchedField: `${run.m.citation_suggester_match_creators()}: Henry Small`,
      matchedFieldMarks: ["Henry"],
    });
  });
});
