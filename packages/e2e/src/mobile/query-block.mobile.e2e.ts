import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { ScreenElement } from "@zotlit/scripts/android-screen";
import type { FakeLibrary } from "@zotlit/web-library/fake-zotero-api";
import {
  FakeZoteroApi,
  READ_ALL_ACCESS,
} from "@zotlit/web-library/fake-zotero-api";
import {
  seedItemKey,
  seedLibrary,
} from "@zotlit/web-library/fake-zotero-api/seed";
import type { FakeZoteroServer } from "@zotlit/web-library/fake-zotero-api/server";
import { startFakeZoteroServer } from "@zotlit/web-library/fake-zotero-api/server";

import {
  adb,
  focusedPackage,
  inObsidian,
  nativeElement,
  reverse,
  runCommand,
  savedLogcat,
  screenshot,
  tap,
  tapElement,
  topActivity,
  tapsLand,
  waitForDevice,
} from "./android.ts";

import { e2eResultsDir } from "#results-dir.ts";

interface NativePage {
  readonly Capacitor: {
    readonly Plugins: {
      readonly Filesystem: {
        readFile(file: {
          readonly directory: string;
          readonly path: string;
          readonly encoding: string;
        }): Promise<{ readonly data: string }>;
      };
    };
  };
}

const ZOTERO = { userID: 7_700_103, username: "e2e-query-block" } as const;
const ZOTERO_KEY = "e2e0000000000000000000q6";
const PAPERS = 9237;
const PAPERS_OF_2023 = Array.from({ length: PAPERS }).filter(
  (_, index) => index % 35 === 2023 - 1990,
).length;
const PAPERS_OF_SEEDWRIGHT12 = Array.from({ length: PAPERS }).filter(
  (_, index) => `${index % 400}`.startsWith("12"),
).length;
const NOTE = "Query Block on a phone.md";
const EXPORT = "Papers.csv";
const SETUP_MARKER = ".obsidian/plugins/zotlit/mobile-fixture-setup.json";
const block = (lines: readonly string[]) =>
  ["```zotquery", ...lines, "```", ""].join("\n");
const TABLE = ["  - type: table", "    name: Papers", "    from: items"];
const FIRST_FIFTY = block(["views:", ...TABLE, "    limit: 50"]);
const WHOLE_LIBRARY = block(["views:", ...TABLE]);
const LONG_FORMULA = [
  "if(",
  "  date.year > 2000,",
  '  "new",',
  "  if(date.year > 1950,",
  '    "middle",',
  "    if(date.year > 1900,",
  '      "old",',
  '      "very old")))',
];
const WHOLE_LIBRARY_WITH_FORMULA = block([
  "formulas:",
  "  Age: |-",
  ...LONG_FORMULA.map((line) => `    ${line}`),
  "views:",
  ...TABLE,
  "    order:",
  "      - title",
  "      - formula.Age",
]);
const ANNOTATION = "ANNPHN22";
const ANNOTATIONS = block([
  "views:",
  "  - type: annotations",
  "    name: Annotations",
  "    from: annotations",
]);
const FIELD_DOWN_TO_KEYBOARD = "A line of my reading notes.\n\n".repeat(6);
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

const sharedCsvLineCount = () =>
  inObsidian(
    async (_, { name }) => {
      const { Filesystem } = (window as typeof window & NativePage).Capacitor
        .Plugins;
      const file = {
        directory: "CACHE",
        path: `zotlit-share/1/${name}`,
        encoding: "utf8",
      };
      const read = await Filesystem.readFile(file).catch(() => null);
      return (
        read?.data.split(/\r?\n/).filter((line) => line !== "").length ?? null
      );
    },
    { name: EXPORT },
  );

