import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";

import type { ListReport } from "./list.browser-test.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

let listRun: Promise<ListReport> | null = null;

const trial = async () => {
  listRun ??= runInElectron({
    entry: resolve(import.meta.dirname, "list.browser-test.ts"),
    name: "pdfReaderListTrial",
    marker: "PDF_READER_LIST_RESULT",
    focused: true,
    plugins: [binaryAssets],
    alias: readerAlias,
    timeoutMs: 120_000,
  }) as Promise<ListReport>;
  const report = await listRun;
  onTestFailed(() => {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  });
  return report;
};

const ROWS = ["Introduction", "Methods", "Sampling", "Analyse", "Résultats"];

it.skipIf(!testElectron)(
  "opens the list beside the paper of a wide pane from the header, folds and searches the contents, goes to an entry and keeps the list, and closes a list over the paper",
  async () => {
    const { wide } = await trial();
    expect(wide.opened.at).toBe("docked");
    expect(wide.paperNarrower).toBe(true);
    expect(wide.lineMovedPoints).toBeLessThan(3);
    expect(wide.tabByArrow).toBe("outline");
    expect(wide.rows).toEqual(ROWS);
    expect(wide.folded).toEqual(["Introduction", "Methods", "Résultats"]);
    expect(wide.unfoldedByKey).toEqual(ROWS);
    expect(wide.afterPress).toEqual({
      at: "docked",
      focus: "outline-item",
      pageIndex: 3,
    });
    expect(wide.marked).toContain("Résultats");
    expect(wide.found).toEqual(["Methods", "Analyse"]);
    expect(wide.foundParts).toEqual(["Analyse"]);
    expect(wide.searchCleared).toMatchObject({ at: "docked", query: "" });
    expect(wide.left).toEqual({ at: "docked", focus: "scroller" });
    expect(wide.unpinned.at).toBe("floating");
    expect(wide.scaleToBeforeOpen).toBeCloseTo(1, 6);
    expect(wide.overAfterPress).toEqual({
      at: null,
      focus: "scroller",
      pageIndex: 0,
    });
    expect(wide.edgeMovedPointsByPane).toBeLessThan(2);
    expect(wide.cornerButton).toBe(true);
  },
  150_000,
);

it.skipIf(!testElectron)(
  "keeps the contents while the search of the host loads, and then finds the words typed before it, with no accents",
  async () => {
    const { searchBeforeFindWords } = await trial();
    expect(searchBeforeFindWords).toEqual({
      typed: ["resultats", ...ROWS],
      found: ["Résultats"],
    });
  },
  150_000,
);

it.skipIf(!testElectron)(
  "draws the pictures of the pages near the part in sight one at a time, releases the others and what was decoded for each, and walks the pages by keys",
  async () => {
    const { pages } = await trial();
    expect(pages.count).toBe(8);
    expect(pages.paintedAtTheTop).toContain(0);
    expect(pages.paintedAtTheTop).not.toContain(7);
    expect(pages.paintedAtTheEnd).toContain(7);
    expect(pages.paintedAtTheEnd).not.toContain(0);
    expect(new Set(pages.topWidthsAtTheEnd)).toEqual(new Set([0]));
    expect(pages.decodedPagesAtTheEnd).toContain(0);
    expect(pages.decodedPagesAtTheEnd).not.toContain(7);
    expect(pages.drawnAtOnce).toBe(1);
    expect(pages.byKeys).toEqual({ focus: "3", pageIndex: 2 });
  },
  150_000,
);

it.skipIf(!testElectron)(
  "opens the list in a sheet of a narrow pane, and closes it by a pull down, by an entry and by Escape, with the focus back on its button",
  async () => {
    const { narrow } = await trial();
    const closed = { at: null, focus: "browse" };
    expect(narrow.opened.at).toBe("sheet");
    expect(narrow.pulledDown).toEqual(closed);
    expect(narrow.afterPress).toEqual({ ...closed, pageIndex: 2 });
    expect(narrow.escaped).toEqual(closed);
  },
  150_000,
);

it.skipIf(!testElectron)(
  "shows a pulled width at once, keeps it at the release, takes it back by Escape with the list still open, gives the first width at a double press, and follows the pointer in a right-to-left layout",
  async () => {
    const { pull } = await trial();
    expect(pull).toEqual({
      during: { shown: 330, kept: 240 },
      takenBack: { shown: 240, kept: 240 },
      done: { shown: 300, kept: 300 },
      stillOpen: "docked",
      doublePressed: 280,
      rightToLeft: 300,
    });
  },
  150_000,
);

it.skipIf(!testElectron)(
  "keeps the tab of an extension mounted through each place of the list, and changes no form while the person writes in it",
  async () => {
    const { extension } = await trial();
    expect(extension).toEqual({
      mounts: 1,
      unmounts: 0,
      forms: ["wide", "narrow"],
      places: ["docked", "floating", "docked", "floating", "sheet"],
      placeWhileWriting: "floating",
      text: "a note",
    });
  },
  150_000,
);

it.skipIf(!testElectron)(
  "opens a tab by its key, closes the list by the key of the open tab, and leaves the letters to a field",
  async () => {
    const { keys } = await trial();
    expect(keys).toEqual({
      opened: { at: "docked", focus: "tab", panel: "outline" },
      typed: "outline",
      changed: "thumbnails",
      closed: { at: null, focus: "scroller" },
    });
  },
  150_000,
);

it.skipIf(!testElectron)(
  "raises the sheet of a narrow pane by a pull up and for the search field of a touch screen, and follows the pointer in a card of half the size",
  async () => {
    const { risen } = await trial();
    expect(risen).toEqual({
      half: 300,
      byPull: 552,
      byField: 552,
      pulledInCard: 80,
    });
  },
  150_000,
);

it.skipIf(!testElectron)(
  "keeps the focus in the list when a change of width moves it between the side and the sheet",
  async () => {
    const { formFocus } = await trial();
    expect(formFocus).toEqual({
      tab: [true, true],
      "list-close": [true, true],
      "contents-search": [true, true],
      "contents-more": [true, true],
    });
  },
  150_000,
);

it.skipIf(!testElectron)(
  "puts the pin and Close of the narrowest list on a line of their own when the tabs for a finger need the first",
  async () => {
    const { fullHead } = await trial();
    expect(fullHead).toEqual({ covered: [], rows: 2 });
  },
  150_000,
);

it.skipIf(!testElectron)(
  "answers a finger on 44 px at the edge and at the arrow of an entry, and a mouse on the row beside the title",
  async () => {
    const { targets } = await trial();
    expect(targets.mouse.edge).toBe(8);
    expect(targets.mouse.fold).toEqual([24, 25]);
    expect(targets.finger.edge).toBeGreaterThanOrEqual(44);
    expect(Math.min(...targets.finger.fold)).toBeGreaterThanOrEqual(44);
  },
  150_000,
);

it.skipIf(!testElectron)(
  "tells in the list why it cannot be pinned when the pin is pressed in a pane with no room, until there is room",
  async () => {
    const { noRoom } = await trial();
    expect(noRoom).toEqual({
      before: null,
      pressed: "Widen the view to pin",
      place: "over",
      focus: "list-pin",
      widened: null,
      narrowAgain: null,
    });
  },
  150_000,
);

it.skipIf(!testElectron)(
  "opens the list of a phone in the sheet of the host, and closes it when a page is chosen",
  async () => {
    const { phone } = await trial();
    expect(phone).toEqual({
      opened: true,
      tabByArrow: "outline",
      pageIndex: 2,
      open: false,
      focus: "browse",
    });
  },
  150_000,
);
