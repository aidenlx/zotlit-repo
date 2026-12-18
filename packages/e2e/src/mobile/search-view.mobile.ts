import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import * as m from "@zotlit/plugin-messages/messages.ts";
import {
  FakeZoteroApi,
  READ_ALL_ACCESS,
} from "@zotlit/web-library/fake-zotero-api";
import type { FakeZoteroServer } from "@zotlit/web-library/fake-zotero-api/server";
import { startFakeZoteroServer } from "@zotlit/web-library/fake-zotero-api/server";

import {
  adb,
  inObsidian,
  reverse,
  savedLogcat,
  screenshot,
  waitForDevice,
} from "./android.ts";

import { e2eResultsDir } from "#results-dir.ts";

const ZOTERO = { userID: 7_700_104, username: "e2e-search-view" } as const;
const ZOTERO_KEY = "e2e0000000000000000000s7";
const WORD = "dunegrass";
const NOTED = {
  item: "SVNTED22",
  pdf: "SVNPDF22",
  annotation: "SVNANN22",
  title: "Coastal erosion survey",
  text: "Waves carry the sand of the dunes away.",
  comment: `Compare with the ${WORD} plots of 2019.`,
};
const BARE = {
  item: "SVBARE22",
  title: "Glacier retreat survey",
  abstract: `The ${WORD} of the moraine slopes was counted each spring.`,
};
const NOTE_PATH = `${NOTED.title}.md`;
const SEARCH_VIEW = "zotlit-search";
const LIBRARY_VIEW = "zotlit-library";
const SETUP_MARKER = ".obsidian/plugins/zotlit/mobile-fixture-setup.json";
const ROW_MENU_OF_A_PDF = [
  "Open PDF",
  "Open PDF to the right",
  "Insert citation",
  "Copy citation key",
  "Show in Zotero",
];

const capture = (name: string) =>
  screenshot(join(e2eResultsDir(), `search-view-${name}.png`));

function libraryOf(api: FakeZoteroApi) {
  const added = "2026-12-01T10:00:00Z";
  const paper = (key: string, title: string, abstractNote = "") =>
    api.user.putItem({
      key,
      itemType: "journalArticle",
      title,
      abstractNote,
      creators: [
        { creatorType: "author", firstName: "Ada", lastName: "Reader" },
      ],
      date: "2021",
      tags: [],
      collections: [],
      relations: {},
      dateAdded: added,
      dateModified: added,
    });
  paper(NOTED.item, NOTED.title);
  paper(BARE.item, BARE.title, BARE.abstract);
  api.user.putItem({
    key: NOTED.pdf,
    itemType: "attachment",
    parentItem: NOTED.item,
    linkMode: "imported_file",
    title: "Full Text PDF",
    contentType: "application/pdf",
    charset: "",
    filename: "Coastal 2021.pdf",
    md5: null,
    mtime: null,
    tags: [],
    relations: {},
    dateAdded: added,
    dateModified: added,
  });
  api.user.putItem({
    key: NOTED.annotation,
    itemType: "annotation",
    parentItem: NOTED.pdf,
    annotationType: "highlight",
    annotationText: NOTED.text,
    annotationComment: NOTED.comment,
    annotationColor: "#ffd400",
    annotationPageLabel: "4",
    annotationSortIndex: "00003|000120|00200",
    annotationPosition: JSON.stringify({
      pageIndex: 3,
      rects: [[100, 200, 300, 212]],
    }),
    tags: [],
    relations: {},
    dateAdded: added,
    dateModified: added,
  });
}

const runCommand = (id: string) =>
  waitForDevice(
    () =>
      inObsidian(({ app }, { id }) => app.commands.executeCommandById(id), {
        id,
      }),
    { ready: (ran) => ran, what: `the command ${id} to run` },
  );

