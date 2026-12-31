import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { OBSIDIAN_PACKAGE } from "@zotlit/scripts/android-emulator";
import {
  FakeZoteroApi,
  READ_ALL_ACCESS,
} from "@zotlit/web-library/fake-zotero-api";
import type { FakeZoteroServer } from "@zotlit/web-library/fake-zotero-api/server";
import { startFakeZoteroServer } from "@zotlit/web-library/fake-zotero-api/server";

import {
  activeFile,
  adb,
  closeNotices,
  inObsidian,
  nativeElement,
  openMenu,
  reverse,
  runCommand,
  savedLogcat,
  screenshot,
  tap,
  tapElement,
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
const SUBCOLLECTION = { key: "LVCOLS22", name: "Barrier islands" };
const TAGS = Array.from(
  { length: 120 },
  (_, index) => `field site ${String(index + 1).padStart(3, "0")}`,
);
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
  api.user.putCollection({
    ...SUBCOLLECTION,
    parentCollection: COLLECTION.key,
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
      tags: item === BARE.item ? TAGS.map((tag) => ({ tag })) : [],
      collections: [item === LONG.item ? SUBCOLLECTION.key : COLLECTION.key],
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
          [document.querySelector("[data-library-card-title]")]
            .filter(visible)
            .map((title) => title.textContent.trim())[0] ?? null,
        typing:
          active instanceof HTMLInputElement && view?.contains(active) === true,
      };
    },
    { type: LIBRARY_VIEW },
  );

const searchShown = () =>
  inObsidian(
    ({ app }, { type }) => {
      const view = app.workspace
        .getLeavesOfType(type)
        .map((leaf) => leaf.view.containerEl)
        .find((el) => el.offsetParent !== null);
      return {
        box:
          view?.querySelector<HTMLInputElement>("[data-library-search] input")
            ?.value ?? null,
        heading:
          view?.querySelector("[data-library-header]")?.textContent ?? null,
        rows: Array.from(
          view?.querySelectorAll<HTMLElement>("[data-query-papers-row]") ?? [],
          (row) => row.getAttribute("data-query-papers-row"),
        ),
      };
    },
    { type: LIBRARY_VIEW },
  );

const typeSearch = (text: string) =>
  inObsidian(
    (_context, { text }) => {
      const input = document.querySelector<HTMLInputElement>(
        "[data-library-search] input",
      );
      if (!input) throw new Error("The Library View has no search box");
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    },
    { text },
  );

const shown = (item: string, title: string) =>
  waitForDevice(libraryView, {
    ready: ({ rows, card }) =>
      card === title && rows.some((row) => row.item === item && row.selected),
    what: `the Library View to select ${title} and show it in the Reading Card`,
  });

const markBox = (item: string) =>
  inObsidian(
    (_context, { item }) => {
      const mark = document.querySelector<HTMLElement>(
        `[data-query-papers-row="${item}"] [data-query-papers-open-pdf]`,
      );
      if (!mark) throw new Error(`The row ${item} has no PDF mark`);
      mark.scrollIntoView({ block: "center" });
      const { left, right, top, bottom } = mark.getBoundingClientRect();
      return { left, right, top, bottom };
    },
    { item },
  );

const rowAt = (x: number, y: number) =>
  inObsidian(
    (_context, { x, y }) =>
      document
        .elementFromPoint(x, y)
        ?.closest("[data-query-papers-row]")
        ?.getAttribute("data-query-papers-row") ?? null,
    { x, y },
  );

const devicePoint = async (x: number, y: number) => {
  const ratio = await inObsidian(() => devicePixelRatio, undefined);
  return [
    String(Math.round(x * ratio)),
    String(Math.round(y * ratio)),
  ] as const;
};

const tapAt = async (x: number, y: number) => {
  await adb(["shell", "input", "tap", ...(await devicePoint(x, y))]);
};

const longPressAt = async (x: number, y: number) => {
  const [deviceX, deviceY] = await devicePoint(x, y);
  await adb([
    "shell",
    "input",
    "swipe",
    deviceX,
    deviceY,
    deviceX,
    deviceY,
    "800",
  ]);
};

const menuItems = async () =>
  ((await openMenu()) ?? []).map((entry) => entry.title);

const closeMenu = async () => {
  await adb(["shell", "input", "keyevent", "KEYCODE_BACK"]);
  await waitForDevice(menuItems, {
    ready: (items) => items.length === 0,
    what: "the row menu to close",
  });
};

