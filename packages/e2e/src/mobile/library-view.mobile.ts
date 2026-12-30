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
  adb,
  inObsidian,
  openMenu,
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

const placeOf = (selector: string, text: string) =>
  inObsidian(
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
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      return {
        x: Math.round(x * devicePixelRatio),
        y: Math.round(y * devicePixelRatio),
        onTop: target.contains(document.elementFromPoint(x, y)),
      };
    },
    { selector, text },
  );

/** The quick switcher of Obsidian 1.16 rests below the screen before it slides in, so its place counts only on the screen. */
async function tap(selector: string, text: string) {
  let last = "";
  const { x, y } = await waitForDevice(() => placeOf(selector, text), {
    ready: ({ x, y, onTop }) => {
      const before = last;
      last = `${x} ${y}`;
      return onTop && last === before;
    },
    what: `${selector} with ${text} to rest on the screen`,
  });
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
        inView:
          box.bottom <= innerHeight && hit !== null && target.contains(hit),
      };
    };
    return {
      pdf: look('[data-library-card-action="pdf"]'),
      more: look('[data-library-card-action="more"]'),
      close: look("[data-library-card-close]"),
    };
  }, undefined);

const cardActionsInView = (when: string) =>
  waitForDevice(cardActions, {
    ready: ({ pdf, more, close }) =>
      [pdf, more, close].every((action) => action?.inView === true),
    what: `Open PDF, More actions and Close to be in view ${when}`,
  });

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
  await waitForDevice(cardActions, {
    ready: ({ close }) => close?.inView === true,
    what: "the close button of the Reading Card to be in view",
  });
  await tap("[data-library-card-close]", "");
  await waitForDevice(libraryView, {
    ready: ({ card }) => card === null,
    what: "the Reading Card to close",
  });
};

const treeToggle = () =>
  inObsidian(() => {
    const toggle = document.querySelector<HTMLElement>("[data-library-expand]");
    if (!toggle || toggle.offsetParent === null) return null;
    const style = getComputedStyle(toggle);
    return {
      height: style.height,
      width: style.width,
      touch: style.getPropertyValue("--touch-size-s").trim(),
    };
  }, undefined);

const tagFacet = () =>
  inObsidian(
    ({ app }, { type }) => {
      const view = app.workspace
        .getLeavesOfType(type)
        .map(
          (leaf) =>
            leaf.view as typeof leaf.view & {
              tree?: { state: { tagList: string[] | null } };
            },
        )
        .find((each) => each.containerEl.offsetParent !== null);
      const tags = Array.from(
        document.querySelectorAll<HTMLElement>("[data-library-tag]"),
      );
      return {
        listed: view?.tree?.state.tagList?.length ?? null,
        tags: tags.map((tag) => tag.getAttribute("data-library-tag")),
        more:
          document
            .querySelector("[data-library-tags-more]")
            ?.textContent.trim() ?? null,
      };
    },
    { type: LIBRARY_VIEW },
  );

const sheet = () =>
  inObsidian(({ app }) => {
    const shown = document.querySelector<HTMLElement>(
      '[role="dialog"][data-detent]',
    );
    return {
      detent: shown?.dataset.detent ?? null,
      top: shown ? shown.getBoundingClientRect().top / innerHeight : null,
      prompt: document.querySelector(".prompt") !== null,
      view: app.workspace.activeLeaf?.view.getViewType() ?? null,
    };
  }, undefined);

const sheetAt = (detent: string | null, top: number | null, what: string) =>
  waitForDevice(sheet, {
    ready: (now) =>
      now.detent === detent &&
      (top === null || Math.abs((now.top ?? 1) - top) < 0.01),
    what,
  });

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

const listBesideLeaf = () =>
  inObsidian(
    ({ app }, { type }) => {
      const leaf = app.workspace.getLeavesOfType(type)[0]!.view.containerEl;
      const list = leaf.querySelector("[data-library-shell]")!;
      return [list, leaf].map((el) => el.getBoundingClientRect().width);
    },
    { type: LIBRARY_VIEW },
  );

const cardBesideList = () =>
  inObsidian(() => {
    const [list, card] = ["[data-library-search-row]", "[data-library-card]"]
      .map((selector) => document.querySelector(selector))
      .map((el) => el?.getBoundingClientRect());
    return !!list && !!card && card.width > 0 && card.left >= list.right;
  }, undefined);

const scopeShown = () =>
  inObsidian(
    () =>
      document.querySelector("[data-library-scope]")?.textContent.trim() ??
      null,
    undefined,
  );

