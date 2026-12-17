import { renameSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { FAULT_PAUSE_MS } from "@zotlit/query-views/core/search-input/fault.ts";
import { ANNOTATIONS, ATTACHMENTS, ITEMS } from "@zotlit/scripts/fixture";

import { e2eFixture } from "./e2e-run-fixture.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import { startDatabaseRefresh } from "./e2e-run-note-helpers.ts";
import { obRun, obRunUntil } from "./obsidian-cli.ts";
import type { ObsidianContext } from "./page-context.ts";
import * as walk from "./walk/walk.ts";
import { reloadWindow } from "./window-reload.ts";
import { writeCommentAsZoteroSaves } from "./zotero-save-form.ts";

interface Moment {
  readonly at: number;
  readonly index: string | null;
  readonly papers: number;
  readonly hits: number;
  readonly line: string | null;
}

declare module "./page-helpers.ts" {
  interface PageScratch {
    searchViewMoments?: { moments: Moment[]; stop(): void };
    searchViewInput?: { at: number; stop(): void };
    searchViewReaders?: ReadonlySet<object>;
  }
}

const annotation = (key: string) =>
  ANNOTATIONS.find((each) => each.key === key)!;
const paperOf = (key: string) => {
  const pdf = ATTACHMENTS.find(
    ({ itemID }) => itemID === annotation(key).parentItemID,
  )!;
  return ITEMS.find(({ itemID }) => itemID === pdf.parentItemID)!;
};
const item = (key: string) => ITEMS.find((each) => each.key === key)!;

const COMMENTED = annotation("S8WTHP4F");
const COMMENT_WORD = "Redraw";
const ORANGE = "#f19837";
const OPENED = annotation("HRK7BG32");
const OPENED_WORD = "hard";
const OPENED_PDF = ATTACHMENTS.find(
  ({ itemID }) => itemID === OPENED.parentItemID,
)!;
const FIGURE = "figure";
const ABSTRACT_PAPER = item("RUGIER24");
const SHOWN_MORE = annotation("ADY8P65X");
const SAVED_COMMENT = "Check every figure in ch. 4 against this.";

const VIEW = '.workspace-leaf-content[data-type="zotlit-search"]';
const field = () => ({
  sel: '[role="searchbox"]',
  name: run.m.search_view_field_label(),
});

const readSearchView = ({ app }: ObsidianContext) => {
  const root =
    app.workspace.getLeavesOfType("zotlit-search")[0]?.view.containerEl;
  if (!root) return null;
  const shown = (el: Element | null | undefined) => el?.textContent ?? null;
  const box = root.querySelector<HTMLElement>('[role="searchbox"]');
  const linesId = box?.getAttribute("aria-describedby");
  const lines = linesId ? root.ownerDocument.getElementById(linesId) : null;
  const nothing = root.querySelector<HTMLElement>("[data-search-nothing]");
  const failed = root.querySelector<HTMLElement>("[data-search-failed]");
  return {
    invalid: box?.getAttribute("aria-invalid") ?? null,
    lines: [...(lines?.children ?? [])].map((line) => line.textContent ?? ""),
    index:
      root.querySelector<HTMLElement>("[data-search-index]")?.dataset
        .searchIndex ?? null,
    failed: failed && {
      code: failed.dataset.searchFailed ?? "",
      text: failed.firstChild?.textContent ?? "",
    },
    nothing: nothing && {
      cut: nothing.dataset.searchNothing === "cut",
      text: [...nothing.querySelectorAll("p")].map((p) => p.textContent ?? ""),
    },
    stale:
      root.querySelector("[data-search-papers]")?.hasAttribute("data-stale") ??
      false,
    counts: [...root.querySelectorAll("[data-search-count]")].map(
      (count) => count.textContent ?? "",
    ),
    live: root.querySelector("[data-search-live]")?.textContent ?? "",
    kinds: [...root.querySelectorAll<HTMLElement>("[data-search-kind]")].map(
      (chip) => ({
        kind: chip.dataset.searchKind ?? "",
        pressed: chip.getAttribute("aria-pressed") === "true",
        text: chip.textContent ?? "",
      }),
    ),
    papers: [...root.querySelectorAll<HTMLElement>("[data-search-paper]")].map(
      (paper) => ({
        key: paper.dataset.searchPaper ?? "",
        title: paper.querySelector("[data-search-title]")?.textContent ?? "",
        more: paper.querySelector("[data-search-more]")?.textContent ?? null,
        hits: [...paper.querySelectorAll<HTMLElement>("[data-search-hit]")].map(
          (hit) => {
            const text = hit.querySelector("[data-search-text]");
            const comment = text?.querySelector("[data-search-comment]");
            const first = text?.firstElementChild;
            return {
              kind: hit.dataset.searchHit ?? "",
              text: first === comment ? null : shown(first),
              comment: shown(comment),
              marks: [...hit.querySelectorAll("mark")].map(
                (mark) => mark.textContent ?? "",
              ),
              label:
                hit
                  .querySelector("[data-search-label]")
                  ?.textContent?.replaceAll(/\s/gu, " ") ?? null,
              color:
                hit
                  .querySelector<HTMLElement>("[data-search-bar]")
                  ?.style.getPropertyValue("--zt-hit-color") || null,
            };
          },
        ),
      }),
    ),
  };
};

type SearchViewRead = NonNullable<ReturnType<typeof readSearchView>>;
type PaperRead = SearchViewRead["papers"][number];

const keysOf = (read: SearchViewRead | null) =>
  (read?.papers ?? []).map(({ key }) => key).toSorted();

const paperIn = (read: SearchViewRead | null, key: string) =>
  read?.papers.find((paper) => paper.key === key);

function searchViewUntil(
  ready: (read: SearchViewRead) => boolean,
  what: string,
  tries = 80,
): Promise<SearchViewRead> {
  return obRunUntil(run.vaultId, readSearchView, undefined, {
    ready: (read) => read !== null && ready(read),
    what,
    tries,
  }) as Promise<SearchViewRead>;
}

async function recordMoments(): Promise<void> {
  await obRun(run.vaultId, ({ app, page }) => {
    page.scratch.searchViewMoments?.stop();
    const moments: Moment[] = [];
    const take = () => {
      const root =
        app.workspace.getLeavesOfType("zotlit-search")[0]?.view.containerEl;
      const box = root?.querySelector('[role="searchbox"]');
      const linesId = box?.getAttribute("aria-describedby");
      const moment = {
        at: performance.now(),
        index:
          root?.querySelector<HTMLElement>("[data-search-index]")?.dataset
            .searchIndex ?? null,
        papers: root?.querySelectorAll("[data-search-paper]").length ?? 0,
        hits: root?.querySelectorAll("[data-search-hit]").length ?? 0,
        line: linesId
          ? (root?.ownerDocument.getElementById(linesId)?.textContent ?? null)
          : null,
      };
      const last = moments.at(-1);
      if (
        !last ||
        last.index !== moment.index ||
        last.papers !== moment.papers ||
        last.hits !== moment.hits ||
        last.line !== moment.line
      )
        moments.push(moment);
    };
    const observer = new MutationObserver(take);
    observer.observe(activeDocument.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
    });
    take();
    page.scratch.searchViewMoments = {
      moments,
      stop: () => observer.disconnect(),
    };
  });
}