const titleMiddle = (item: string) =>
  inObsidian(
    (_context, { item }) => {
      const title = document.querySelector<HTMLElement>(
        `[data-query-papers-row="${item}"] [data-query-papers-title]`,
      );
      if (!title) throw new Error(`The row ${item} shows no title`);
      title.scrollIntoView({ block: "center" });
      const box = title.getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    },
    { item },
  );

const ROW_MENU_OF_A_PDF = [
  "Open PDF",
  "Open PDF to the right",
  "Create literature note",
  "Insert citation",
  "Copy citation key",
  "Show in Zotero",
];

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

const listWidth = () =>
  inObsidian(() => {
    const row = Array.from(
      document.querySelectorAll<HTMLElement>("[data-query-papers-row]"),
    ).find((candidate) => candidate.offsetParent !== null);
    return row ? Math.round(row.getBoundingClientRect().width) : null;
  }, undefined);

const tapLandsWhereAimed = async () => {
  const [x, y] = await inObsidian(() => {
    const pressed: (readonly [number, number])[] = [];
    const swallow = (event: Event) => {
      if (event instanceof PointerEvent && event.type === "pointerdown")
        pressed.push([event.clientX, event.clientY]);
      event.stopImmediatePropagation();
      if (event.cancelable) event.preventDefault();
    };
    for (const type of [
      "pointerdown",
      "pointerup",
      "touchstart",
      "touchend",
      "mousedown",
      "mouseup",
      "click",
    ])
      addEventListener(type, swallow, { capture: true, passive: false });
    Object.assign(window, { zotlitTapProbe: { pressed, swallow } });
    return [Math.round(innerWidth / 2), Math.round(innerHeight / 2)] as const;
  }, undefined);
  try {
    await tapAt(x, y);
    const [pressedX, pressedY] = await waitForDevice(
      () =>
        inObsidian(
          () =>
            (
              Reflect.get(window, "zotlitTapProbe") as {
                pressed: (readonly [number, number])[];
              }
            ).pressed[0] ?? null,
          undefined,
        ),
      {
        ready: (pressed) => pressed !== null,
        what: "the probe tap to reach the page",
        timeoutMs: 2000,
      },
    ).then((pressed) => pressed ?? [Number.NaN, Number.NaN]);
    return Math.abs(pressedX - x) <= 2 && Math.abs(pressedY - y) <= 2;
  } finally {
    await inObsidian(() => {
      const { swallow } = Reflect.get(window, "zotlitTapProbe") as {
        swallow: (event: Event) => void;
      };
      for (const type of [
        "pointerdown",
        "pointerup",
        "touchstart",
        "touchend",
        "mousedown",
        "mouseup",
        "click",
      ])
        removeEventListener(type, swallow, { capture: true });
      Reflect.deleteProperty(window, "zotlitTapProbe");
    }, undefined);
  }
};

const tapsLand = () =>
  waitForDevice(tapLandsWhereAimed, {
    ready: (landed) => landed,
    what: "a tap to land where it is aimed after the screen size changed",
  });

const closeCard = async () => {
  await tap("[data-library-card-close]", "");
  await waitForDevice(libraryView, {
    ready: ({ card }) => card === null,
    what: "the Reading Card to close",
  });
};

const treeShown = () =>
  inObsidian(() => {
    const toggle = document.querySelector<HTMLElement>("[data-library-expand]");
    return toggle !== null && toggle.offsetParent !== null;
  }, undefined);

const sheet = () =>
  inObsidian(({ app }) => {
    const shown = document.querySelector<HTMLElement>(
      '[role="dialog"][data-detent]',
    );
    return {
      detent: shown?.dataset.detent ?? null,
      prompt: document.querySelector(".prompt") !== null,
      view: app.workspace.activeLeaf?.view.getViewType() ?? null,
      sidebar: !app.workspace.leftSplit.collapsed,
      bar: document.querySelector(".mobile-navbar") !== null,
      keyboard:
        Number.parseFloat(
          getComputedStyle(document.documentElement).getPropertyValue(
            "--keyboard-height",
          ),
        ) > 0,
    };
  }, undefined);

const sheetAt = (detent: string | null, what: string) =>
  waitForDevice(sheet, { ready: (now) => now.detent === detent, what });

