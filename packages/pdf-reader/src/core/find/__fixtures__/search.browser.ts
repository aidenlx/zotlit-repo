import type { PdfEngine, PdfReader } from "#/core/index.ts";

import { bytesSource, linesPdf } from "#test/pdf.ts";
import {
  frame,
  installStyles,
  mountFixture,
  observeFor,
  pagesOf,
  part,
  stateWhere,
  testEngine,
  until,
  within,
} from "#test/reader.ts";

interface Listed {
  readonly groups: readonly string[];
  readonly hits: readonly string[];
}

interface Composition {
  readonly query: string;
  readonly field: string;
  readonly current: number | undefined;
  readonly open: boolean;
}

export interface SearchReport {
  readonly canvas: readonly {
    readonly scale: number;
    readonly aboveBar: boolean;
    readonly secondPage: boolean;
  }[];
  readonly wide: {
    readonly focusInField: boolean;
    readonly list: Listed;
    readonly third: number | undefined;
    readonly focusOnPaper: boolean;
    readonly open: boolean;
    readonly fourth: number | undefined;
    readonly moved: { readonly near: boolean; readonly far: boolean };
    readonly page: number;
    readonly selected: string;
  };
  readonly afterJump: Readonly<
    Record<
      "history" | "link",
      {
        readonly open: boolean;
        readonly page: number;
        readonly find: readonly [current: number, total: number] | null;
        readonly list: Listed;
        readonly marked: string | null;
      }
    >
  >;
  readonly long: {
    readonly panelHeight: number;
    readonly folded: {
      readonly list: boolean;
      readonly markIsCovered: boolean;
    };
    readonly currentIsClear: boolean;
    readonly turned: readonly string[];
    readonly focusAfter: Readonly<
      Record<"escape" | "close" | "recent" | "clearRecent", string | undefined>
    >;
  };
  readonly inNote: {
    readonly opened: {
      readonly panelIsInSight: boolean;
      readonly movedFar: boolean;
    };
  } & Readonly<
    Record<
      "inSight" | "outOfSight",
      { readonly hasList: boolean; readonly markIsInSight: boolean }
    >
  >;
  readonly small: {
    readonly typed: readonly string[];
    readonly list: Listed;
    readonly composing: Composition;
    readonly composed: string;
    readonly listAfterHit: boolean;
    readonly listAfterField: boolean;
  };
  readonly offered: {
    readonly first: Listed;
    readonly staleIsStopped: boolean;
    readonly gone: Listed;
    readonly shownPage: number;
  };
}

const line = (text: string) => ({ text, size: 11 });

const paper = () =>
  bytesSource(
    "rivers.pdf",
    linesPdf([
      [
        line("Rivers carry sand to the sea."),
        line("1 Methods"),
        line("We weigh the sand of each river."),
        line("The sand dries for a day."),
      ],
      [line("Nothing here speaks of it.")],
      [line("2 Results"), line("The sand of the old river is fine.")],
      [line("References"), line("A book on sand.")],
    ]),
  );

const longPaper = () =>
  bytesSource(
    "sands.pdf",
    linesPdf(
      ["Sea", "Lake"].map((name) => [
        line(name),
        ...Array.from({ length: 40 }, (_, row) =>
          line(`Row ${row} of the long table of the ${name} has sand.`),
        ),
      ]),
    ),
  );

const LONG_OUTLINE = [
  { title: "Sea", pageIndex: 0, top: null, items: [] },
  { title: "Lake", pageIndex: 1, top: null, items: [] },
];

const OUTLINE = [
  { title: "1 Methods", pageIndex: 0, top: 600, items: [] },
  { title: "2 Results", pageIndex: 2, top: null, items: [] },
  { title: "References", pageIndex: 3, top: null, items: [] },
];

const texts = (reader: PdfReader, name: string): string[] =>
  Array.from(
    reader.root.querySelectorAll(`[data-zpr-part="${name}"]`),
    ({ textContent }) => textContent,
  );

const listed = (reader: PdfReader): Listed => ({
  groups: texts(reader, "search-group"),
  hits: texts(reader, "search-hit"),
});

const current = (reader: PdfReader) => reader.state.get().find.result?.current;

