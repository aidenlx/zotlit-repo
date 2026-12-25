import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  FakeZoteroApi,
  READ_ALL_ACCESS,
} from "@zotlit/web-library/fake-zotero-api";
import { seedLibrary } from "@zotlit/web-library/fake-zotero-api/seed";
import type { FakeZoteroServer } from "@zotlit/web-library/fake-zotero-api/server";
import { startFakeZoteroServer } from "@zotlit/web-library/fake-zotero-api/server";

import {
  adb,
  inObsidian,
  nativeElement,
  reverse,
  savedLogcat,
  screenshot,
  tapElement,
  waitForDevice,
} from "./android.ts";

import { e2eResultsDir } from "#results-dir.ts";

const ZOTERO = { userID: 7_700_103, username: "e2e-query-block" } as const;
const ZOTERO_KEY = "e2e0000000000000000000q6";
const PAPERS = 9237;
const NOTE = "Query Block on a phone.md";
const EXPORT = "Papers.csv";
const SETUP_MARKER = ".obsidian/plugins/zotlit/mobile-fixture-setup.json";
const block = (lines: readonly string[]) =>
  ["```zotquery", ...lines, "```", ""].join("\n");
const TABLE = ["  - type: table", "    name: Papers", "    from: items"];
const FIRST_FIFTY = block(["views:", ...TABLE, "    limit: 50"]);
const WHOLE_LIBRARY = block(["views:", ...TABLE]);
/** Text above a block puts its search field at the height of the keyboard. */
const READING_NOTES = "A line of my reading notes.\n\n".repeat(6);
const SEARCHED = (search: string) =>
  block([
    "views:",
    ...TABLE,
    `    search: ${search}`,
    "    order:",
    "      - title",
    "      - matches",
    "      - matchCount",
  ]);
const MISTYPED = block([
  'filter: title.contains("Seeded study 12 ")',
  "views:",
  ...TABLE,
]);

const capture = (name: string) =>
  screenshot(join(e2eResultsDir(), `query-block-${name}.png`));

const blockState = () =>
  inObsidian(() => {
    const shown = (el: Element): el is HTMLElement =>
      el instanceof HTMLElement && el.offsetParent !== null;
    const all = (selector: string) =>
      Array.from(document.querySelectorAll(selector)).filter(shown);
    const count = all("[data-query-count]")[0];
    const box = all(".zt-table-scroller")[0]?.getBoundingClientRect();
    return {
      matched: count?.dataset.queryMatched ?? null,
      count: count?.textContent ?? null,
      rows: all("[data-query-table-row]").length,
      problems: all("[data-query-problems]").map((el) => el.textContent),
      failure: all("[data-query-diagnostic]").map((el) => el.textContent),
      firstRows: all("[data-query-first-rows]").map((el) => el.textContent),
      marks: all("[data-query-table-row]").map((row) =>
        Array.from(row.querySelectorAll("[data-query-matches] mark")).map(
          (mark) => mark.textContent,
        ),
      ),
      textWarnings: all("[data-query-text-warning]").map((el) => ({
        text: el.textContent,
        bottom: el.getBoundingClientRect().bottom,
      })),
      tableTop: box?.top ?? null,
      columns: all("th[data-query-column]").map((th) => {
        const { left, width } = th.getBoundingClientRect();
        return { path: th.dataset.queryColumn ?? "", left, width };
      }),
      box: box ? { left: box.left, right: box.right, width: box.width } : null,
    };
  }, undefined);

const showNote = (text: string) =>
  inObsidian(
    async ({ app }, { path, text }) => {
      const file = app.vault.getFileByPath(path);
      if (file) await app.vault.modify(file, text);
      else await app.vault.create(path, text);
      const leaf = app.workspace.getLeaf(false);
      await leaf.setViewState({
        type: "markdown",
        state: { file: path, mode: "preview" },
        active: true,
      });
    },
    { path: NOTE, text },
  );

async function tapOn(selector: string): Promise<void> {
  const { x, y } = await inObsidian(
    (_, { selector }) => {
      const target = Array.from(
        document.querySelectorAll<HTMLElement>(selector),
      ).find((el) => el.offsetParent !== null);
      if (!target) throw new Error(`No ${selector} shows`);
      const { left, top, width, height } = target.getBoundingClientRect();
      return {
        x: Math.round((left + width / 2) * devicePixelRatio),
        y: Math.round((top + height / 2) * devicePixelRatio),
      };
    },
    { selector },
  );
  await adb(["shell", "input", "tap", String(x), String(y)]);
}

const filterOpen = () =>
  inObsidian(
    () => document.querySelector('[data-query-popover="filter"]') !== null,
    undefined,
  );

/** What a person sees while the keyboard is open: is the whole field on the screen, and how many rows are. */
const aboveKeyboard = () =>
  inObsidian(() => {
    const keyboard = Number.parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue(
        "--keyboard-height",
      ),
    );
    const seen = (el: Element) => {
      const { left, top, bottom } = el.getBoundingClientRect();
      const hit = document.elementFromPoint(left + 40, (top + bottom) / 2);
      return (
        top >= 0 &&
        bottom <= window.innerHeight - keyboard &&
        hit !== null &&
        el.contains(hit)
      );
    };
    const count = (selector: string) =>
      Array.from(document.querySelectorAll(selector)).filter(seen).length;
    return {
      open: keyboard > 0,
      field: count("[data-query-search] [data-search-field]") > 0,
      rows: count("[data-query-table-row]"),
    };
  }, undefined);