const reveal = (selector: string) =>
  inObsidian(
    (_context, { selector }) => {
      document
        .querySelector<HTMLElement>(selector)
        ?.scrollIntoView({ block: "center" });
    },
    { selector },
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
  inObsidian(
    (_context, { text }) => {
      const input = document.querySelector<HTMLInputElement>(
        "[data-library-tags-filter]",
      );
      if (!input) throw new Error("The Tag Selector has no filter box");
      input.value = text;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    },
    { text },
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

  it("opens the Library View with the keyboard closed and the list across the full width, chooses a subcollection and then one of 120 tags in the sheet of the scope chip, which closes on each choice, shows a tapped paper in a sheet at half height and a second paper tapped above it, shows the details in full from a drag up and closes them from a drag down and from Back, shows the card of a long title with Open PDF, the card's actions and the row's PDF mark in view at 44 px or more at three screen sizes, lays the details beside the list on a phone on its side and in the sheet again upright, opens the PDF from a tap 2 px inside each edge of the PDF mark and treats a tap 6 px beside it as a tap on the row under it, shows the row menu of that paper from a long press on the PDF mark, 6 px beside it and on the title, only selects a tapped row on a tablet-wide screen where the card lies beside the list, from a quick switcher tap shows a paper with no Literature Note in the Library View and opens the note of a paper with one, and after Obsidian stops with data.json cut and starts again lists the paper that matches the search left in the box, never says 0 matches for it and writes data.json whole again", async ({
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
        inObsidian(({ all }) => {
          const shown = all(".notice");
          for (const notice of shown) notice.click();
          return shown.length;
        }, undefined),
      {
        ready: (shown) => shown === 0,
        what: "the notices of the start to close",
      },
    );
    const closedTree = await waitForDevice(tagFacet, {
      ready: ({ listed }) => listed === TAGS.length,
      what: "the Library View to list the tags of the library",
    });
    expect(closedTree.tags, "the closed Library tree renders no tag").toEqual(
      [],
    );
    const [list, leaf] = await listBesideLeaf();
    expect(list, "the list takes the width of the leaf").toBe(leaf);

    await tap("[data-library-scope]", "");
    await sheetAt("full", null, "the scope chip to open its sheet");
    const toggle = await waitForDevice(treeToggle, {
      ready: (size) => size !== null,
      what: "the Library tree to show the details toggle of My Library",
    });
    await expandCollection();
    await capture("tree");
    await tap("[data-library-node]", SUBCOLLECTION.name);
    const collected = await waitForDevice(libraryView, {
      ready: ({ rows }) => rows.length === 1,
      what: "the list to keep the papers of the tapped collection",
    });
    expect(collected.rows.map(({ item }) => item)).toEqual([LONG.item]);
    expect(await scopeShown()).toBe(
      `${COLLECTION.name} / ${SUBCOLLECTION.name}`,
    );
    await sheetAt(null, null, "the choice of a collection to close the sheet");
    await tap("[data-library-scope]", "");
    await tap("[data-library-node]", "My Library");
    await sheetAt(null, null, "the choice of the library to close the sheet");
    await tap("[data-library-scope]", "");
    expect(toggle?.height, "the details toggle has the touch size").toBe(
      toggle?.touch,
    );
    const openTree = await waitForDevice(tagFacet, {
      ready: ({ tags }) => tags.length > 0,
      what: "the open Library tree to render tags",
    });
    expect({ tags: openTree.tags, more: openTree.more }).toEqual({
      tags: TAGS.slice(0, 50),
      more: "Show 50 more",
    });
    await reveal("[data-library-tags-more]");
    await capture("tag-facet");
    await tap("[data-library-tags-more]", "Show 50 more");
    const shownMore = await waitForDevice(tagFacet, {
      ready: ({ tags }) => tags.length === 100,
      what: "Show 50 more to render 50 more tags",
    });
    expect(shownMore.more).toBe("Show 20 more");
    await filterTags("site 11");
    const site11 = TAGS.filter((tag) => tag.includes("site 11"));
    const filtered = await waitForDevice(tagFacet, {
      ready: ({ tags }) => tags.length === site11.length,
      what: "the tag filter to keep the tags that match it",
    });
    expect({ tags: filtered.tags, more: filtered.more }).toEqual({
      tags: site11,
      more: null,
    });
    await reveal('[data-library-tag="field site 115"]');
    await tap('[data-library-tag="field site 115"]', "field site 115");
    await sheetAt(null, null, "the choice of a tag to close the sheet");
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
    await sheetAt("half", 0.5, "the details of the paper at half height");
    await capture("tapped-row");
    await reveal(`[data-query-papers-row="${BARE.item}"]`);
    await tap("[data-query-papers-row]", BARE.title);
    await shown(BARE.item, BARE.title);
    await dragSheet(0.1);
    await sheetAt("full", null, "a drag up to show the details in full");
    await capture("details-full");
    await dragSheet(0.95);
    const dragged = await sheetAt(
      null,
      null,
      "a drag down past the middle to close the details",
    );
    expect(dragged.prompt, "the drag opens no command palette").toBe(false);
    await tap("[data-query-papers-row]", NOTED.title);
    await sheetAt("half", 0.5, "the details to open again at half height");
    await adb(["shell", "input", "keyevent", "KEYCODE_BACK"]);
    const left = await sheetAt(null, null, "Back to close the details");
    expect(left.view, "Back leaves the Library View open").toBe(LIBRARY_VIEW);

    await tap("[data-query-papers-row]", LONG.title.slice(0, 30));
    await shown(LONG.item, LONG.title);
    const actions = await cardActionsInView("for a long title");
    await capture("long-title");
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
        await cardActionsInView(`at ${width}x${height}`);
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
      }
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
      await cardActionsInView("on a phone on its side");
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
      await inObsidian(({ app }, { theme }) => app.changeTheme(theme), {
        theme,
      });
    }
    await sheetAt("half", 0.5, "the details to return to their sheet upright");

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

    await waitForDevice(
      () =>
        inObsidian(({ all }) => {
          const shown = all(".notice");
          for (const notice of shown) notice.click();
          return shown.length;
        }, undefined),
      {
        ready: (shown) => shown === 0,
        what: "the notices of the PDF mark taps to close",
      },
    );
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
      await waitForDevice(treeToggle, {
        ready: (size) => size !== null,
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