const press = (reader: PdfReader, name: string, at = 0) => {
  const button = reader.root.querySelectorAll<HTMLElement>(
    `[data-zpr-part="${name}"]`,
  )[at]!;
  button.focus();
  button.click();
};

async function openPaper(
  engine: PdfEngine,
  width: number,
  { source, outline } = { source: paper(), outline: OUTLINE },
) {
  const mounted = mountFixture(engine, { source });
  mounted.element.style.width = `${width}px`;
  const { reader } = mounted;
  await within("ready", reader.whenReady());
  await within("settled", reader.settled());
  reader.offerOutline(outline);
  return mounted;
}

async function openSearch(reader: PdfReader): Promise<void> {
  press(reader, "search");
  await until("the field", () => texts(reader, "search-field").length === 1);
}

async function ask(reader: PdfReader, query: string): Promise<void> {
  reader.set({ find: { query } });
  await within(
    "the matches",
    stateWhere(reader, ({ find }) => find.phase === "found"),
  );
  await until("the list", () => texts(reader, "search-hit").length > 0);
}

async function search(reader: PdfReader, query: string): Promise<void> {
  await openSearch(reader);
  await ask(reader, query);
}

async function typeWithinOneFrame(reader: PdfReader, words: string): Promise<string[]> {
  await openSearch(reader);
  const field = part<HTMLInputElement>(reader, "search-field");
  for (const character of words) {
    field.value += character;
    field.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await Promise.resolve();
  }
  await until("the matches", () => texts(reader, "search-hit").length > 0);
  return [field.value, reader.state.get().find.query];
}

function compose(reader: PdfReader, letters: string): Composition {
  const field = part<HTMLInputElement>(reader, "search-field");
  field.dispatchEvent(new CompositionEvent("compositionstart"));
  field.value += letters;
  field.dispatchEvent(new InputEvent("input", { bubbles: true }));
  for (const key of ["Enter", "Escape"])
    field.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, isComposing: true }),
    );
  const { query, open } = reader.state.get().find;
  const during = { query, open, field: field.value, current: current(reader) };
  field.dispatchEvent(new CompositionEvent("compositionend"));
  return during;
}

async function wideSearch(engine: PdfEngine): Promise<SearchReport["wide"]> {
  using mounted = await openPaper(engine, 1100);
  const { reader } = mounted;
  await search(reader, "sand");
  const focused = () => document.activeElement;
  const focusInField = focused() === part(reader, "search-field");
  const list = listed(reader);
  const top = () => reader.container.scrollTop;
  const start = top();
  press(reader, "search-hit", 2);
  const third = current(reader);
  const near = top() !== start;
  const focusOnPaper = focused() === pagesOf(reader);
  const { open } = reader.state.get().find;
  reader.command("find-next");
  await until("the match on another page", () => top() !== start);
  await within("settled", reader.settled());
  const selected = () =>
    reader.container.querySelector(".page .highlight.selected");
  await until("the selected match", () => selected() !== null);
  return {
    focusInField,
    list,
    third,
    focusOnPaper,
    open,
    fourth: current(reader),
    moved: { near, far: top() !== start },
    page: reader.state.get().pageIndex,
    selected: selected()!.closest(".page")!.getAttribute("data-page-number")!,
  };
}

async function searchThenJump(
  engine: PdfEngine,
  by: "history" | "link",
): Promise<SearchReport["afterJump"]["link"]> {
  using mounted = await openPaper(engine, 1100);
  const { reader } = mounted;
  await search(reader, "sand");
  press(reader, "search-hit", 1);
  await within(by, reader.navigate("#page=4&offset=0,792,0", by));
  await within("settled", reader.settled());
  const { find, pageIndex } = reader.state.get();
  if (find.open) press(reader, "search-field");
  await frame();
  return {
    open: find.open,
    page: pageIndex,
    find: find.result && [find.result.current, find.result.total],
    list: listed(reader),
    marked:
      reader.root.querySelector('[data-zpr-part="search-hit"][aria-current]')
        ?.textContent ?? null,
  };
}

const selectedMark = (reader: PdfReader) =>
  reader.container.querySelector(".page .highlight.selected")!;