const dragSheet = async (to: number) => {
  const { x, from, down } = await inObsidian(
    (_context, { to }) => {
      const grabber = document.querySelector(
        '[role="dialog"][data-detent] .menu-grabber',
      );
      if (!grabber) throw new Error("No sheet with a grabber is open");
      const box = grabber.getBoundingClientRect();
      return {
        x: box.left + box.width / 2,
        from: box.top + box.height / 2,
        down: innerHeight * to,
      };
    },
    { to },
  );
  await adb([
    "shell",
    "input",
    "swipe",
    ...(await devicePoint(x, from)),
    ...(await devicePoint(x, down)),
    "600",
  ]);
};

const cardBesideList = () =>
  inObsidian(() => {
    const [list, card] = ["[data-library-search-row]", "[data-library-card]"]
      .map((selector) => document.querySelector(selector))
      .map((el) => el?.getBoundingClientRect());
    return !!list && !!card && card.width > 0 && card.left >= list.right;
  }, undefined);

const reveal = (selector: string) =>
  waitForDevice(
    () =>
      inObsidian(
        (_context, { selector }) => {
          const target = document.querySelector<HTMLElement>(selector);
          target?.scrollIntoView({ block: "center" });
          return target !== null;
        },
        { selector },
      ),
    { ready: (found) => found, what: `${selector} to be in the page` },
  );

const expandCollection = async () => {
  const { x, y } = await waitForDevice(
    () =>
      inObsidian(
        (_context, { name }) => {
          const row = Array.from(
            document.querySelectorAll<HTMLElement>("[data-library-node]"),
          ).find((each) => each.textContent.includes(name));
          const box = row
            ?.querySelector("[data-library-expand]")
            ?.getBoundingClientRect();
          return box
            ? { x: box.left + box.width / 2, y: box.top + box.height / 2 }
            : { x: 0, y: 0 };
        },
        { name: COLLECTION.name },
      ),
    {
      ready: ({ x }) => x > 0,
      what: `the Library tree to show the expand toggle of ${COLLECTION.name}`,
    },
  );
  await tapAt(x, y);
};

const filterTags = (text: string) =>
  waitForDevice(
    () =>
      inObsidian(
        (_context, { text }) => {
          const input = document.querySelector<HTMLInputElement>(
            "[data-library-tags-filter]",
          );
          if (!input) return false;
          input.value = text;
          input.dispatchEvent(new Event("input", { bubbles: true }));
          return true;
        },
        { text },
      ),
    {
      ready: (typed) => typed,
      what: "the Tag Selector to show its filter box",
    },
  );