function annotateFirstPaper(library: FakeLibrary): void {
  const added = "2026-12-01T10:00:00Z";
  const pdf = "PDFPHN22";
  library.putItem({
    key: pdf,
    itemType: "attachment",
    parentItem: seedItemKey(0),
    linkMode: "imported_file",
    title: "Full Text PDF",
    contentType: "application/pdf",
    charset: "",
    filename: "Seeded study.pdf",
    md5: null,
    mtime: null,
    tags: [],
    relations: {},
    dateAdded: added,
    dateModified: added,
  });
  library.putItem({
    key: ANNOTATION,
    itemType: "annotation",
    parentItem: pdf,
    annotationType: "highlight",
    annotationText: "Readers mark the lines that they want to find again.",
    annotationComment: "",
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

const capture = (name: string) =>
  screenshot(join(e2eResultsDir(), `query-block-${name}.png`));

const blockState = () =>
  inObsidian(() => {
    const shown = (el: Element): el is HTMLElement =>
      el instanceof HTMLElement && el.offsetParent !== null;
    const all = (selector: string) =>
      Array.from(document.querySelectorAll(selector)).filter(shown);
    const count = all("[data-query-count]")[0];
    return {
      matched: count?.dataset.queryMatched ?? null,
      rows: all("[data-query-table-row]").length,
      problems: all("[data-query-problems]").length,
      failures: all("[data-query-diagnostic]").length,
      cut: all("[data-query-first-rows]").length > 0,
      marked: all("[data-query-table-row]").filter(
        (row) => row.querySelector("[data-query-matches] mark") !== null,
      ).length,
      warnings: all("[data-query-text-warning]").length,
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

const moveNoteToSidebar = () =>
  inObsidian(
    async ({ app }, { path }) => {
      const { workspace } = app;
      await workspace.getLeaf(false).setViewState({ type: "empty" });
      const leaf = workspace.getRightLeaf(false)!;
      await leaf.setViewState({
        type: "markdown",
        state: { file: path, mode: "preview" },
        active: true,
      });
      await workspace.revealLeaf(leaf);
    },
    { path: NOTE },
  );

const sidebarOpen = () =>
  inObsidian(({ app }) => !app.workspace.rightSplit.collapsed, undefined);

async function tapOn(selector: string): Promise<void> {
  const { x, y } = await inObsidian(
    ({ all }, { selector }) => {
      const target = all(selector).find((el) => el.offsetParent !== null);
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

const displayPage = () =>
  inObsidian(({ all }) => {
    const drawn = (selector: string) =>
      all(`.zt-sheet:not([data-detent="closed"]) ${selector}`).find((el) =>
        el.checkVisibility(),
      );
    if (drawn("[data-query-display]")) return "root";
    return drawn("[data-query-popover]")?.dataset.queryPopover ?? null;
  }, undefined);

const settled = () =>
  waitForDevice(
    () =>
      inObsidian(
        ({ all }) =>
          all(".zt-sheet").some((el) => el.getAnimations().length > 0),
        undefined,
      ),
    { ready: (moving) => !moving, what: "the sheets to stop" },
  );

const untilDisplayPage = (page: string | null) =>
  waitForDevice(displayPage, {
    ready: (now) => now === page,
    what: `the Display sheet to show ${page ?? "nothing"}`,
  });

const back = () => adb(["shell", "input", "keyevent", "KEYCODE_BACK"]);

async function openDisplay(page?: string): Promise<void> {
  await tapOn('[data-query-toolbar="display"]');
  await untilDisplayPage("root");
  if (page === undefined) return;
  await settled();
  await tapOn(`[data-query-display="${page}"]`);
  await untilDisplayPage(page);
}

async function closeDisplay(): Promise<void> {
  if ((await displayPage()) !== "root") {
    await back();
    await untilDisplayPage("root");
  }
  await back();
  await untilDisplayPage(null);
}

const viewListRows = () =>
  inObsidian(
    () =>
      Array.from(
        document.querySelectorAll<HTMLElement>(
          '.zt-sheet:not([data-detent="closed"]) [data-query-view-configure]',
        ),
      ).filter((el) => el.checkVisibility()).length,
    undefined,
  );

const untilViewList = (open: boolean) =>
  waitForDevice(viewListRows, {
    ready: (rows) => rows > 0 === open,
    what: `the list of the views to ${open ? "open" : "close"}`,
  });

async function appendToViewName(view: string, text: string): Promise<void> {
  await tapOn("[data-query-view-menu]");
  await untilViewList(true);
  await settled();
  await tapOn(`[data-query-view-configure="${view}"]`);
  await untilViewList(false);
  await settled();
  await tapOn("[data-query-view-name]");
  await adb(["shell", "input", "keyevent", "KEYCODE_MOVE_END"]);
  await adb(["shell", "input", "text", text]);
  await tapOn("[data-sheet-back]");
  await waitForDevice(noteText, {
    ready: (note) => note.includes(`    name: ${view}${text}\n`),
    what: "the new name of the view in the note",
  });
  await untilViewList(true);
  await settled();
  await back();
  await untilViewList(false);
  await settled();
}

const CONDITION_FIELD =
  '[data-filter-section="view"] [data-part="predicate"] [role="combobox"]';

const ADD_CONDITION =
  '[data-filter-section="view"] [data-state="footer"] [data-part="button"]';
const LAST_CONDITION =
  '[data-filter-section="view"] [data-part="row"]:last-child';
const TAGS_FIELD = `${LAST_CONDITION} [data-slot="tags-input-input"]`;
const TWO_TAGS = ["seed-tag-5", "seed-tag-12"];

async function pickOption(value: string): Promise<void> {
  const option = `[data-select-popup] [data-value="${value}"]`;
  await waitForDevice(
    () =>
      inObsidian(
        (_, { option }) => {
          const el = document.querySelector<HTMLElement>(option);
          el?.scrollIntoView({ block: "center" });
          return el !== null;
        },
        { option },
      ),
    { ready: (listed) => listed, what: `the option ${value}` },
  );
  await settled();
  await tapOn(option);
  await settled();
}

const untilThere = (selector: string, what: string) =>
  waitForDevice(
    () =>
      inObsidian(({ all }, { selector }) => all(selector).length > 0, {
        selector,
      }),
    { ready: (there) => there, what },
  );

const focused = () =>
  inObsidian(() => {
    const el = document.activeElement;
    if (el instanceof HTMLInputElement) return "field";
    return el instanceof HTMLElement ? (el.dataset.queryToolbar ?? null) : null;
  }, undefined);

async function tapAboveSheet(): Promise<void> {
  const { x, y } = await inObsidian(() => {
    const sheet = document.querySelector(".zt-sheet")!.getBoundingClientRect();
    return {
      x: Math.round((sheet.left + sheet.width / 2) * devicePixelRatio),
      y: Math.round((sheet.top - 8) * devicePixelRatio),
    };
  }, undefined);
  await adb(["shell", "input", "tap", String(x), String(y)]);
}

const noteText = () =>
  inObsidian(({ app }, { path }) => app.vault.adapter.read(path), {
    path: NOTE,
  });

const SEARCH_FIELD = "[data-query-search] [data-search-field]";
const VALUE_FIELD = '[data-filter-section="view"] [data-part="value"] input';
const ADD_FORMULA = '[data-query-properties-action="add-formula"]';
const FORMULA_NAME = "[data-query-formula-name]";
const NEW_FORMULA_LINE = "[data-query-formula-page] .cm-line";
const LONG_FORMULA_PAGE = '[data-query-property-more="formula.Age"]';
const LONG_FORMULA_LINES = "[data-query-property-page] .cm-line";
const SIXTH_FORMULA_LINE = `${LONG_FORMULA_LINES}:nth-of-type(6)`;

const untilShown = (selector: string, what: string) =>
  waitForDevice(
    () =>
      inObsidian(
        ({ all }, { selector }) => {
          const [el] = all(selector);
          el?.scrollIntoView({ block: "nearest" });
          return el?.checkVisibility() === true;
        },
        { selector },
      ),
    { ready: (shown) => shown, what },
  );

const aboveKeyboard = (field: string) =>
  inObsidian(
    ({ all }, { field }) => {
      const keyboard = Number.parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue(
          "--keyboard-height",
        ),
      );
      const seen = (el: Element) => {
        const { left, top, bottom } = el.getBoundingClientRect();
        const hit = el.ownerDocument.elementFromPoint(
          left + 40,
          (top + bottom) / 2,
        );
        return (
          top >= 0 &&
          bottom <= window.innerHeight - keyboard &&
          hit !== null &&
          el.contains(hit)
        );
      };
      const count = (selector: string) => all(selector).filter(seen).length;
      return {
        open: keyboard > 0,
        moving: document.body.hasClass("keyboard-animating"),
        keyboardTop: window.innerHeight - keyboard,
        field: count(field) > 0,
        rows: count("[data-query-table-row]"),
      };
    },
    { field },
  );

const untilAboveRestingKeyboard = (line: string, what: string) =>
  waitForDevice(() => aboveKeyboard(line), {
    ready: ({ open, moving, field }) => open && !moving && field,
    what: `${what} to show between the header and the keyboard at rest`,
  });

const keyboardAndStatusBar = () =>
  inObsidian(() => {
    const style = getComputedStyle(document.body);
    const height = (name: string) =>
      Number.parseFloat(style.getPropertyValue(name));
    return {
      keyboard: height("--keyboard-height"),
      moving: document.body.hasClass("keyboard-animating"),
      statusBar: height("--safe-area-inset-top"),
    };
  }, undefined);

/** Obsidian sets --keyboard-height to 0 while the Android keyboard still slides out, and the keyboard can take a tap in that time. */
const untilKeyboardAway = (statusBarBefore: number) =>
  waitForDevice(keyboardAndStatusBar, {
    ready: ({ keyboard, moving, statusBar }) =>
      keyboard === 0 && !moving && statusBar === statusBarBefore,
    what: `the keyboard to slide out and the status bar to be ${statusBarBefore} px high again`,
  });

const sidebarBar = () => nativeElement(NOTE.replace(".md", ""));

async function untilSidebarBar(): Promise<ScreenElement> {
  let last = "";
  const bar = await waitForDevice(sidebarBar, {
    ready: (button) => {
      const before = last;
      last = JSON.stringify(button);
      return button !== undefined && last === before;
    },
    what: "the native bar of the sidebar to rest",
  });
  return bar!;
}

async function tapWhereBarStood(
  { box: [left, top, right, bottom] }: ScreenElement,
  selector: string,
): Promise<void> {
  const row = await inObsidian(
    ({ all }, { selector }) => {
      const el = all(selector)[0]!;
      const { left, top, right, bottom } = el.getBoundingClientRect();
      const px = devicePixelRatio;
      return {
        inSidebar: el.ownerDocument.body.hasClass("is-sidebar-web-view"),
        left: left * px,
        top: top * px,
        right: right * px,
        bottom: bottom * px,
      };
    },
    { selector },
  );
  const shared = {
    left: Math.max(left, row.left),
    top: Math.max(top, row.top),
    right: Math.min(right, row.right),
    bottom: Math.min(bottom, row.bottom),
  };
  const place = JSON.stringify({ row, bar: [left, top, right, bottom] });
  if (!row.inSidebar) throw new Error(`${selector} is in no sidebar: ${place}`);
  if (shared.right - shared.left < 8 || shared.bottom - shared.top < 8)
    throw new Error(`${selector} is not under the native bar: ${place}`);
  await adb([
    "shell",
    "input",
    "tap",
    String(Math.round((shared.left + shared.right) / 2)),
    String(Math.round((shared.top + shared.bottom) / 2)),
  ]);
}

const windowWidth = () => inObsidian(() => innerWidth, undefined);

async function untilWide(width: number): Promise<void> {
  await waitForDevice(windowWidth, {
    ready: (now) => Math.abs(now - width) <= 1,
    what: `the WebView to be ${width} CSS px wide`,
  });
  await tapsLand();
}

describe("A Query Block on Android", () => {
  let zotero: FakeZoteroServer;
  let density: number;

  beforeAll(async () => {
    const api = new FakeZoteroApi(ZOTERO);
    api.addKey(ZOTERO_KEY, READ_ALL_ACCESS);
    seedLibrary(api.user, { items: PAPERS });
    annotateFirstPaper(api.user);
    zotero = await startFakeZoteroServer(api);
    await reverse(zotero.port);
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
    await showNote(FIRST_FIFTY);
    await waitForDevice(blockState, {
      ready: ({ rows }) => rows > 0,
      what: "the block to list papers",
      timeoutMs: 600_000,
    });
    await openDisplay();
    await waitForDevice(blockState, {
      ready: ({ matched }) => matched === String(PAPERS),
      what: "Display to count every paper of the online library",
      timeoutMs: 600_000,
    });
    await closeDisplay();
  }, 900_000);

  afterAll(async () => {
    await zotero?.close();
  });

  const failed = (name: string) => async () => {
    await capture(`${name}-failure`);
    await writeFile(
      join(e2eResultsDir(), `query-block-${name}-logcat.txt`),
      await savedLogcat(),
    );
  };

  it("exports every paper of the block over the whole library as CSV, not only the first rows", async ({
    onTestFailed,
  }) => {
    onTestFailed(failed("export"));
    await showNote(WHOLE_LIBRARY);
    const { failures } = await waitForDevice(blockState, {
      ready: ({ rows, failures, cut }) => failures > 0 || (rows > 0 && cut),
      what: "the block over the whole library to show its first rows or a failure",
      timeoutMs: 120_000,
    });
    expect(failures).toBe(0);
    await openDisplay("results");
    await settled();
    const obsidian = await topActivity();
    await tapOn("[data-query-export]");
    const lines = await waitForDevice(sharedCsvLineCount, {
      ready: (lines) => lines !== null,
      what: "the CSV export of the whole library in the files that ZotLit shares",
      timeoutMs: 120_000,
    });
    expect(lines, "a header line and one line for each paper").toBe(PAPERS + 1);
    // Android drops a Back that comes before the share sheet takes input.
    await waitForDevice(
      async () => ({
        activity: await topActivity(),
        keys: await focusedPackage(),
      }),
      {
        ready: ({ activity, keys }) =>
          activity !== obsidian && activity.startsWith(`${keys}/`),
        what: "the share sheet over Obsidian to take the keys",
      },
    );
    await back();
    await waitForDevice(topActivity, {
      ready: (activity) => activity === obsidian,
      what: "Obsidian to come back from the share sheet",
    });
  }, 300_000);

  it("shows the rows of a block with a mistyped key, with a warning", async ({
    onTestFailed,
  }) => {
    onTestFailed(failed("mistyped"));
    await showNote(MISTYPED);
    const state = await waitForDevice(blockState, {
      ready: ({ failures, rows, warnings }) =>
        failures > 0 || (rows > 0 && warnings > 0),
      what: "the block with a mistyped key to show its rows and the warning",
      timeoutMs: 120_000,
    });
    await capture("mistyped");
    expect(state.failures).toBe(0);
    expect(state.problems).toBe(0);
    expect(state.rows).toBeGreaterThan(0);
  }, 300_000);

  it("lists the annotations of the online library in a block", async ({
    onTestFailed,
  }) => {
    onTestFailed(failed("annotations"));
    await showNote(ANNOTATIONS);
    const cards = await waitForDevice(
      () =>
        inObsidian(
          () =>
            Array.from(
              document.querySelectorAll<HTMLElement>(
                "[data-zotero-annotation-key]",
              ),
            ).flatMap((card) =>
              card.offsetParent === null
                ? []
                : [card.dataset.zoteroAnnotationKey],
            ),
          undefined,
        ),
      {
        ready: (keys) => keys.length > 0,
        what: "the block to list the annotation of the online library",
        timeoutMs: 120_000,
      },
    );
    await capture("annotations");
    expect(cards).toEqual([ANNOTATION]);
  }, 300_000);

  it("sorts and filters a block through Display, keeps a condition with no value while the sheet is closed, the view gets a new name and the phone turns to its side, shows the value field and the line of a new formula and the tapped line of a long one above the keyboard there, adds two tags with Enter, closes from a tap above the sheet, and saves each condition in the note", async ({
    onTestFailed,
  }) => {
    onTestFailed(failed("display"));
    await showNote(WHOLE_LIBRARY_WITH_FORMULA);
    await waitForDevice(blockState, {
      ready: ({ rows }) => rows > 0,
      what: "the block over the whole library to show rows",
      timeoutMs: 120_000,
    });
    await openDisplay("sort");
    await settled();
    await tapOn('[data-query-popover="sort"] [data-sort-property]');
    await pickOption("title");
    await waitForDevice(noteText, {
      ready: (text) => text.includes("      - property: title\n"),
      what: "the sort by Title in the note",
    });
    await capture("display-sort");
    await back();
    await untilDisplayPage("root");
    await settled();
    await capture("display");

    await tapOn('[data-query-display="filter"]');
    await untilDisplayPage("filter");
    await settled();
    await tapOn(CONDITION_FIELD);
    await pickOption("year");
    await closeDisplay();
    await appendToViewName("Papers", "Read");
    const upright = await windowWidth();
    await adb([
      "shell",
      "wm",
      "size",
      `${Math.round(667 * density)}x${Math.round(375 * density)}`,
    ]);
    try {
      await untilWide(667);
      await openDisplay("filter");
      await settled();
      const { statusBar: statusBarBefore } = await keyboardAndStatusBar();
      await tapOn(VALUE_FIELD);
      await waitForDevice(() => aboveKeyboard(VALUE_FIELD), {
        ready: ({ open, field }) => open && field,
        what: "the value field to show above the keyboard of a phone on its side",
      });
      await capture("side-keyboard");
      await adb(["shell", "input", "text", "2023"]);
      await waitForDevice(noteText, {
        ready: (text) => text.includes("date.year == 2023"),
        what: "the filter in the note",
      });
      await capture("display-filter");
      await tapOn("[data-sheet-back]");
      await untilDisplayPage("root");
      await waitForDevice(blockState, {
        ready: ({ matched }) => matched === String(PAPERS_OF_2023),
        what: "Display to count the papers of 2023",
      });

      await untilKeyboardAway(statusBarBefore);
      await settled();
      await tapOn('[data-query-display="properties"]');
      await untilDisplayPage("properties");
      await settled();
      await untilShown(ADD_FORMULA, "Add formula");
      await tapOn(ADD_FORMULA);
      await untilShown(NEW_FORMULA_LINE, "the editor of the new formula");
      await settled();
      await tapOn(NEW_FORMULA_LINE);
      const { keyboardTop } = await untilAboveRestingKeyboard(
        NEW_FORMULA_LINE,
        "the only line of the formula",
      );
      await capture("side-new-formula");
      await back();
      await untilKeyboardAway(statusBarBefore);
      await tapOn("[data-sheet-back]");
      await untilShown(LONG_FORMULA_PAGE, "the long formula in the properties");
      await settled();
      await tapOn(LONG_FORMULA_PAGE);
      await untilShown(SIXTH_FORMULA_LINE, "the sixth line of the formula");
      await settled();
      await waitForDevice(
        () =>
          inObsidian(
            (_, { lines, sixth }) => ({
              lines: document.querySelectorAll(lines).length,
              top: document.querySelector(sixth)!.getBoundingClientRect().top,
            }),
            { lines: LONG_FORMULA_LINES, sixth: SIXTH_FORMULA_LINE },
          ),
        {
          ready: ({ lines, top }) =>
            lines === LONG_FORMULA.length && top > keyboardTop,
          what: "eight lines, with the sixth where the keyboard opens",
          timeoutMs: 5_000,
        },
      );
      await tapOn(SIXTH_FORMULA_LINE);
      await untilAboveRestingKeyboard(
        SIXTH_FORMULA_LINE,
        "the sixth line of the formula",
      );
      await capture("side-formula");
      await tapOn("[data-sheet-back]");
      await untilShown(ADD_FORMULA, "the properties again");
      await closeDisplay();
    } finally {
      await adb(["shell", "wm", "size", "reset"]);
    }
    await untilWide(upright);

    await openDisplay("filter");
    await settled();
    await tapOn(ADD_CONDITION);
    await untilThere(
      '[data-filter-section="view"] [data-part="row"]:nth-child(2)',
      "the second condition",
    );
    await tapOn(`${LAST_CONDITION} [data-part="predicate"] [role="combobox"]`);
    await untilThere("[data-select-popup]", "the list of the fields");
    expect(await focused(), "the list opens no keyboard").not.toBe("field");
    await pickOption("tags");
    await tapOn(`${LAST_CONDITION} [data-part="predicate"] select`);
    const hasAny = await waitForDevice(() => nativeElement("contains any of"), {
      ready: (choice) => choice !== undefined,
      what: "the Android list of the operators",
    });
    await tapElement(hasAny!);
    await untilThere(TAGS_FIELD, "the field for more than one tag");
    await tapOn(TAGS_FIELD);
    await waitForDevice(() => aboveKeyboard(TAGS_FIELD), {
      ready: ({ open }) => open,
      what: "the keyboard to open for the tags",
    });
    for (const tag of TWO_TAGS) {
      await adb(["shell", "input", "text", tag]);
      await adb(["shell", "input", "keyevent", "KEYCODE_ENTER"]);
      await waitForDevice(noteText, {
        ready: (text) => text.includes(`"${tag}"`),
        what: `the tag ${tag} in the note`,
      });
      expect(await focused(), "the field takes the next tag").toBe("field");
    }
    await capture("display-tags");
    await tapAboveSheet();
    await untilDisplayPage(null);
    expect(await focused(), "the focus is back on Display").toBe("display");
  }, 300_000);

  it("adds a formula from Display in a sidebar, where the sheet takes the place of the native bar over its lower rows and shows the line of the formula above the keyboard of a phone on its side, closes the sheet with Back while the sidebar stays open, and closes it with the sidebar", async ({
    onTestFailed,
  }) => {
    onTestFailed(failed("sidebar"));
    await showNote(WHOLE_LIBRARY_WITH_FORMULA);
    const upright = await windowWidth();
    await adb([
      "shell",
      "wm",
      "size",
      `${Math.round(667 * density)}x${Math.round(375 * density)}`,
    ]);
    try {
      await untilWide(667);
      await moveNoteToSidebar();
      await untilThere("[data-query-table-row]", "the rows in the sidebar");
      const bar = await untilSidebarBar();
      const { statusBar: statusBarBefore } = await keyboardAndStatusBar();
      await openDisplay("properties");
      await settled();
      await untilShown(ADD_FORMULA, "Add formula");
      await capture("sidebar-properties");
      await waitForDevice(sidebarBar, {
        ready: (button) => button === undefined,
        what: "Obsidian to take the native bar away from the sheet",
      });
      await tapWhereBarStood(bar, ADD_FORMULA);
      await untilShown(NEW_FORMULA_LINE, "the editor of the new formula");
      await settled();
      await tapOn(NEW_FORMULA_LINE);
      await untilAboveRestingKeyboard(
        NEW_FORMULA_LINE,
        "the only line of the formula",
      );
      await capture("sidebar-formula");
      await adb(["shell", "input", "text", "1"]);
      await back();
      await untilKeyboardAway(statusBarBefore);
      await untilShown(FORMULA_NAME, "the name of the formula");
      await tapOn(FORMULA_NAME);
      await waitForDevice(() => aboveKeyboard(FORMULA_NAME), {
        ready: ({ open, field }) => open && field,
        what: "the name to show above the keyboard",
      });
      await adb(["shell", "input", "text", "one"]);
      await adb(["shell", "input", "keyevent", "KEYCODE_ENTER"]);
      await waitForDevice(noteText, {
        ready: (text) => /^ {2}one: /m.test(text),
        what: "the new formula in the note",
      });
      await untilKeyboardAway(statusBarBefore);
      await back();
      await untilShown(ADD_FORMULA, "the properties again");
      await closeDisplay();
      expect(await sidebarOpen(), "Back leaves the sidebar open").toBe(true);
      await untilSidebarBar();

      await openDisplay();
      await runCommand("app:toggle-right-sidebar");
      await untilDisplayPage(null);
      await runCommand("app:toggle-right-sidebar");
      await untilSidebarBar();
    } finally {
      await inObsidian(
        ({ app }) => app.workspace.rightSplit.collapse(),
        undefined,
      );
      await adb(["shell", "wm", "size", "reset"]);
    }
    await untilWide(upright);
  }, 300_000);

  it("searches the online library in a block: the rows show their matched words, and the search key of the keyboard saves a longer search in the note", async ({
    onTestFailed,
  }) => {
    onTestFailed(failed("search"));
    await showNote(FIELD_DOWN_TO_KEYBOARD + SEARCHED("Seedwright12"));
    const author = await waitForDevice(blockState, {
      ready: ({ failures, rows, marked }) =>
        failures > 0 || (rows > 0 && marked === rows),
      what: "the block with a search to show rows with their matched words",
      timeoutMs: 120_000,
    });
    await capture("search");
    expect(author.failures).toBe(0);
    expect(author.rows).toBeGreaterThan(0);
    await openDisplay("filter");
    await back();
    await untilDisplayPage("root");
    await waitForDevice(blockState, {
      ready: ({ matched }) => matched === String(PAPERS_OF_SEEDWRIGHT12),
      what: "Display to count the papers that the search finds",
    });
    await closeDisplay();
    expect(
      await inObsidian(
        ({ app }) => app.workspace.getActiveFile()?.path ?? null,
        undefined,
      ),
      "Back leaves the page and then the sheet, and the note stays",
    ).toBe(NOTE);

    await adb([
      "shell",
      "wm",
      "size",
      `${Math.round(320 * density)}x${Math.round(640 * density)}`,
    ]);
    await untilWide(320);
    await tap(SEARCH_FIELD, "");
    await waitForDevice(() => aboveKeyboard(SEARCH_FIELD), {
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