async function canvasMatch(
  engine: PdfEngine,
  scale: number,
  target: "aboveBar" | "secondPage",
) {
  const compact = target === "aboveBar";
  using mounted = mountFixture(engine, { source: longPaper(), kind: "canvas" });
  const { reader, element } = mounted;
  element.style.width = compact ? "438px" : "598px";
  element.style.height = compact ? "318px" : "418px";
  element.style.transformOrigin = "top left";
  element.style.transform = `scale(${scale})`;
  await within("ready", reader.whenReady());
  await within("settled", reader.settled());
  if (!compact) {
    await reader.navigate({ pageIndex: 1 });
    await within("page two", reader.whenRendered(1));
    await reader.navigate({ pageIndex: 0 });
    await within("back at the top", reader.settled());
  }
  await search(reader, "sand");
  const index = compact ? 37 : 45;
  await until(
    "the match in the list",
    () => texts(reader, "search-hit").length > index,
  );
  press(reader, "search-hit", index);
  await until(
    "the chosen match",
    () => current(reader) === index + 1 && selectedMark(reader) !== null,
  );
  await frame();
  const mark = selectedMark(reader).getBoundingClientRect();
  const pane = reader.container.getBoundingClientRect();
  const bottom = compact
    ? part(reader, "bar").getBoundingClientRect().top
    : pane.bottom;
  return mark.top >= pane.top && mark.bottom <= bottom;
}

async function longSearch(engine: PdfEngine): Promise<SearchReport["long"]> {
  using mounted = await openPaper(engine, 700, {
    source: longPaper(),
    outline: LONG_OUTLINE,
  });
  const { reader, host } = mounted;
  const focused = () => {
    const element = document.activeElement as HTMLElement;
    return element === pagesOf(reader) ? "pages" : element.dataset.zprPart;
  };
  await search(reader, "sand");
  const panel = () => part(reader, "search-panel").getBoundingClientRect();
  const panelHeight = panel().height;

  reader.command("find-next");
  for (let step = 0; step < 20; step++) reader.command("find-next");
  await frame();
  const mark = selectedMark(reader).getBoundingClientRect();
  const folded = {
    list: texts(reader, "search-list").length === 1,
    markIsCovered: mark.right > panel().left && mark.bottom > panel().top,
  };
  for (let step = 0; step < 15; step++) reader.command("find-previous");
  press(reader, "search-field");
  await frame();
  const row = reader.root.querySelector("[aria-current]")!;
  const { left, top } = row.getBoundingClientRect();
  const currentIsClear = row.contains(
    document.elementFromPoint(left + 20, top + 4),
  );

  press(reader, "search-group", 1);
  await frame();
  press(reader, "search-group", 1);
  await frame();
  press(reader, "search-options");
  host.choose("allFolded");
  await frame();
  const turned = Array.from(
    reader.root.querySelectorAll('[data-zpr-part="search-group"]'),
    (group) => group.getAttribute("aria-expanded")!,
  );

  press(reader, "search-next");
  reader.command("escape");
  await frame();
  const escape = focused();
  await search(reader, "sand");
  press(reader, "search-close");
  await frame();
  const close = focused();
  press(reader, "search");
  await frame();
  const clearField = async () => {
    reader.set({ find: { query: "" } });
    await frame();
  };
  await clearField();
  const again = reader.root.querySelector<HTMLElement>(
    '[data-zpr-part="search-recent"] > button',
  )!;
  again.focus();
  again.click();
  await frame();
  const recent = focused();
  await clearField();
  press(reader, "search-recent-clear");
  await frame();
  return {
    panelHeight,
    folded,
    currentIsClear,
    turned,
    focusAfter: { escape, close, recent, clearRecent: focused() },
  };
}

