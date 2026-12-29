import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AttachmentKey } from "@zotlit/cloud-contract";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { formatAnchorSubpath } from "@zotlit/shared/anchor-link";
import {
  FakeZoteroApi,
  READ_ALL_ACCESS,
} from "@zotlit/web-library/fake-zotero-api";
import type { FakeZoteroServer } from "@zotlit/web-library/fake-zotero-api/server";
import { startFakeZoteroServer } from "@zotlit/web-library/fake-zotero-api/server";

import {
  adb,
  inObsidian,
  openMenu,
  reverse,
  savedLogcat,
  screencap,
  screenshot,
  waitForDevice,
} from "./android.ts";
import type { OnlineLibrary } from "./online-library.ts";
import {
  ABSENT,
  HELD,
  noticeShows,
  openPdfFromCard,
  prepareOnlineLibraryVault,
  restartObsidian,
  SECOND,
  showLibraryRow,
  signInFromSignedOutNotice,
  startOnlineLibrary,
  ZOTERO as READER,
} from "./online-library.ts";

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

/** Obsidian 1.16 slides a sidebar in as a native view, and its page reports the final place from the start. Only the screen shows the slide. */
async function openSearchView() {
  const closed = await inObsidian(
    ({ app }) => app.workspace.rightSplit.collapsed,
    undefined,
  );
  const before = await screencap();
  await runCommand("zotlit:open-search-view");
  if (!closed) return;
  let last = before;
  await waitForDevice(
    async () => {
      const shot = await screencap();
      const rests = !shot.equals(before) && shot.equals(last);
      last = shot;
      return rests;
    },
    { ready: (rests) => rests, what: "the Search View to slide in" },
  );
}

const searchPapers = () =>
  inObsidian(
    ({ app }, { type }) =>
      Array.from(
        app.workspace
          .getLeavesOfType(type)
          .map((leaf) => leaf.view.containerEl)
          .find((el) => el.offsetParent !== null)
          ?.querySelectorAll<HTMLElement>("[data-search-paper]") ?? [],
        (paper) => ({
          key: paper.dataset.searchPaper ?? "",
          hits: Array.from(
            paper.querySelectorAll<HTMLElement>("[data-search-hit]"),
            (hit) => hit.dataset.searchHit ?? "",
          ),
        }),
      ),
    { type: SEARCH_VIEW },
  );