const takeMoments = () =>
  obRun(run.vaultId, ({ page }) => {
    const record = page.scratch.searchViewMoments;
    record?.stop();
    delete page.scratch.searchViewMoments;
    return record?.moments ?? [];
  });

const closeSearchView = () =>
  obRun(run.vaultId, ({ app, page }) => {
    page.scratch.searchViewMoments?.stop();
    delete page.scratch.searchViewMoments;
    for (const leaf of app.workspace.getLeavesOfType("zotlit-search"))
      leaf.detach();
  });

async function search(text: string): Promise<void> {
  await walk.fill(run.vaultId, field(), text);
}

const focusTitle = (key: string) =>
  obRun(
    run.vaultId,
    ({ app }, key) => {
      app.workspace
        .getLeavesOfType("zotlit-search")[0]!
        .view.containerEl.querySelector<HTMLElement>(
          `[data-search-paper="${key}"] [data-search-title]`,
        )!
        .focus();
    },
    key,
  );

const PRESS_WITH_NO_DEFAULT = "press with no default action";

const paperMenuAfter = (key: string, what: string) =>
  obRun(
    run.vaultId,
    async ({ app, page }, { key, what, synthetic }) => {
      const root =
        app.workspace.getLeavesOfType("zotlit-search")[0]!.view.containerEl;
      let handled: boolean | null = null;
      const menu = await page.menu(
        what,
        what === synthetic
          ? () => {
              handled = !root.ownerDocument.activeElement!.dispatchEvent(
                new KeyboardEvent("keydown", {
                  key: "F10",
                  code: "F10",
                  shiftKey: true,
                  bubbles: true,
                  cancelable: true,
                }),
              );
            }
          : undefined,
      );
      const read = {
        rows: menu.rows.map(({ label }) => label),
        menus: root.ownerDocument.querySelectorAll(".menu").length,
        atPaper:
          root
            .querySelector(`[data-search-paper="${key}"] [data-search-title]`)
            ?.closest(".has-active-menu") != null,
        handled,
      };
      await menu.close();
      return read;
    },
    { key, what, synthetic: PRESS_WITH_NO_DEFAULT },
  );