async function searchInNote(
  engine: PdfEngine,
): Promise<SearchReport["inNote"]> {
  using mounted = await openPaper(engine, 700);
  const { reader, element } = mounted;
  const note = document.createElement("div");
  note.style.cssText = "height: 600px; overflow-y: auto;";
  element.replaceWith(note);
  note.append(element);
  element.style.margin = "400px 0";
  const isInSight = (shown: Element) => {
    const { top, bottom } = shown.getBoundingClientRect();
    const view = note.getBoundingClientRect();
    return top >= view.top && bottom <= view.bottom;
  };
  part(reader, "search").scrollIntoView({ block: "end" });
  const buttonInView = note.scrollTop;
  await openSearch(reader);
  const opened = {
    panelIsInSight: isInSight(part(reader, "search-panel")),
    movedFar: Math.abs(note.scrollTop - buttonInView) > 100,
  };
  await ask(reader, "sand");
  await within("settled", reader.settled());
  const choose = async (scrollTop: number) => {
    note.scrollTop = scrollTop;
    await frame();
    press(reader, "search-hit");
    await within("settled after the choice", reader.settled());
    await observeFor(200, "Chromium follows the field when the list folds");
    return {
      hasList: texts(reader, "search-list").length === 1,
      markIsInSight: isInSight(selectedMark(reader)),
    };
  };
  const inSight = await choose(buttonInView);
  press(reader, "search-field");
  await until("the list", () => texts(reader, "search-hit").length > 0);
  const outOfSight = await choose(buttonInView + 400);
  note.remove();
  return { opened, inSight, outOfSight };
}

async function smallSearch(engine: PdfEngine): Promise<SearchReport["small"]> {
  using mounted = await openPaper(engine, 400);
  const { reader } = mounted;
  const typed = await typeWithinOneFrame(reader, "sand");
  const list = listed(reader);
  const hasList = () => texts(reader, "search-list").length === 1;
  const composing = compose(reader, " dries");
  const composed = reader.state.get().find.query;
  await until("the match of it", () => texts(reader, "search-hit").length === 1);
  press(reader, "search-hit");
  await frame();
  const listAfterHit = hasList();
  press(reader, "search-field");
  await frame();
  return {
    typed,
    list,
    composing,
    composed,
    listAfterHit,
    listAfterField: hasList(),
  };
}

const STALE = "old";

async function offeredSearch(
  engine: PdfEngine,
): Promise<SearchReport["offered"]> {
  using mounted = await openPaper(engine, 1100);
  const { reader } = mounted;
  const signals: AbortSignal[] = [];
  const contribution = reader.contribute("search", {
    id: "comments",
    name: "Comments",
    search: ({ text }, signal) => {
      signals.push(signal);
      if (text === STALE) return new Promise(() => {});
      return Promise.resolve([
        {
          id: "1",
          label: "Comment",
          text: `Which ${text} is this?`,
          matches: [[6, 6 + text.length]],
          color: null,
          target: { pageIndex: 3, rects: [[72, 580, 200, 600]] },
        },
      ]);
    },
  });
  await search(reader, "sand");
  await until(
    "the comment",
    () => texts(reader, "search-offered").length === 1,
  );
  const first = {
    groups: texts(reader, "search-group").slice(0, 2),
    hits: texts(reader, "search-offered"),
  };
  press(reader, "search-offered");
  await within(
    "the page of the comment",
    stateWhere(reader, ({ pageIndex }) => pageIndex > 0),
  );
  const shownPage = reader.state.get().pageIndex;
  press(reader, "search-field");
  reader.set({ find: { query: STALE } });
  await until("the second question", () => signals.length === 2);
  reader.set({ find: { query: "river" } });
  await until(
    "the comment of the third question",
    () => texts(reader, "search-offered").length === 1,
  );
  const staleIsStopped = signals[1]!.aborted;
  contribution[Symbol.dispose]();
  await frame();
  return {
    first,
    staleIsStopped,
    gone: {
      groups: texts(reader, "search-group").slice(0, 1),
      hits: texts(reader, "search-offered"),
    },
    shownPage,
  };
}

export async function run(): Promise<SearchReport> {
  installStyles();
  using engine = testEngine();
  const canvas = [];
  for (const scale of [0.5, 1.5]) {
    canvas.push({
      scale,
      aboveBar: await canvasMatch(engine, scale, "aboveBar"),
      secondPage: await canvasMatch(engine, scale, "secondPage"),
    });
  }
  return {
    canvas,
    wide: await wideSearch(engine),
    afterJump: {
      history: await searchThenJump(engine, "history"),
      link: await searchThenJump(engine, "link"),
    },
    long: await longSearch(engine),
    inNote: await searchInNote(engine),
    small: await smallSearch(engine),
    offered: await offeredSearch(engine),
  };
}