const suggestions = () =>
  inObsidian(() => {
    const results = document.querySelector(".prompt .prompt-results");
    return {
      busy: results?.hasAttribute("aria-busy") ?? false,
      rows: Array.from(
        results?.querySelectorAll<HTMLElement>(".suggestion-item") ?? [],
        (row) => row.textContent,
      ),
    };
  }, undefined);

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
    ready: ({ busy, rows }) => !busy && rows.some((row) => row.includes(title)),
    what: `the quick switcher to list ${title} in its answer to "${query}"`,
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
    await zotero?.close();
  });

  it("opens the Library View with the keyboard closed, chooses a subcollection and then one of 120 tags in the sheet of the scope chip, which closes on each choice, shows a tapped paper in a sheet at half height and a second paper tapped above it, shows the details in full from a drag up and closes them from a drag down and from Back, keeps the bar of Obsidian away from the details of a paper tapped with the keyboard open and closes them for a sidebar that opens, lays the details beside the list on a phone on its side and in the sheet again upright, opens the PDF from a tap 2 px inside each edge of the PDF mark and treats a tap 6 px beside it as a tap on the row under it, opens the PDF from Enter on the focused PDF mark, shows the row menu of that paper from a long press on the PDF mark, 6 px beside it and on the title, only selects a tapped row on a tablet-wide screen where the card lies beside the list, from a quick switcher tap creates the Literature Note of a paper with none and opens the note of a paper with one, and after Obsidian stops with data.json cut and starts again lists the paper that matches the search left in the box, never says 0 matches for it and writes data.json whole again", async ({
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

    await closeNotices();
    await tap("[data-library-scope]", "");
    await sheetAt("full", "the scope chip to open its sheet");
    await expandCollection();
    await capture("tree");
    await tap("[data-library-node]", SUBCOLLECTION.name);
    const collected = await waitForDevice(libraryView, {
      ready: ({ rows }) => rows.length === 1,
      what: "the list to keep the papers of the tapped collection",
    });
    expect(collected.rows.map(({ item }) => item)).toEqual([LONG.item]);
    await sheetAt(null, "the choice of a collection to close the sheet");
    await tap("[data-library-scope]", "");
    await tap("[data-library-node]", "My Library");
    await sheetAt(null, "the choice of the library to close the sheet");
    await tap("[data-library-scope]", "");
    await filterTags("site 11");
    await reveal('[data-library-tag="field site 115"]');
    await tap('[data-library-tag="field site 115"]', "field site 115");
    await sheetAt(null, "the choice of a tag to close the sheet");
    const tagged = await waitForDevice(libraryView, {
      ready: ({ rows }) => rows.length === 1,
      what: "the list to keep the papers with the selected tag",
    });
    expect(tagged.rows.map(({ item }) => item)).toEqual([BARE.item]);
    await tap("[data-library-filter-clear]", "Clear all");
    await waitForDevice(libraryView, {
      ready: ({ rows }) => rows.length > 1,
      what: "Clear all to list every paper again",
    });

    await tap("[data-query-papers-row]", NOTED.title);
    await shown(NOTED.item, NOTED.title);
    await sheetAt("half", "the details of the paper at half height");
    await capture("tapped-row");
    await reveal(`[data-query-papers-row="${BARE.item}"]`);
    await tap("[data-query-papers-row]", BARE.title);
    await shown(BARE.item, BARE.title);
    await dragSheet(0.1);
    await sheetAt("full", "a drag up to show the details in full");
    await capture("details-full");
    await dragSheet(0.95);
    const dragged = await sheetAt(
      null,
      "a drag down past the middle to close the details",
    );
    expect(dragged.prompt, "the drag opens no command palette").toBe(false);
    await tap("[data-query-papers-row]", NOTED.title);
    await sheetAt("half", "the details to open again at half height");
    await adb(["shell", "input", "keyevent", "KEYCODE_BACK"]);
    const left = await sheetAt(null, "Back to close the details");
    expect(left.view, "Back leaves the Library View open").toBe(LIBRARY_VIEW);

    await tap("[data-library-search] input", "");
    await waitForDevice(sheet, {
      ready: ({ keyboard }) => keyboard,
      what: "the search box to open the keyboard",
    });
    await tap("[data-query-papers-row]", NOTED.title);
    const typed = await waitForDevice(sheet, {
      ready: ({ detent, keyboard }) => detent === "half" && !keyboard,
      what: "a paper tapped with the keyboard open to show its details",
    });
    expect(typed.bar, "the bar of Obsidian over the details").toBe(false);
    const expand = await waitForDevice(
      () => nativeElement("Expand left sidebar"),
      {
        ready: (button) => button !== undefined,
        what: "the sidebar button of Obsidian",
      },
    );
    await tapElement(expand!);
    await waitForDevice(sheet, {
      ready: ({ sidebar, detent, bar }) => sidebar && detent === null && bar,
      what: "the left sidebar to open, close the details and bring back the bar of Obsidian",
    });
    await adb(["shell", "input", "keyevent", "KEYCODE_BACK"]);
    await waitForDevice(sheet, {
      ready: ({ sidebar }) => !sidebar,
      what: "Back to close the left sidebar",
    });

    await tap("[data-query-papers-row]", LONG.title.slice(0, 30));
    await shown(LONG.item, LONG.title);
    await capture("long-title");

    const native = await inObsidian(() => [innerWidth, innerHeight], undefined);
    const density =
      Math.max(
        ...(await adb(["shell", "wm", "density"]))
          .split("\n")
          .map((line) => Number(line.split(":")[1]))
          .filter((dpi) => Number.isFinite(dpi)),
      ) / 160;
    try {
      await adb([
        "shell",
        "wm",
        "size",
        `${Math.round(667 * density)}x${Math.round(375 * density)}`,
      ]);
      await waitForDevice(cardBesideList, {
        ready: (beside) => beside,
        what: "the details to lie beside the list on a phone on its side",
      });
      expect((await sheet()).detent, "a phone on its side").toBeNull();
      await capture("on-its-side");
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
      await tapsLand();
    }
    await sheetAt("half", "the details to return to their sheet upright");

    await traceOpens();
    await closeCard();
    for (const side of ["left", "right", "above", "below"] as const) {
      const box = await markBox(LONG.item);
      const middle = {
        x: (box.left + box.right) / 2,
        y: (box.top + box.bottom) / 2,
      };
      const [x, y] = {
        left: [box.left - 6, middle.y] as const,
        right: [box.right + 6, middle.y] as const,
        above: [middle.x, box.top - 6],
        below: [middle.x, box.bottom + 6],
      }[side];
      const row = await rowAt(x, y);
      const before = await opens();
      await tapAt(x, y);
      await waitForDevice(libraryView, {
        ready: ({ card, rows }) =>
          card !== null &&
          rows.some((shown) => shown.item === row && shown.selected),
        what: `a tap 6 px ${side} the PDF mark to show the card of the row under it`,
      });
      expect(await opens(), `a tap 6 px ${side} the PDF mark`).toBe(before);
      await closeCard();
    }
    for (const side of ["left", "right", "top", "bottom"] as const) {
      const box = await markBox(LONG.item);
      const middle = {
        x: (box.left + box.right) / 2,
        y: (box.top + box.bottom) / 2,
      };
      const [x, y] = {
        left: [box.left + 2, middle.y] as const,
        right: [box.right - 2, middle.y] as const,
        top: [middle.x, box.top + 2],
        bottom: [middle.x, box.bottom - 2],
      }[side];
      const before = await libraryView();
      const count = await opens();
      await tapAt(x, y);
      await waitForDevice(opens, {
        ready: (now) => now > count,
        what: `a tap 2 px inside the ${side} edge of the PDF mark to open the PDF`,
      });
      const after = await libraryView();
      expect(
        { card: after.card, rows: after.rows },
        `a tap 2 px inside the ${side} edge of the PDF mark`,
      ).toEqual({ card: null, rows: before.rows });
    }
    await capture("pdf-mark-taps");
    const beforeEnter = await opens();
    await inObsidian(
      (_context, { item }) =>
        document
          .querySelector<HTMLElement>(
            `[data-query-papers-row="${item}"] [data-query-papers-open-pdf]`,
          )
          ?.focus(),
      { item: LONG.item },
    );
    await adb(["shell", "input", "keyevent", "KEYCODE_ENTER"]);
    await waitForDevice(opens, {
      ready: (now) => now > beforeEnter,
      what: "Enter on the focused PDF mark to open the PDF",
    });

    await closeNotices();
    for (const place of [
      "PDF mark",
      "6 px beside the PDF mark",
      "title",
    ] as const) {
      const other = await titleMiddle(NOTED.item);
      await longPressAt(other.x, other.y);
      await waitForDevice(menuItems, {
        ready: (items) => items.length > 0,
        what: `a long press on ${NOTED.title} to show its row menu`,
      });
      await closeMenu();
      const box = await markBox(LONG.item);
      const middle = {
        x: (box.left + box.right) / 2,
        y: (box.top + box.bottom) / 2,
      };
      const { x, y } = {
        "PDF mark": middle,
        "6 px beside the PDF mark": { x: box.left - 6, y: middle.y },
        title: await titleMiddle(LONG.item),
      }[place];
      const count = await opens();
      await longPressAt(x, y);
      const items = await waitForDevice(menuItems, {
        ready: (shown) => shown.length > 0,
        what: `a long press on the ${place} to show the row menu`,
      });
      await capture(`long-press-${place.replaceAll(" ", "-")}`);
      const after = await libraryView();
      expect(
        {
          items,
          card: after.card,
          selected: after.rows
            .filter((row) => row.selected)
            .map((row) => row.item),
          opens: await opens(),
        },
        `a long press on the ${place} of ${LONG.title.slice(0, 30)}`,
      ).toEqual({
        items: ROW_MENU_OF_A_PDF,
        card: null,
        selected: [LONG.item],
        opens: count,
      });
      await closeMenu();
    }

    try {
      await adb([
        "shell",
        "wm",
        "size",
        `${Math.round(1280 * density)}x${Math.round(800 * density)}`,
      ]);
      await waitForDevice(() => inObsidian(() => innerWidth, undefined), {
        ready: (width) => Math.abs(width - 1280) <= 2,
        what: "the WebView to be 1280 CSS px wide, as a tablet",
      });
      await waitForDevice(treeShown, {
        ready: (shows) => shows,
        what: "the Library View to show its tree beside the list on a tablet",
      });
      await closeCard();
      const wide = await waitForDevice(listWidth, {
        ready: (width) => width !== null && width > 900,
        what: "the list to take the width of the closed card",
      });
      await tap("[data-query-papers-row]", BARE.title);
      await waitForDevice(libraryView, {
        ready: ({ rows }) =>
          rows.some((row) => row.item === BARE.item && row.selected),
        what: "a row tap on a tablet to select the paper",
      });
      await capture("tablet-row-tap");
      expect({
        card: (await libraryView()).card,
        width: await listWidth(),
      }).toEqual({ card: null, width: wide });
      const box = await markBox(LONG.item);
      const count = await opens();
      await tapAt((box.left + box.right) / 2, (box.top + box.bottom) / 2);
      await waitForDevice(opens, {
        ready: (now) => now > count,
        what: "a tap on the PDF mark on a tablet to open the PDF",
      });
      expect((await libraryView()).card).toBeNull();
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
      await tapsLand();
    }

    await tap("[data-query-papers-row]", NOTED.title);
    await shown(NOTED.item, NOTED.title);

    await chooseInSwitcher("glacier", BARE.title);
    await waitForDevice(activeFile, {
      ready: (path) => path === `literatures/${BARE.title}.md`,
      what: `the quick switcher to create and open the note of ${BARE.title}`,
    });
    await capture("switcher-no-note");

    await chooseInSwitcher("coastal", NOTED.title);
    await waitForDevice(activeFile, {
      ready: (path) => path === NOTE_PATH,
      what: `the quick switcher to open ${NOTE_PATH}`,
    });
    await capture("switcher-note");

    const glacier = "1 match for “glacier”";
    await runCommand("zotlit:open-library-view");
    await typeSearch("glacier");
    await waitForDevice(searchShown, {
      ready: ({ heading, rows }) =>
        heading === glacier && rows.join() === BARE.item,
      what: "the search for glacier to list the Glacier retreat survey",
    });
    await waitForDevice(
      () =>
        inObsidian(
          async ({ app }, { type }) => {
            const read = async (path: string) =>
              JSON.parse(
                await app.vault.adapter.read(`${app.vault.configDir}/${path}`),
              ) as Record<string, unknown>;
            const leaf = app.workspace
              .getLeavesOfType(type)
              .find((each) => each.view.containerEl.offsetParent !== null);
            const data = await read("plugins/zotlit/data.json");
            const layout = await read("workspace-mobile.json");
            return {
              search: (data["library.document"] as { search?: string }).search,
              active: leaf !== undefined && layout.active === leaf.id,
            };
          },
          { type: LIBRARY_VIEW },
        ),
      {
        ready: ({ search, active }) => search === "glacier" && active,
        what: "Obsidian to keep the search and the Library View as the open tab",
      },
    );
    // Obsidian writes data.json in place, so a stop during a save leaves it cut.
    const cut = await inObsidian(async ({ app }) => {
      const path = `${app.vault.configDir}/plugins/zotlit/data.json`;
      const text = await app.vault.adapter.read(path);
      await app.vault.adapter.write(path, text.slice(0, text.length >> 1));
      return (await app.vault.adapter.read(path)).length < text.length;
    }, undefined);
    expect(cut).toBe(true);
    const firstRun = (await adb(["shell", "pidof", OBSIDIAN_PACKAGE])).trim();
    await adb(["shell", "am", "force-stop", OBSIDIAN_PACKAGE]);
    await adb([
      "shell",
      "am",
      "start",
      "-n",
      `${OBSIDIAN_PACKAGE}/.MainActivity`,
    ]);
    const headings = new Set<string | null>();
    const restarted = await waitForDevice(
      async () => {
        const shown = await searchShown();
        headings.add(shown.heading);
        return shown;
      },
      {
        ready: ({ heading, rows }) =>
          heading === glacier && rows.join() === BARE.item,
        what: "the Library View of the restarted Obsidian to list the paper that matches the search left in the box",
        timeoutMs: 180_000,
      },
    );
    await capture("restarted-search");
    await writeFile(
      join(e2eResultsDir(), "library-view-restarted-headings.json"),
      JSON.stringify([...headings]),
    );
    const stored = await inObsidian(async ({ app }) => {
      const text = await app.vault.adapter.read(
        `${app.vault.configDir}/plugins/zotlit/data.json`,
      );
      try {
        const data = JSON.parse(text) as {
          "library.document"?: { search?: string };
        };
        return data["library.document"]?.search ?? null;
      } catch {
        return "not JSON";
      }
    }, undefined);
    expect({
      restarted:
        (await adb(["shell", "pidof", OBSIDIAN_PACKAGE])).trim() !== firstRun,
      box: restarted.box,
      zero: headings.has("0 matches for “glacier”"),
      stored,
    }).toEqual({
      restarted: true,
      box: "glacier",
      zero: false,
      stored: "glacier",
    });
  }, 600_000);
});