const RING_HOOKS = [
  "data-search-title",
  "data-search-hit",
  "data-search-kind",
  "data-search-more",
  "data-search-index-settings",
] as const;

type RingHook = (typeof RING_HOOKS)[number];

interface Ring {
  readonly style: string;
  readonly width: string;
}

/** Presses Tab from the search field until each hook has had the focus, and reads the outline of its first control while it has it. */
async function ringsOnTab(
  hooks: readonly RingHook[],
  presses = 24,
): Promise<Partial<Record<RingHook, Ring>>> {
  await walk.click(run.vaultId, field());
  const rings: Partial<Record<RingHook, Ring>> = {};
  for (let press = 0; press < presses; press++) {
    if (hooks.every((hook) => rings[hook] !== undefined)) break;
    await walk.press(run.vaultId, "Tab");
    const focused = await obRun(
      run.vaultId,
      (_context, hooks) => {
        const active = activeDocument.activeElement;
        if (!(active instanceof HTMLElement)) return null;
        const hook = hooks.find((name) => active.hasAttribute(name));
        if (hook === undefined) return null;
        const { outlineStyle, outlineWidth } = getComputedStyle(active);
        return { hook, style: outlineStyle, width: outlineWidth };
      },
      hooks,
    );
    if (focused !== null && rings[focused.hook] === undefined)
      rings[focused.hook] = { style: focused.style, width: focused.width };
  }
  return rings;
}

const RING: Ring = { style: "solid", width: "2px" };

