import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  FakeZoteroApi,
  READ_ALL_ACCESS,
} from "@zotlit/web-library/fake-zotero-api";
import type { FakeZoteroServer } from "@zotlit/web-library/fake-zotero-api/server";
import { startFakeZoteroServer } from "@zotlit/web-library/fake-zotero-api/server";

import {
  adb,
  inObsidian,
  savedLogcat,
  screenshot,
  waitForDevice,
} from "./android.ts";

import { e2eResultsDir } from "#results-dir.ts";

const ZOTERO = { userID: 7_700_102, username: "e2e-browser" } as const;
const ZOTERO_KEY = "e2e0000000000000000000l5";
const NOTED = { item: "LVNTED22", title: "Coastal erosion survey" };
const BARE = { item: "LVBARE22", title: "Glacier retreat survey" };
const COLLECTION = { key: "LVCOLL22", name: "Field surveys" };
const NOTE_PATH = `${NOTED.title}.md`;
const LIBRARY_VIEW = "zotlit-library";

const capture = (name: string) =>
  screenshot(join(e2eResultsDir(), `library-view-${name}.png`));

function libraryOf(api: FakeZoteroApi) {
  const added = "2026-12-01T10:00:00Z";
  api.user.putCollection({
    ...COLLECTION,
    parentCollection: false,
    relations: {},
  });
  for (const { item, title } of [NOTED, BARE])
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
}

const runCommand = (id: string) =>
  waitForDevice(
    () =>
      inObsidian(({ app }, { id }) => app.commands.executeCommandById(id), {
        id,
      }),
    { ready: (ran) => ran, what: `the command ${id} to run` },
  );

/** What the researcher sees in the Library View. */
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

/** Taps the screen at the middle of the element that `selector` finds with `text`. */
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

/** The size of the details toggle of the first expandable row of the Library tree, and the touch size of the theme. */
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

/** Types `query` in the quick switcher and taps the result `title`. */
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
    await adb(["reverse", `tcp:${zotero.port}`, `tcp:${zotero.port}`]);
  });

  afterAll(async () => {
    await inObsidian(
      ({ app }, { type }) => {
        app.workspace.detachLeavesOfType(type);
        app.workspace.detachLeavesOfType("markdown");
      },
      { type: LIBRARY_VIEW },
    );
    await zotero?.close();
  });

  it("opens the Library View with the keyboard closed and touch-size toggles in the Library tree, shows a tapped row in the Reading Card, and from a quick switcher tap shows a paper with no Literature Note in the Library View and opens the note of a paper with one", async ({
    onTestFailed,
  }) => {
    onTestFailed(async () => {
      await capture("failure");
      await writeFile(join(e2eResultsDir(), "logcat.txt"), await savedLogcat());
    });

    await inObsidian(
      async ({ app }, { marker, note, noted }) => {
        await app.vault.create(
          note,
          `---\nzotero-key: ${noted}\n---\n\nMy reading of the survey.\n`,
        );
        await app.vault.adapter.write(
          ".obsidian/plugins/zotlit/mobile-fixture-setup.json",
          JSON.stringify(marker),
        );
        await app.plugins.disablePlugin("zotlit");
        await app.plugins.enablePlugin("zotlit");
      },
      {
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