const searchView = () =>
  inObsidian(
    ({ app }, { type, clear }) => {
      const view = app.workspace
        .getLeavesOfType(type)
        .map((leaf) => leaf.view.containerEl)
        .find((el) => el.offsetParent !== null);
      const box = (el: Element) => {
        const { width, height } = el.getBoundingClientRect();
        return { width: Math.round(width), height: Math.round(height) };
      };
      const content = view?.querySelector<HTMLElement>(".cm-content");
      const field = content?.closest<HTMLElement>("[data-has-text]");
      return {
        papers: Array.from(
          view?.querySelectorAll<HTMLElement>("[data-search-paper]") ?? [],
          (paper) => ({
            key: paper.dataset.searchPaper ?? "",
            hits: Array.from(
              paper.querySelectorAll<HTMLElement>("[data-search-hit]"),
              (hit) => hit.dataset.searchHit ?? "",
            ),
          }),
        ),
        field: field ? box(field).height : null,
        fontSize: content ? getComputedStyle(content).fontSize : null,
        targets: Array.from(
          view?.querySelectorAll<HTMLElement>(
            `[data-search-hit], [data-search-title], [data-search-count], [data-search-kind], [data-search-more], [data-search-settings], [aria-label="${clear}"]`,
          ) ?? [],
          (target) => {
            const { left, top, width, height } = target.getBoundingClientRect();
            const x = left + Math.min(width / 2, 20);
            const middle = top + height / 2;
            const holds = (y: number) => {
              const hit = document.elementFromPoint(x, y);
              return hit !== null && (hit === target || target.contains(hit));
            };
            let up = 0;
            while (up < 40 && holds(middle - up - 1)) up++;
            let down = 0;
            while (down < 40 && holds(middle + down + 1)) down++;
            return {
              part:
                Object.keys(target.dataset)[0] ??
                target.getAttribute("aria-label"),
              height: holds(middle) ? up + down + 1 : null,
            };
          },
        ),
      };
    },
    { type: SEARCH_VIEW, clear: m.search_input_clear() },
  );

const pointOn = (selector: string, edge: number | null) =>
  inObsidian(
    (_context, { selector, edge }) => {
      const target = Array.from(
        document.querySelectorAll<HTMLElement>(selector),
      ).find((candidate) => candidate.offsetParent !== null);
      if (!target) throw new Error(`No ${selector} shows`);
      target.scrollIntoView({ block: "center" });
      const box = target.getBoundingClientRect();
      const x =
        box.left +
        (edge === null ? box.width / 2 : Math.min(box.width / 2, edge));
      const y = box.top + box.height / 2;
      const hit = document.elementFromPoint(x, y);
      return {
        x: Math.round(x * devicePixelRatio),
        y: Math.round(y * devicePixelRatio),
        cover:
          hit !== null && target.contains(hit)
            ? null
            : (hit?.outerHTML.slice(0, 120) ?? "no element"),
      };
    },
    { selector, edge },
  );

const uncovered = (selector: string, edge: number | null) =>
  waitForDevice(() => pointOn(selector, edge), {
    ready: ({ cover }) => cover === null,
    what: `${selector} to show with no element over it`,
  });

async function tapOn(selector: string) {
  const { x, y } = await uncovered(selector, null);
  await adb(["shell", "input", "tap", String(x), String(y)]);
  return { x, y };
}

const longPressOn = async (selector: string) => {
  const { x, y } = await uncovered(selector, 40);
  await adb([
    "shell",
    "input",
    "swipe",
    String(x),
    String(y),
    String(x),
    String(y),
    "800",
  ]);
};

const menuItems = () =>
  inObsidian(
    () =>
      (document.querySelector<HTMLElement>(".menu")?.innerText ?? "")
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== ""),
    undefined,
  );

const traceOpens = () =>
  inObsidian(() => {
    const lines: string[] = [];
    const info = console.info.bind(console);
    console.info = (...args: unknown[]) => {
      const format = String(args[0]);
      if (format.includes("attachment-open")) lines.push(format);
      info(...args);
    };
    Object.assign(window, { zotlitOpenTrace: lines });
  }, undefined);

const opens = () =>
  inObsidian(
    () =>
      ("zotlitOpenTrace" in window && Array.isArray(window.zotlitOpenTrace)
        ? (window.zotlitOpenTrace as string[])
        : []
      ).length,
    undefined,
  );

const shownNote = () =>
  inObsidian(
    ({ app }) => app.workspace.getActiveFile()?.path ?? null,
    undefined,
  );

const libraryCard = () =>
  inObsidian(
    ({ app }, { type }) =>
      app.workspace
        .getLeavesOfType(type)
        .map((leaf) => leaf.view.containerEl)
        .flatMap((view) =>
          Array.from(
            view.querySelectorAll<HTMLElement>("[data-library-card-title]"),
            (title) => title.textContent.trim(),
          ),
        )[0] ?? null,
    { type: LIBRARY_VIEW },
  );