describe("Search View", () => {
  registerEndToEndRunHooks();

  it("shows the paper and the hit of a word of an annotation comment, and opens an annotation from its hit", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(closeSearchView);
    await walk.command(run.vaultId, "zotlit:open-search-view");
    await searchViewUntil(
      (read) => read.papers.length === 0,
      "the Search View to open with its help",
    );
    await walk.type(run.vaultId, COMMENT_WORD);
    const found = await searchViewUntil(
      (read) => paperIn(read, paperOf(COMMENTED.key).key)?.hits.length === 1,
      "the Search View to show the paper of the comment word",
    );
    expect(found.papers).toEqual([
      {
        key: paperOf(COMMENTED.key).key,
        title: paperOf(COMMENTED.key).title,
        more: null,
        hits: [
          {
            kind: "annotation",
            text: COMMENTED.text,
            comment: `${run.m.search_view_comment()} ${COMMENTED.comment}`,
            marks: [COMMENT_WORD],
            label: "p. 1",
            color: ORANGE,
          },
        ],
      },
    ] satisfies PaperRead[]);

    await search(OPENED_WORD);
    expect(
      paperIn(
        await searchViewUntil(
          (read) => paperIn(read, paperOf(OPENED.key).key)?.hits.length === 1,
          "the Search View to show the paper of the second comment word",
        ),
        paperOf(OPENED.key).key,
      )?.hits,
    ).toMatchObject([
      {
        kind: "annotation",
        text: `${run.m.search_view_comment()} ${OPENED.comment}`,
      },
    ]);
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
    await walk.click(run.vaultId, {
      sel: '[data-search-hit="annotation"]',
      within: `${VIEW} [data-search-paper="${paperOf(OPENED.key).key}"]`,
    });
    const landed = await obRun(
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
          viewType,
          page: at,
          selected,
          attachment,
        } = await links.landedIn(view.leaf, annotationKey, pageNumber);
        return { viewType, page: at, selected, attachment };
      },
      {
        annotationKey: OPENED.key,
        pageNumber:
          "pageIndex" in OPENED.position ? OPENED.position.pageIndex + 1 : 1,
      },
      { timeoutMs: 60_000 },
    );
    expect(landed).toMatchObject({
      page: 1,
      selected: [OPENED.key],
      attachment: OPENED_PDF.key,
    });
  }, 180_000);

  it("narrows the papers by a condition beside an OR, and restates only the group of the OR", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(closeSearchView);
    await walk.command(run.vaultId, "zotlit:open-search-view");
    const reading = run.m.search_input_reading({
      groups: run.m.search_input_group({
        group: run.m.search_input_or({ before: FIGURE, after: "findings" }),
      }),
    });
    await search(`${FIGURE} OR findings`);
    const wide = await searchViewUntil(
      (read) => read.lines.includes(reading) && read.papers.length > 0,
      "the Search View to read the OR and show its papers",
    );
    const year = "2005";
    await search(`year:${year} (${FIGURE} OR findings)`);
    const narrow = await searchViewUntil(
      (read) =>
        read.papers.length > 0 &&
        read.papers.every(({ key }) => item(key).date === year),
      "the Search View to show the papers of the condition and the OR",
    );
    expect(narrow.lines).toEqual([reading]);
    expect(keysOf(wide)).toEqual(
      expect.arrayContaining(["DMIANART", "DMRGRART", "RUGIER24"]),
    );
    expect(keysOf(narrow)).toEqual(
      keysOf(wide).filter((key) => item(key).date === year),
    );
    expect(keysOf(narrow).length).toBeGreaterThan(0);
  }, 120_000);

  it("counts the matches of each kind, and shows only the abstracts while Abstracts is pressed", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(closeSearchView);
    await walk.command(run.vaultId, "zotlit:open-search-view");
    await search(FIGURE);
    const all = await searchViewUntil(
      (read) =>
        read.kinds.length === 2 &&
        (paperIn(read, ABSTRACT_PAPER.key)?.hits.length ?? 0) > 0,
      "the Search View to show the papers of the word and the counts of each kind",
    );
    const counts = all.kinds.map(({ kind, pressed, text }) => ({
      kind,
      pressed,
      count: text.replace(
        kind === "abstract"
          ? run.m.search_view_kind_abstracts()
          : run.m.search_view_kind_annotations(),
        "",
      ),
    }));
    expect(counts).toEqual([
      {
        kind: "annotation",
        pressed: false,
        count: expect.stringMatching(/^\d+$/u) as unknown,
      },
      { kind: "abstract", pressed: false, count: "1" },
    ]);
    expect(
      all.papers.flatMap(({ hits }) => hits.map(({ kind }) => kind)),
    ).toContain("annotation");
    await walk.click(run.vaultId, {
      sel: '[data-search-kind="abstract"]',
      within: VIEW,
    });
    const abstracts = await searchViewUntil(
      (read) =>
        read.kinds.some(
          ({ kind, pressed }) => kind === "abstract" && pressed,
        ) &&
        read.papers.every(({ hits }) =>
          hits.every(({ kind }) => kind === "abstract"),
        ),
      "the Search View to show only the abstract hits",
    );
    expect(abstracts.papers).toMatchObject([
      {
        key: ABSTRACT_PAPER.key,
        hits: [{ kind: "abstract", marks: [FIGURE, FIGURE] }],
      },
    ]);
  }, 120_000);

  it("keeps the papers of the last answer while the text has an error, and says the error once typing pauses", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(closeSearchView);
    await walk.command(run.vaultId, "zotlit:open-search-view");
    await search(FIGURE);
    const before = await searchViewUntil(
      (read) => read.papers.length > 0 && read.lines.length === 0,
      "the Search View to show the papers of the word",
    );
    const part = `${FIGURE} OR tag:x`;
    const fault = run.m.search_input_form_word_or_condition({ part });
    await recordMoments();
    await obRun(run.vaultId, ({ app, page }) => {
      const box = app.workspace
        .getLeavesOfType("zotlit-search")[0]!
        .view.containerEl.querySelector('[role="searchbox"]')!;
      const keep = () => {
        input.at = performance.now();
      };
      const input = {
        at: 0,
        stop: () => box.removeEventListener("beforeinput", keep),
      };
      box.addEventListener("beforeinput", keep);
      page.scratch.searchViewInput = input;
    });
    await walk.type(run.vaultId, " OR tag:x");
    const faulted = await searchViewUntil(
      (read) => read.lines.includes(fault),
      "the line under the field to say the error",
    );
    const inputAt = await obRun(run.vaultId, ({ page }) => {
      const input = page.scratch.searchViewInput;
      input?.stop();
      delete page.scratch.searchViewInput;
      return input?.at ?? 0;
    });
    const moments = await takeMoments();
    const said = moments.find(({ line }) => line === fault);
    expect(said).toBeDefined();
    expect(said!.at - inputAt).toBeGreaterThanOrEqual(FAULT_PAUSE_MS);
    expect(moments.map(({ papers }) => papers)).not.toContain(0);
    expect({
      invalid: faulted.invalid,
      papers: keysOf(faulted),
      stale: faulted.stale,
      kinds: faulted.kinds.map(({ text }) => text),
    }).toEqual({
      invalid: "true",
      papers: keysOf(before),
      stale: true,
      kinds: [
        run.m.search_view_kind_annotations(),
        run.m.search_view_kind_abstracts(),
      ],
    });
  }, 120_000);

  it("opens the menu of a paper once for each Shift+F10 or menu key, also where Chromium fires no contextmenu", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(closeSearchView);
    await walk.command(run.vaultId, "zotlit:open-search-view");
    await search(FIGURE);
    const [paper] = (
      await searchViewUntil(
        (read) => read.papers.length > 0,
        "the Search View to show the papers of the word",
      )
    ).papers;
    const key = paper!.key;
    const opened = {
      rows: expect.arrayContaining([
        run.m.library_view_menu_show_in_zotero(),
      ]) as unknown,
      menus: 1,
      atPaper: true,
    };

    await focusTitle(key);
    await walk.press(run.vaultId, "Shift+F10");
    expect(await paperMenuAfter(key, "the menu of Shift+F10")).toMatchObject(
      opened,
    );

    await focusTitle(key);
    expect(await paperMenuAfter(key, PRESS_WITH_NO_DEFAULT)).toEqual({
      ...opened,
      handled: true,
    });

    await focusTitle(key);
    await walk.press(run.vaultId, "ContextMenu");
    expect(await paperMenuAfter(key, "the menu of the menu key")).toMatchObject(
      opened,
    );
  }, 120_000);

  it("keeps the hits that Show more listed when Zotero saves a change and the view asks again", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(closeSearchView);
    const paper = paperOf(SHOWN_MORE.key).key;
    await walk.command(run.vaultId, "zotlit:open-search-view");
    await search(FIGURE);
    const first = await searchViewUntil(
      (read) => paperIn(read, paper)?.more != null,
      "the paper with more matches to offer Show more",
    );
    await walk.click(run.vaultId, {
      sel: "[data-search-more]",
      within: `${VIEW} [data-search-paper="${paper}"]`,
    });
    const opened = await searchViewUntil(
      (read) =>
        (paperIn(read, paper)?.hits.length ?? 0) >
        (paperIn(first, paper)?.hits.length ?? 0),
      "Show more to list the next hits of the paper",
    );
    const listed = paperIn(opened, paper)!.hits.length;
    await recordMoments();
    const before = writeCommentAsZoteroSaves(
      e2eFixture.databasePath,
      SHOWN_MORE,
      SAVED_COMMENT,
    );
    cleanup.defer(async () => {
      writeCommentAsZoteroSaves(e2eFixture.databasePath, SHOWN_MORE, before);
      await startDatabaseRefresh(run.vaultId);
    });
    await startDatabaseRefresh(run.vaultId);
    const saved = await searchViewUntil(
      (read) =>
        paperIn(read, paper)?.hits.some(
          ({ comment }) =>
            comment === `${run.m.search_view_comment()} ${SAVED_COMMENT}`,
        ) === true,
      "the Search View to show the comment that Zotero saved",
    );
    const moments = await takeMoments();
    console.info(
      "Index lines while the view asked again:",
      JSON.stringify([...new Set(moments.map(({ index }) => index))]),
    );
    expect(paperIn(saved, paper)?.hits).toHaveLength(listed);
    expect(Math.min(...moments.map(({ hits }) => hits))).toBeGreaterThanOrEqual(
      opened.papers.reduce((sum, { hits }) => sum + hits.length, 0),
    );
  }, 120_000);

  it("draws the focus ring on each control that Tab reaches", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(closeSearchView);
    const paper = paperOf(SHOWN_MORE.key).key;
    await walk.command(run.vaultId, "zotlit:open-search-view");
    await search(FIGURE);
    await searchViewUntil(
      (read) => paperIn(read, paper)?.more != null,
      "the papers of the word with Show more",
    );
    expect(
      await ringsOnTab([
        "data-search-kind",
        "data-search-title",
        "data-search-hit",
        "data-search-more",
      ]),
    ).toEqual({
      "data-search-kind": RING,
      "data-search-title": RING,
      "data-search-hit": RING,
      "data-search-more": RING,
    });
  }, 180_000);

  it("says that a search was read in part, and each value that does not exist", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(closeSearchView);
    await walk.command(run.vaultId, "zotlit:open-search-view");
    const absent = Array.from(
      { length: 16 },
      (_, at) => `zzq${String.fromCharCode(97 + at)}x`,
    );
    await search(`${absent.join(" OR ")} OR ${COMMENT_WORD}`);
    const cut = await searchViewUntil(
      (read) => read.nothing !== null,
      "the Search View to answer the search of 17 terms, whose only word that the library has comes last",
    );
    expect({ nothing: cut.nothing, papers: cut.papers }).toEqual({
      nothing: {
        cut: true,
        text: [
          run.m.search_view_cut_nothing(),
          run.m.search_view_index_cut_terms({ terms: 17, limit: 16 }),
        ],
      },
      papers: [],
    });

    // The 17th term is dropped: the counts are of the part that was read, with no +.
    await search(`${FIGURE} ${absent.map((word) => `-${word}`).join(" ")}`);
    const part = await searchViewUntil(
      (read) => read.papers.length > 0 && /^\d/u.test(read.live),
      "the papers and the status of the part of a search of 17 terms that was read",
    );
    const spoken = Number(/^\d+/u.exec(part.live)![0]);
    expect({
      index: part.index,
      plus: [
        ...part.counts,
        ...part.kinds.map(({ text }) => text),
        ...part.papers.flatMap(({ more }) => more ?? []),
      ].filter((text) => text.includes("+")),
      live: part.live,
      spoken: spoken >= part.papers.length,
    }).toEqual({
      index: "Cut",
      plus: [],
      live: run.m.search_view_live_part({
        papers: spoken,
        papersText: String(spoken),
      }),
      spoken: true,
    });

    await search(`author:Zzzq tag:metod ${FIGURE}`);
    const unknown = await searchViewUntil(
      (read) => read.lines.length >= 2,
      "the lines of the values that do not exist",
    );
    expect(unknown.lines).toEqual([
      run.m.search_input_unknown_author({ value: "Zzzq" }),
      run.m.search_input_unknown_tag({ value: "metod" }),
    ]);
  }, 120_000);

  it("says that the Zotero library cannot be read, with Open settings, and leaves the field valid", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(closeSearchView);
    const away = `${e2eFixture.databasePath}.away`;
    renameSync(e2eFixture.databasePath, away);
    cleanup.defer(async () => {
      renameSync(away, e2eFixture.databasePath);
      await reloadWindow(run.vaultId);
    });
    // A refresh keeps serving the copy that ZotLit read before; a start finds no database to copy.
    await reloadWindow(run.vaultId);
    await walk.command(run.vaultId, "zotlit:open-search-view");
    // The notice that Zotero was not found covers the field of the sidebar.
    await obRun(run.vaultId, () => {
      for (const notice of activeDocument.querySelectorAll(".notice"))
        notice.remove();
    });
    await search(FIGURE);
    const unread = await searchViewUntil(
      (read) => read.failed !== null,
      "the line that the library cannot be read",
    );
    expect({
      failed: unread.failed?.text,
      invalid: unread.invalid,
      lines: unread.lines,
    }).toEqual({
      failed: run.m.search_view_source_unreadable(),
      invalid: "false",
      lines: [],
    });
    expect(await ringsOnTab(["data-search-index-settings"])).toEqual({
      "data-search-index-settings": RING,
    });
  }, 180_000);

  it("keeps the focus in the view on Escape, in the field and after the menu of a paper", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(closeSearchView);
    await walk.command(run.vaultId, "zotlit:open-search-view");
    await search(FIGURE);
    const [paper] = (
      await searchViewUntil(
        (read) => read.papers.length > 0,
        "the Search View to show the papers of the word",
      )
    ).papers;
    const focused = () =>
      obRun(run.vaultId, ({ app }) => {
        const root =
          app.workspace.getLeavesOfType("zotlit-search")[0]!.view.containerEl;
        const active = root.ownerDocument.activeElement;
        return {
          inView: active !== null && root.contains(active),
          field: active?.closest('[role="searchbox"]') != null,
          title:
            active instanceof HTMLElement &&
            active.hasAttribute("data-search-title")
              ? active.closest<HTMLElement>("[data-search-paper]")?.dataset
                  .searchPaper
              : null,
        };
      });

    await walk.click(run.vaultId, field());
    await walk.press(run.vaultId, "Escape");
    expect(await focused()).toMatchObject({ inView: true, field: true });

    await focusTitle(paper!.key);
    await walk.press(run.vaultId, "Shift+F10");
    await obRunUntil(
      run.vaultId,
      () => activeDocument.querySelector(".menu") !== null,
      undefined,
      { what: "the menu of the paper" },
    );
    await walk.press(run.vaultId, "Escape");
    await obRunUntil(
      run.vaultId,
      () => activeDocument.querySelector(".menu") === null,
      undefined,
      { what: "the menu to close" },
    );
    expect(await focused()).toMatchObject({ inView: true, title: paper!.key });

    // With the literature note of a paper open and focused, as a person who reads it, Escape from the menu gives the focus back to the title.
    const noted = ABSTRACT_PAPER.key;
    await searchViewUntil(
      (read) => paperIn(read, noted) !== undefined,
      "the paper with a literature note among the papers of the word",
    );
    await walk.click(run.vaultId, {
      sel: `[data-search-paper="${noted}"] [data-search-title]`,
    });
    const note = (await obRunUntil(
      run.vaultId,
      ({ app }) => {
        const leaf = app.workspace.getMostRecentLeaf();
        if (leaf?.view.getViewType() !== "markdown") return null;
        const view = leaf.view as {
          file?: { path: string };
          editor?: { focus(): void };
        };
        const inNote = () =>
          leaf.view.containerEl.contains(activeDocument.activeElement);
        if (!inNote()) view.editor?.focus();
        return inNote() ? (view.file?.path ?? null) : null;
      },
      undefined,
      {
        ready: (path) => path !== null,
        what: "the literature note of the paper, open and focused",
      },
    )) as string;
    cleanup.defer(() =>
      obRun(
        run.vaultId,
        ({ app }, path) => {
          for (const leaf of app.workspace.getLeavesOfType("markdown"))
            if ((leaf.view as { file?: { path: string } }).file?.path === path)
              leaf.detach();
        },
        note,
      ),
    );
    const escapeFrom = async (open: () => Promise<unknown>, what: string) => {
      await open();
      await obRunUntil(
        run.vaultId,
        () => activeDocument.querySelector(".menu") !== null,
        undefined,
        { what },
      );
      await walk.press(run.vaultId, "Escape");
      await obRunUntil(
        run.vaultId,
        () => activeDocument.querySelector(".menu") === null,
        undefined,
        { what: "the menu to close" },
      );
      return focused();
    };
    expect(
      await escapeFrom(
        () =>
          walk.rightClick(run.vaultId, {
            sel: `[data-search-paper="${noted}"] [data-search-title]`,
          }),
        "the menu of a right-click on the title",
      ),
    ).toMatchObject({ inView: true, title: noted });
    expect(
      await escapeFrom(async () => {
        await focusTitle(noted);
        await walk.press(run.vaultId, "Shift+F10");
      }, "the menu of Shift+F10 on the title"),
    ).toMatchObject({ inView: true, title: noted });
  }, 120_000);
});