const pointOn = (selector: string, edge: number | null) =>
  inObsidian(
    ({ all }, { selector, edge }) => {
      const target = all(selector).find(
        (candidate) => candidate.offsetParent !== null,
      );
      if (!target) throw new Error(`No ${selector} shows`);
      const box = target.getBoundingClientRect();
      const x =
        box.left +
        (edge === null ? box.width / 2 : Math.min(box.width / 2, edge));
      const y = box.top + box.height / 2;
      const hit = target.ownerDocument.elementFromPoint(x, y);
      const shows = hit !== null && target.contains(hit);
      if (!shows) target.scrollIntoView({ block: "center" });
      return {
        x: Math.round(x * devicePixelRatio),
        y: Math.round(y * devicePixelRatio),
        cover: shows ? null : (hit?.outerHTML.slice(0, 120) ?? "no element"),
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

const popupAboveKeyboard = () =>
  inObsidian(({ all }) => {
    const popup = all("[data-search-completion]")[0];
    if (!popup) return false;
    const page = popup.ownerDocument;
    const keyboard = Number.parseFloat(
      page.win
        .getComputedStyle(page.documentElement)
        .getPropertyValue("--keyboard-height"),
    );
    const { bottom } = popup.getBoundingClientRect();
    return keyboard > 0 && bottom <= page.win.innerHeight - keyboard;
  }, undefined);

const downloadLineInSight = () =>
  inObsidian(({ all }) => {
    const line = all("[data-search-view] [data-search-downloading]")[0];
    if (!line?.ownerDocument.activeElement?.matches("[data-search-field]"))
      return false;
    const { left, top, width, height } = line.getBoundingClientRect();
    return line.contains(
      line.ownerDocument.elementFromPoint(left + width / 2, top + height / 2),
    );
  }, undefined);

async function tapOnRested(selector: string) {
  let last = "";
  await waitForDevice(
    async () => {
      const at = JSON.stringify(await pointOn(selector, null));
      const rests = at === last;
      last = at;
      return rests;
    },
    { ready: (rests) => rests, what: `${selector} to rest` },
  );
  await tapOn(selector);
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

/** True while the menu of the paper is open: Obsidian marks the row that a menu belongs to. */
const paperMenuOpen = async () =>
  (await openMenu()) !== null &&
  (await inObsidian(
    ({ all }, { key }) =>
      all(`[data-search-paper="${key}"] .has-active-menu`).length > 0,
    { key: NOTED.item },
  ));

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

const fieldText = () =>
  inObsidian(
    ({ all }) => all("[data-search-field]")[0]?.textContent.trim() ?? null,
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

const PAGE_WORDS = "random seed";
const PAGE_INDEX = 2;
const PAGE_HIT = {
  library: { type: "user", id: READER.userID },
  key: AttachmentKey.make(SECOND.pdf),
  page_label: "3",
  pdf_page: PAGE_INDEX + 1,
  link: formatAnchorSubpath({
    exact: "means that the random seed should be",
    prefix: "that involve random numbers, this ",
    suffix: " recorded. This allows results",
    hint: { kind: "pdf", pageIndex: PAGE_INDEX },
  }),
  snippet: "…this means that the random seed should be recorded",
  ranges: [[21, 32]],
  unlisted: 0,
} as const;
const NO_FILE_HIT = {
  ...PAGE_HIT,
  key: AttachmentKey.make(ABSENT.pdf),
  page_label: "11",
  pdf_page: 5,
} as const;

const markedHits = () =>
  inObsidian(
    ({ all }) =>
      all("[data-search-paper]")
        .filter((paper) => paper.querySelector("[data-search-without-file]"))
        .map((paper) => paper.dataset.searchPaper),
    undefined,
  );

const passage = () =>
  inObsidian(({ all }) => {
    const [dialog] = all("[data-zotlit-passage]");
    const text = dialog?.querySelector("[data-passage-text]");
    return text
      ? {
          text: text.textContent,
          marked: Array.from(
            text.querySelectorAll("mark"),
            (mark) => mark.textContent,
          ),
        }
      : null;
  }, undefined);

const lineOfFoundWords = () =>
  inObsidian(({ all }) => {
    const [mark] = all('[data-zpr-highlight="term"]').filter(
      (candidate) => candidate.offsetParent !== null,
    );
    const page = mark?.closest(".page");
    if (!mark || !page) return null;
    const { left, right, top, bottom } = mark.getBoundingClientRect();
    return Array.from(page.querySelectorAll(".textLayer span"))
      .filter((span) => {
        const box = span.getBoundingClientRect();
        const middle = (box.top + box.bottom) / 2;
        return (
          middle > top &&
          middle < bottom &&
          box.left < right &&
          box.right > left
        );
      })
      .map((span) => span.textContent)
      .join(" ");
  }, undefined);

const footer = () =>
  inObsidian(
    ({ all }) => all("[data-search-footer]")[0]?.textContent.trim() ?? null,
    undefined,
  );

const typeInField = async (text: string) => {
  await tapOn("[data-search-field]");
  await adb([
    "shell",
    `input keycombination KEYCODE_CTRL_LEFT KEYCODE_A; input text ${text.replaceAll(" ", "%s")}`,
  ]);
};

describe("The PDF pages of the Search View on Android", () => {
  let online: OnlineLibrary;

  beforeAll(async () => {
    online = await startOnlineLibrary();
    online.cloud.setLibrary(online.accountId, {
      userId: READER.userID,
      version: 1,
      items: 1,
      initialCopy: "ready",
      searchPdfTexts: (search) =>
        search === PAGE_WORDS ? [PAGE_HIT, NO_FILE_HIT] : [],
    });
  });

  afterAll(async () => {
    await online?.close();
  });

  it("finds words that only a PDF has, shows the passage of the PDF that is only on a computer, opens the other PDF at the marked words from a tap, and with no network keeps the papers and says that the PDFs need a connection", async ({
    onTestFailed,
  }) => {
    onTestFailed(async () => {
      await capture("pdf-pages-failure");
      await writeFile(join(e2eResultsDir(), "logcat.txt"), await savedLogcat());
    });
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(await prepareOnlineLibraryVault(online));
    await showLibraryRow(HELD.item);
    await openPdfFromCard(HELD.item);
    await noticeShows(
      m.notice_open_mobile_signed_out(),
      "the signed-out notice after Open PDF",
    );
    await signInFromSignedOutNotice(online.cloud);

    await openSearchView();
    await typeInField(PAGE_WORDS);
    await waitForDevice(searchPapers, {
      ready: (papers) =>
        isDeepStrictEqual(papers, [
          { key: SECOND.item, hits: ["page"] },
          { key: ABSENT.item, hits: ["page"] },
        ]),
      what: "the Search View to show only the papers whose PDFs have the words",
      timeoutMs: 60_000,
    });
    expect(await markedHits()).toEqual([ABSENT.item]);
    await capture("pdf-pages");
    await tapOnRested(
      `[data-search-paper="${ABSENT.item}"] [data-search-hit="page"]`,
    );
    expect(
      await waitForDevice(passage, {
        ready: (shown) => shown !== null,
        what: "a tap on the hit with no file to show its passage",
      }),
    ).toEqual({ text: PAGE_HIT.snippet, marked: [PAGE_WORDS] });
    await capture("pdf-pages-without-file");
    await tapOnRested("[data-zotlit-passage] .modal-header-button");
    await waitForDevice(passage, {
      ready: (shown) => shown === null,
      what: "the passage to close",
    });
    await tapOn(
      `[data-search-paper="${SECOND.item}"] [data-search-hit="page"]`,
    );
    const line = await waitForDevice(lineOfFoundWords, {
      ready: (text) => text !== null,
      what: "the ZotLit Reader to mark the words of the hit",
      timeoutMs: 60_000,
    });
    await capture("pdf-passage");
    expect(line).toContain(PAGE_WORDS);

    await online.setNetwork(false);
    try {
      await restartObsidian();
      await showLibraryRow(SECOND.item);
      await openSearchView();
      await typeInField("paper");
      await waitForDevice(footer, {
        ready: (text) => text === m.search_view_phone_pdfs_offline(),
        what: "one line to say that the PDFs need a connection",
      });
      const kept = await searchPapers();
      await capture("pdf-pages-offline");
      expect(kept.map(({ key }) => key)).toContain(SECOND.item);
    } finally {
      await online.setNetwork(true);
    }
  });
});

describe("The Search View on Android", () => {
  const api = new FakeZoteroApi(ZOTERO);
  let zotero: FakeZoteroServer;

  beforeAll(async () => {
    api.addKey(ZOTERO_KEY, READ_ALL_ACCESS);
    libraryOf(api);
    zotero = await startFakeZoteroServer(api);
    await reverse(zotero.port);
  });

  afterAll(async () => {
    await zotero?.close();
  });

  it("says that the library downloads while the first download runs, finds the paper of a word of an annotation comment and the paper of a word of an abstract from keys typed on the phone, starts the open of the annotation from a tap on its hit, opens the note of a paper from a tap on its title, shows a paper with no note in the Library View, and opens the menu of a paper from a long press", async ({
    onTestFailed,
    onTestFinished,
  }) => {
    onTestFailed(async () => {
      await capture("failure");
      await writeFile(join(e2eResultsDir(), "logcat.txt"), await savedLogcat());
    });

    const release = api.hold(({ path }) => path.endsWith("/items"));
    onTestFinished(release);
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

    const { width, height } = await inObsidian(
      () => ({
        width: innerWidth * devicePixelRatio,
        height: innerHeight * devicePixelRatio,
      }),
      undefined,
    );
    await adb([
      "shell",
      "wm",
      "size",
      `${Math.round(height)}x${Math.round(width)}`,
    ]);
    await openSearchView();
    await tapOn("[data-search-field]");
    await waitForDevice(downloadLineInSight, {
      ready: (inSight) => inSight,
      what: "the line of the download to be in sight under the empty field with the focus",
      timeoutMs: 60_000,
    });
    await capture("first-download-empty");
    await adb(["shell", "input", "text", WORD]);
    await waitForDevice(
      () =>
        inObsidian(
          ({ all }) =>
            all("[data-search-view] [data-search-downloading]").length > 0,
          undefined,
        ),
      {
        ready: (says) => says,
        what: "the Search View to say that the library downloads",
        timeoutMs: 60_000,
      },
    );
    await capture("first-download");
    await adb([
      "shell",
      "input keycombination KEYCODE_CTRL_LEFT KEYCODE_A; input text co",
    ]);
    await capture("turned");
    await waitForDevice(popupAboveKeyboard, {
      ready: (above) => above,
      what: "the popup of a turned phone to end above the keyboard",
    });
    await tapOnRested('[data-search-completion] [role="option"]:nth-child(2)');
    await waitForDevice(fieldText, {
      ready: (text) => text === "color:",
      what: "a tap on the second key of the popup, above the keyboard of a turned phone, to put it in the field",
    });
    release();
    await adb(["shell", "wm", "size", "reset"]);

    await openSearchView();
    await tapOn("[data-search-field]");
    await adb([
      "shell",
      `input keycombination KEYCODE_CTRL_LEFT KEYCODE_A; input text ${WORD}`,
    ]);
    const found = await waitForDevice(searchPapers, {
      ready: (papers) =>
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
    expect(found).toEqual(
      expect.arrayContaining([
        { key: NOTED.item, hits: ["annotation"] },
        { key: BARE.item, hits: ["abstract"] },
      ]),
    );

    await longPressOn(
      `[data-search-paper="${NOTED.item}"] [data-search-title]`,
    );
    await waitForDevice(paperMenuOpen, {
      ready: (open) => open,
      what: "a long press on the title to open the menu of the paper",
    });
    await capture("paper-menu");
    await adb(["shell", "input", "keyevent", "KEYCODE_BACK"]);
    await waitForDevice(paperMenuOpen, {
      ready: (open) => !open,
      what: "the menu of the paper to close",
    });

    await openSearchView();
    await tapOn(`[data-search-paper="${NOTED.item}"] [data-search-title]`);
    expect(
      await waitForDevice(shownNote, {
        ready: (path) => path === NOTE_PATH,
        what: "a tap on the title of a paper with a literature note to open the note",
      }),
    ).toBe(NOTE_PATH);

    await openSearchView();
    await tapOn(`[data-search-paper="${BARE.item}"] [data-search-title]`);
    expect(
      await waitForDevice(libraryCard, {
        ready: (title) => title === BARE.title,
        what: "a tap on the title of a paper with no literature note to show it in the Library View",
      }),
    ).toBe(BARE.title);
    await capture("no-note");

    await openSearchView();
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