const looks = async (name: string) => {
  for (const look of ["moonstone", "obsidian"] as const) {
    await inObsidian(({ app }, { look }) => app.changeTheme(look), { look });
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
    await inObsidian(
      () =>
        new Promise((painted) =>
          requestAnimationFrame(() => requestAnimationFrame(painted)),
        ),
      undefined,
    );
    await delay(1000);
    await capture(`${name}-${look === "obsidian" ? "dark" : "light"}`);
  }
};

describe("A Query Block on Android", () => {
  let zotero: FakeZoteroServer;
  let theme: "moonstone" | "obsidian" | "system";
  let density: number;

  beforeAll(async () => {
    const api = new FakeZoteroApi(ZOTERO);
    api.addKey(ZOTERO_KEY, READ_ALL_ACCESS);
    seedLibrary(api.user, { items: PAPERS });
    zotero = await startFakeZoteroServer(api);
    await reverse(zotero.port);
    theme = await inObsidian(
      ({ app }) => app.vault.getConfig("theme"),
      undefined,
    );
    density =
      Math.max(
        ...(await adb(["shell", "wm", "density"]))
          .split("\n")
          .map((line) => Number(line.split(":")[1]))
          .filter((dpi) => Number.isFinite(dpi)),
      ) / 160;
    await inObsidian(
      async ({ app }, { path, marker }) => {
        await app.vault.adapter.write(path, JSON.stringify(marker));
        await app.plugins.disablePlugin("zotlit");
        await app.plugins.enablePlugin("zotlit");
      },
      {
        path: SETUP_MARKER,
        marker: { address: zotero.url, key: ZOTERO_KEY, reset: true },
      },
    );
  });

  afterAll(async () => {
    await adb(["shell", "wm", "size", "reset"]);
    await inObsidian(
      async ({ app }, { note, marker, theme, exported }) => {
        app.changeTheme(theme);
        app.workspace.detachLeavesOfType("markdown");
        for (const path of [note, exported]) {
          const created = app.vault.getFileByPath(path);
          if (created) await app.vault.delete(created);
        }
        if (await app.vault.adapter.exists(marker))
          await app.vault.adapter.remove(marker);
      },
      { note: NOTE, marker: SETUP_MARKER, theme, exported: EXPORT },
    );
    await zotero?.close();
  });

  const failed = (name: string) => async () => {
    await capture(`${name}-failure`);
    await writeFile(
      join(e2eResultsDir(), `query-block-${name}-logcat.txt`),
      await savedLogcat(),
    );
  };

  it("shows the Title column beside a narrow Item Type column at 360 and 412 CSS px", async ({
    onTestFailed,
  }) => {
    onTestFailed(failed("columns"));
    await showNote(FIRST_FIFTY);
    await waitForDevice(blockState, {
      ready: ({ matched, rows }) => matched === String(PAPERS) && rows > 0,
      what: "the block to list the first 50 papers of the online library",
      timeoutMs: 600_000,
    });
    for (const width of [360, 412]) {
      await adb([
        "shell",
        "wm",
        "size",
        `${Math.round(width * density)}x${Math.round(800 * density)}`,
      ]);
      const state = await waitForDevice(blockState, {
        ready: ({ box, columns }) =>
          box !== null &&
          box.right <= width + 1 &&
          columns.some(({ path }) => path === "title"),
        what: `the table to fit a ${width} CSS px screen`,
      });
      await looks(`columns-${width}`);
      const box = state.box!;
      const [first] = state.columns;
      const title = state.columns.find(({ path }) => path === "title")!;
      expect(first?.path, "the default order starts with Item Type").toBe(
        "itemType",
      );
      expect(
        first!.width,
        `Item Type takes at most 40 % of the table at ${width} CSS px`,
      ).toBeLessThanOrEqual(box.width * 0.4 + 1);
      expect(
        box.right - title.left,
        `at least 120 px of the Title column shows at ${width} CSS px`,
      ).toBeGreaterThanOrEqual(120);
      expect(title.width).toBeGreaterThan(first!.width);
    }
    await adb(["shell", "wm", "size", "reset"]);
  }, 900_000);

  it("shows the first rows of a block over the whole library of 9,237 papers, with the count and how to narrow it", async ({
    onTestFailed,
  }) => {
    onTestFailed(failed("whole-library"));
    await showNote(WHOLE_LIBRARY);
    const state = await waitForDevice(blockState, {
      ready: ({ rows, failure, firstRows }) =>
        failure.length > 0 || (rows > 0 && firstRows.length > 0),
      what: "the block over the whole library to show rows or a failure",
      timeoutMs: 120_000,
    });
    await looks("whole-library");
    expect(state.failure).toEqual([]);
    expect(state.matched).toBe(String(PAPERS));
    expect(state.rows).toBeGreaterThan(0);
    expect(state.firstRows[0]).toContain("Add a filter or a limit");
  }, 300_000);

  it("exports every paper of the block over the whole library as CSV, not only the first rows", async ({
    onTestFailed,
  }) => {
    onTestFailed(failed("export"));
    await showNote(WHOLE_LIBRARY);
    await waitForDevice(blockState, {
      ready: ({ rows, firstRows }) => rows > 0 && firstRows.length > 0,
      what: "the block over the whole library to show its first rows",
      timeoutMs: 120_000,
    });
    await inObsidian(async () => {
      const shown = (selector: string) =>
        Array.from(document.querySelectorAll<HTMLElement>(selector)).find(
          (el) => el.offsetParent !== null,
        );
      shown("[data-query-results]")?.click();
      await new Promise((opened) => requestAnimationFrame(opened));
      shown("[data-query-export]")?.click();
    }, undefined);
    const lines = await waitForDevice(
      () =>
        inObsidian(
          async ({ app }, { path }) => {
            if (!(await app.vault.adapter.exists(path))) return null;
            const text = await app.vault.adapter.read(path);
            return text.split(/\r?\n/).filter((line) => line !== "").length;
          },
          { path: EXPORT },
        ),
      {
        ready: (lines) => lines !== null,
        what: "the CSV export of the whole library in the vault",
        timeoutMs: 120_000,
      },
    );
    expect(lines, "a header line and one line for each paper").toBe(PAPERS + 1);
  }, 300_000);

  it("shows the rows of a block with a mistyped key, and names the key it means above them", async ({
    onTestFailed,
  }) => {
    onTestFailed(failed("mistyped"));
    await showNote(MISTYPED);
    const state = await waitForDevice(blockState, {
      ready: ({ failure, rows, textWarnings }) =>
        failure.length > 0 || (rows > 0 && textWarnings.length > 0),
      what: "the block with a mistyped key to show its rows and the warning",
      timeoutMs: 120_000,
    });
    await looks("mistyped");
    expect(state.failure).toEqual([]);
    expect(state.problems).toEqual([]);
    expect(state.rows).toBeGreaterThan(0);
    expect(state.textWarnings.map(({ text }) => text)).toEqual([
      'ZotLit ignores the key "filter". Did you mean "filters"?',
    ]);
    expect(state.textWarnings[0]!.bottom).toBeLessThanOrEqual(
      state.tableTop ?? 0,
    );
  }, 300_000);

  it("searches the online library in a block: the rows show their matched words, and the search key of the keyboard saves a longer search in the note", async ({
    onTestFailed,
  }) => {
    onTestFailed(failed("search"));
    await showNote(READING_NOTES + SEARCHED("Seedwright12"));
    const author = await waitForDevice(blockState, {
      ready: ({ failure, rows, marks }) =>
        failure.length > 0 ||
        (rows > 0 && marks.every((row) => row.length > 0)),
      what: "the block with a search to show rows with their matched words",
      timeoutMs: 120_000,
    });
    await looks("search");
    expect(author.failure).toEqual([]);
    expect(author.rows).toBeGreaterThan(0);
    expect(
      author.marks
        .flat()
        .every((mark) => mark.toLowerCase().startsWith("seedwright12")),
      `each mark is the matched author: ${JSON.stringify(author.marks)}`,
    ).toBe(true);

    await tapOn('[data-query-toolbar="filter"]');
    await waitForDevice(filterOpen, {
      ready: (open) => open,
      what: "the Filter popover to open",
    });
    await adb(["shell", "input", "keyevent", "KEYCODE_BACK"]);
    await waitForDevice(filterOpen, {
      ready: (open) => !open,
      what: "Back to close the Filter popover",
    });
    expect(
      await inObsidian(
        ({ app }) => app.workspace.getActiveFile()?.path ?? null,
        undefined,
      ),
      "Back closes the popover only, and the note stays",
    ).toBe(NOTE);

    await adb([
      "shell",
      "wm",
      "size",
      `${Math.round(320 * density)}x${Math.round(640 * density)}`,
    ]);
    await delay(1000);
    await tapOn("[data-query-search] [data-search-field]");
    await waitForDevice(aboveKeyboard, {
      ready: ({ open, field, rows }) => open && field && rows > 0,
      what: "the field and a row to show above the keyboard of a small phone",
    });
    await capture("small-keyboard");

    await adb(["shell", "input", "keyevent", "KEYCODE_MOVE_END"]);
    await adb(["shell", "input", "text", "3"]);
    const searchKey = await waitForDevice(() => nativeElement("Search"), {
      ready: (key) => key !== undefined,
      what: "the search key of the keyboard",
    });
    await tapElement(searchKey!);
    await waitForDevice(
      () =>
        inObsidian(({ app }, { path }) => app.vault.adapter.read(path), {
          path: NOTE,
        }),
      {
        ready: (text) => text.includes("    search: Seedwright123\n"),
        what: "the longer search in the text of the block",
      },
    );
  }, 300_000);
});