describe("The Search View on Android", () => {
  let zotero: FakeZoteroServer;

  beforeAll(async () => {
    const api = new FakeZoteroApi(ZOTERO);
    api.addKey(ZOTERO_KEY, READ_ALL_ACCESS);
    libraryOf(api);
    zotero = await startFakeZoteroServer(api);
    await reverse(zotero.port);
  });

  afterAll(async () => {
    await inObsidian(
      async ({ app }, { types, note, marker }) => {
        for (const type of types) app.workspace.detachLeavesOfType(type);
        app.workspace.detachLeavesOfType("markdown");
        const created = app.vault.getFileByPath(note);
        if (created) await app.vault.delete(created);
        if (await app.vault.adapter.exists(marker))
          await app.vault.adapter.remove(marker);
      },
      {
        types: [SEARCH_VIEW, LIBRARY_VIEW],
        note: NOTE_PATH,
        marker: SETUP_MARKER,
      },
    );
    await zotero?.close();
  });

  it("finds the paper of a word of an annotation comment and the paper of a word of an abstract from keys typed on the phone, at the phone sizes, starts the open of the annotation from a tap on its hit, opens the note of a paper from a tap on its title, shows a paper with no note in the Library View, and shows the menu of a paper from a long press", async ({
    onTestFailed,
  }) => {
    onTestFailed(async () => {
      await capture("failure");
      await writeFile(join(e2eResultsDir(), "logcat.txt"), await savedLogcat());
    });

    await inObsidian(
      async ({ app }, { path, marker, note, noted }) => {
        await app.vault.create(
          note,
          `---\nzotero-key: ${noted}\n---\n\nMy reading of the survey.\n`,
        );
        await app.vault.adapter.write(path, JSON.stringify(marker));
        await app.plugins.disablePlugin("zotlit");
        await app.plugins.enablePlugin("zotlit");
      },
      {
        path: SETUP_MARKER,
        marker: { address: zotero.url, key: ZOTERO_KEY, reset: true },
        note: NOTE_PATH,
        noted: NOTED.item,
      },
    );

    await runCommand("zotlit:open-search-view");
    await tapOn('[role="searchbox"]');
    await adb(["shell", "input", "text", WORD]);
    const found = await waitForDevice(searchView, {
      ready: ({ papers }) =>
        [NOTED.item, BARE.item].every((key) =>
          papers.some((paper) => paper.key === key && paper.hits.length > 0),
        ),
      what: "the Search View to show the papers of the word once the online library is synced",
      timeoutMs: 180_000,
    });
    await inObsidian(() => {
      if (document.activeElement instanceof HTMLElement)
        document.activeElement.blur();
    }, undefined);
    await capture("rows");
    expect(found.papers).toEqual(
      expect.arrayContaining([
        { key: NOTED.item, hits: ["annotation"] },
        { key: BARE.item, hits: ["abstract"] },
      ]),
    );
    expect({ field: found.field, fontSize: found.fontSize }).toEqual({
      field: 44,
      fontSize: "16px",
    });
    expect(
      found.targets.filter(({ height }) => height !== null && height < 40),
      "each part that a finger taps in view is 40 px high or more",
    ).toEqual([]);

    await longPressOn(
      `[data-search-paper="${NOTED.item}"] [data-search-title]`,
    );
    const menu = await waitForDevice(menuItems, {
      ready: (items) => items.length > 0,
      what: "a long press on the title to show the menu of the paper",
    });
    await capture("paper-menu");
    expect(menu).toEqual(expect.arrayContaining(ROW_MENU_OF_A_PDF));
    await adb(["shell", "input", "keyevent", "KEYCODE_ESCAPE"]);
    await waitForDevice(menuItems, {
      ready: (items) => items.length === 0,
      what: "the menu of the paper to close",
    });

    await runCommand("zotlit:open-search-view");
    await tapOn(`[data-search-paper="${NOTED.item}"] [data-search-title]`);
    expect(
      await waitForDevice(shownNote, {
        ready: (path) => path === NOTE_PATH,
        what: "a tap on the title of a paper with a literature note to open the note",
      }),
    ).toBe(NOTE_PATH);

    await runCommand("zotlit:open-search-view");
    await tapOn(`[data-search-paper="${BARE.item}"] [data-search-title]`);
    expect(
      await waitForDevice(libraryCard, {
        ready: (title) => title === BARE.title,
        what: "a tap on the title of a paper with no literature note to show it in the Library View",
      }),
    ).toBe(BARE.title);
    await capture("no-note");

    await runCommand("zotlit:open-search-view");
    await traceOpens();
    const before = await opens();
    await tapOn(
      `[data-search-paper="${NOTED.item}"] [data-search-hit="annotation"]`,
    );
    await waitForDevice(opens, {
      ready: (count) => count > before,
      what: "a tap on the annotation hit to start the open of its PDF",
    });
  });
});
