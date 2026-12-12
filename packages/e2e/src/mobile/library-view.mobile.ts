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

const ZOTERO = { userID: 7_700_102, username: "e2e-browser" } as const;
const ZOTERO_KEY = "e2e0000000000000000000l5";
const NOTED = { item: "LVNTED22", title: "Coastal erosion survey" };
const BARE = { item: "LVBARE22", title: "Glacier retreat survey" };
const LONG = {
  item: "LVLONG22",
  pdf: "LVLPDF22",
  title:
    "Long-term monitoring of sediment transport, shoreline retreat and dune recovery along the eastern barrier islands after three successive storm seasons: a multi-method field survey",
};
const COLLECTION = { key: "LVCOLL22", name: "Field surveys" };
const NOTE_PATH = `${NOTED.title}.md`;
const LIBRARY_VIEW = "zotlit-library";
const SETUP_MARKER = ".obsidian/plugins/zotlit/mobile-fixture-setup.json";

const capture = (name: string) =>
  screenshot(join(e2eResultsDir(), `library-view-${name}.png`));

function libraryOf(api: FakeZoteroApi) {
  const added = "2026-12-01T10:00:00Z";
  api.user.putCollection({
    ...COLLECTION,
    parentCollection: false,
    relations: {},
  });
  for (const { item, title } of [NOTED, BARE, LONG])
    api.user.putItem({
      key: item,
      itemType: "journalArticle",
      title,
      creators: [
        { creatorType: "author", firstName: "Ada", lastName: "Reader" },
      ],
      date: "2021",
      tags: [],
      collections: [COLLECTION.key],
      relations: {},
      dateAdded: added,
      dateModified: added,
    });
  api.user.putItem({
    key: LONG.pdf,
    itemType: "attachment",
    parentItem: LONG.item,
    linkMode: "imported_file",
    title: "Full Text PDF",
    contentType: "application/pdf",
    charset: "",
    filename: "Long 2021.pdf",
    md5: null,
    mtime: null,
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

const libraryView = () =>
  inObsidian(
    ({ app }, { type }) => {
      const view = app.workspace
        .getLeavesOfType(type)
        .map((leaf) => leaf.view.containerEl)
        .find((el) => el.offsetParent !== null);
      const active = view?.ownerDocument.activeElement;
      const visible = (el: Element | null | undefined): el is HTMLElement =>
        el instanceof HTMLElement && el.offsetParent !== null;
      return {
        rows: Array.from(
          view?.querySelectorAll<HTMLElement>("[data-query-papers-row]") ?? [],
        )
          .filter(visible)
          .map((row) => ({
            item: row.getAttribute("data-query-papers-row"),
            selected: row.querySelector('[aria-current="true"]') !== null,
          })),
        card:
          [view?.querySelector("[data-library-card-title]")]
            .filter(visible)
            .map((title) => title.textContent.trim())[0] ?? null,
        typing:
          active instanceof HTMLInputElement && view?.contains(active) === true,
      };
    },
    { type: LIBRARY_VIEW },
  );

async function tap(selector: string, text: string) {
  const { x, y } = await inObsidian(
    (_context, { selector, text }) => {
      const target = Array.from(
        document.querySelectorAll<HTMLElement>(selector),
      ).find(
        (candidate) =>
          candidate.offsetParent !== null &&
          candidate.textContent.includes(text),
      );
      if (!target) throw new Error(`No ${selector} shows ${text}`);
      const box = target.getBoundingClientRect();
      return {
        x: Math.round((box.left + box.width / 2) * devicePixelRatio),
        y: Math.round((box.top + box.height / 2) * devicePixelRatio),
      };
    },
    { selector, text },
  );
  await adb(["shell", "input", "tap", String(x), String(y)]);
}

const shown = (item: string, title: string) =>
  waitForDevice(libraryView, {
    ready: ({ rows, card }) =>
      card === title && rows.some((row) => row.item === item && row.selected),
    what: `the Library View to select ${title} and show it in the Reading Card`,
  });

const cardActions = () =>
  inObsidian(() => {
    const card = document.querySelector<HTMLElement>("[data-library-card]");
    const navbar = document.querySelector<HTMLElement>(".mobile-navbar");
    const floor = Math.min(
      innerHeight,
      navbar && navbar.offsetParent !== null
        ? navbar.getBoundingClientRect().top
        : Infinity,
    );
    const look = (selector: string) => {
      const target = card?.querySelector<HTMLElement>(selector);
      if (!target || target.offsetParent === null) return null;
      const box = target.getBoundingClientRect();
      const hit = document.elementFromPoint(
        box.left + box.width / 2,
        box.top + box.height / 2,
      );
      return {
        width: Math.round(box.width),
        height: Math.round(box.height),
        inView: box.bottom <= floor && hit !== null && target.contains(hit),
      };
    };
    return {
      pdf: look('[data-library-card-action="pdf"]'),
      more: look('[data-library-card-action="more"]'),
      close: look("[data-library-card-close]"),
    };
  }, undefined);

const pdfMark = (item: string) =>
  inObsidian(
    (_context, { item }) => {
      const box = document
        .querySelector<HTMLElement>(
          `[data-query-papers-row="${item}"] [data-query-papers-open-pdf]`,
        )
        ?.getBoundingClientRect();
      return box
        ? { width: Math.round(box.width), height: Math.round(box.height) }
        : null;
    },
    { item },
  );

const treeToggle = () =>
  inObsidian(
    ({ app }, { type }) => {
      const view = app.workspace
        .getLeavesOfType(type)
        .map((leaf) => leaf.view.containerEl)
        .find((el) => el.offsetParent !== null);
      const toggle = view?.querySelector<HTMLElement>("[data-library-expand]");
      if (!toggle || toggle.offsetParent === null) return null;
      const style = getComputedStyle(toggle);
      return {
        height: style.height,
        width: style.width,
        touch: style.getPropertyValue("--touch-size-s").trim(),
      };
    },
    { type: LIBRARY_VIEW },
  );

const suggestions = () =>
  inObsidian(
    () =>
      Array.from(
        document.querySelectorAll<HTMLElement>(".prompt .suggestion-item"),
        (row) => row.textContent,
      ),
    undefined,
  );

async function chooseInSwitcher(query: string, title: string) {
  await runCommand("zotlit:note-quick-switcher");
  await inObsidian(
    (_context, { query }) => {
      const input = document.querySelector<HTMLInputElement>(
        ".prompt .prompt-input",
      );
      if (!input) throw new Error("The quick switcher has no search box");
      input.value = query;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    },
    { query },
  );
  await waitForDevice(suggestions, {
    ready: (rows) => rows.some((row) => row.includes(title)),
    what: `the quick switcher to list ${title} for "${query}"`,
    timeoutMs: 120_000,
  });
  await tap(".prompt .suggestion-item", title);
}

describe("The Library View and the quick switcher on Android", () => {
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
      async ({ app }, { type, note, marker }) => {
        app.workspace.detachLeavesOfType(type);
        app.workspace.detachLeavesOfType("markdown");
        const created = app.vault.getFileByPath(note);
        if (created) await app.vault.delete(created);
        if (await app.vault.adapter.exists(marker))
          await app.vault.adapter.remove(marker);
      },
      { type: LIBRARY_VIEW, note: NOTE_PATH, marker: SETUP_MARKER },
    );
    await zotero?.close();
  });

  it("opens the Library View with the keyboard closed and touch-size toggles in the Library tree, shows a tapped row in the Reading Card, shows the card again from a tap on a row after the card was closed, with Open PDF and the card's actions in view at 44 px or more for a long title, opens the PDF from a tap on the row's PDF mark, and from a quick switcher tap shows a paper with no Literature Note in the Library View and opens the note of a paper with one", async ({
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

    await runCommand("zotlit:open-library-view");
    const arrived = await waitForDevice(libraryView, {
      ready: ({ rows }) =>
        [NOTED, BARE].every(({ item }) =>
          rows.some((row) => row.item === item),
        ),
      what: "the Library View to list the papers of the online library",
      timeoutMs: 180_000,
    });
    await capture("arrived");
    expect(arrived.typing, "the search box has the focus").toBe(false);

    await waitForDevice(
      () =>
        inObsidian(() => {
          const shown = document.querySelectorAll<HTMLElement>(".notice");
          for (const notice of shown) notice.click();
          return shown.length;
        }, undefined),
      {
        ready: (shown) => shown === 0,
        what: "the notices of an earlier journey to close",
      },
    );
    await tap("[data-library-tree-toggle]", "");
    const toggle = await waitForDevice(treeToggle, {
      ready: (size) => size !== null,
      what: "the Library tree to show the details toggle of My Library",
    });
    await capture("tree");
    expect(toggle?.height, "the details toggle has the touch size").toBe(
      toggle?.touch,
    );
    await tap("[data-library-tree-toggle]", "");

    await tap("[data-query-papers-row]", NOTED.title);
    await shown(NOTED.item, NOTED.title);
    await capture("tapped-row");

    await tap("[data-library-card-close]", "");
    await waitForDevice(libraryView, {
      ready: ({ card }) => card === null,
      what: "the Reading Card to close",
    });
    await tap("[data-query-papers-row]", LONG.title.slice(0, 30));
    await shown(LONG.item, LONG.title);
    const actions = await cardActions();
    await capture("long-title");
    for (const action of [actions.pdf, actions.more, actions.close])
      expect(action).toMatchObject({ inView: true });
    for (const box of [
      actions.pdf,
      actions.more,
      actions.close,
      await pdfMark(LONG.item),
    ]) {
      expect(box?.width).toBeGreaterThanOrEqual(44);
      expect(box?.height).toBeGreaterThanOrEqual(44);
    }

    const theme = await inObsidian(
      ({ app }) => app.vault.getConfig("theme"),
      undefined,
    );
    const native = await inObsidian(() => [innerWidth, innerHeight], undefined);
    const density =
      Math.max(
        ...(await adb(["shell", "wm", "density"]))
          .split("\n")
          .map((line) => Number(line.split(":")[1]))
          .filter((dpi) => Number.isFinite(dpi)),
      ) / 160;
    try {
      for (const [width, height] of [
        [360, 800],
        [320, 568],
      ] as const) {
        await adb([
          "shell",
          "wm",
          "size",
          `${Math.round(width * density)}x${Math.round(height * density)}`,
        ]);
        await waitForDevice(() => inObsidian(() => innerWidth, undefined), {
          ready: (shown) => Math.abs(shown - width) <= 1,
          what: `the WebView to be ${width} CSS px wide`,
        });
        const small = await waitForDevice(cardActions, {
          ready: ({ pdf }) => pdf !== null,
          what: `the Reading Card to show Open PDF at ${width} CSS px`,
        });
        for (const look of ["moonstone", "obsidian"] as const) {
          await inObsidian(({ app }, { look }) => app.changeTheme(look), {
            look,
          });
          await waitForDevice(
            () =>
              inObsidian(
                () => document.body.classList.contains("theme-dark"),
                undefined,
              ),
            {
              ready: (dark) => dark === (look === "obsidian"),
              what: `the ${look} theme to show`,
            },
          );
          await capture(`long-title-${width}-${look}`);
        }
        for (const action of [small.pdf, small.more, small.close])
          expect(action, `at ${width}x${height}`).toMatchObject({
            inView: true,
          });
      }
    } finally {
      await adb(["shell", "wm", "size", "reset"]);
      await waitForDevice(
        () => inObsidian(() => [innerWidth, innerHeight], undefined),
        {
          ready: ([width, height]) =>
            width === native[0] && height === native[1],
          what: "the WebView to come back to its own size",
        },
      );
      await inObsidian(({ app }, { theme }) => app.changeTheme(theme), {
        theme,
      });
    }

    await tap(
      `[data-query-papers-row="${LONG.item}"] [data-query-papers-open-pdf]`,
      "",
    );
    await waitForDevice(
      () =>
        inObsidian(
          ({ app }, { item }) => ({
            notices: Array.from(
              document.querySelectorAll<HTMLElement>(".notice"),
              (notice) => notice.textContent.trim(),
            ),
            tabs: app.workspace.getLeavesOfType("zotlit-pdf-source").length,
            mark:
              document
                .querySelector(
                  `[data-query-papers-row="${item}"] [data-query-papers-device]`,
                )
                ?.getAttribute("data-query-papers-device") ?? null,
          }),
          { item: LONG.item },
        ),
      {
        ready: ({ notices: shown, tabs, mark }) =>
          tabs > 0 ||
          mark === "opening" ||
          shown.some((notice) =>
            notice.includes(m.notice_open_mobile_signed_out()),
          ),
        what: "a tap on the PDF mark to start the open of the PDF",
      },
    );
    await capture("pdf-mark");
    await inObsidian(() => {
      for (const notice of document.querySelectorAll<HTMLElement>(".notice"))
        notice.click();
    }, undefined);

    await chooseInSwitcher("glacier", BARE.title);
    await shown(BARE.item, BARE.title);
    await capture("switcher-no-note");

    await chooseInSwitcher("coastal", NOTED.title);
    const opened = await waitForDevice(
      () =>
        inObsidian(
          ({ app }) => app.workspace.getActiveFile()?.path ?? null,
          undefined,
        ),
      {
        ready: (path) => path === NOTE_PATH,
        what: `the quick switcher to open ${NOTE_PATH}`,
      },
    );
    expect(opened).toBe(NOTE_PATH);
    await capture("switcher-note");
  });
});
