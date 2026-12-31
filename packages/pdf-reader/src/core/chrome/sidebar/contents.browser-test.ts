import type { PdfEngine, PdfReader } from "#/core/index.ts";
import type { TestHost } from "#test/host.ts";
import type { Mounted } from "#test/reader.ts";

import {
  focusIn,
  frames,
  markedRow,
  mountAt,
  OUTLINE,
  partsIn,
  press,
  ready,
  row,
  searchFor,
  shownPart,
  textOf,
  titles,
} from "#test/list.ts";
import {
  fixtureSource,
  installStyles,
  stateWhere,
  testEngine,
  until,
  within,
} from "#test/reader.ts";

export interface ContentsReport {
  readonly outlineChanges: {
    readonly marked: string | null;
    readonly shorter: readonly string[];
    readonly folded: readonly string[];
    readonly replaced: readonly string[];
    readonly takenBack: string | null;
    readonly offeredAgain: readonly string[];
    readonly closed: boolean;
    readonly thrown: readonly string[];
  };
  readonly menu: {
    readonly open: Readonly<Record<string, boolean>>;
    readonly collapsed: readonly string[];
    readonly whileCollapsed: Readonly<Record<string, boolean>>;
    readonly shownSection: readonly string[];
    readonly focus: string | null;
    readonly expanded: readonly string[];
  };
  readonly follows: { readonly inPane: boolean; readonly inCard: boolean };
  readonly none: { readonly text: string | null; readonly panel: string };
  readonly nothingFound: {
    readonly text: string | null;
    readonly rows: readonly string[];
    readonly focus: string | null;
  };
  readonly firstByArrow: string | null;
  readonly pressedOnLastPage: string | null;
  readonly address: {
    readonly opened: readonly string[];
    readonly pageIndex: number;
  };
}

const PANE = "width: 1000px; height: 420px;";

async function openContents(mounted: Mounted): Promise<PdfReader> {
  const reader = await ready(mounted);
  reader.set({
    sidebar: { open: true, panel: "outline", width: 240, place: "beside" },
  });
  await shownPart(reader.root, "outline-item");
  return reader;
}

async function outlineChanges(
  engine: PdfEngine,
): Promise<ContentsReport["outlineChanges"]> {
  const thrown: string[] = [];
  // The notice of the browser about a ResizeObserver loop has no error.
  const onError = ({ error, message }: ErrorEvent) => {
    if (error) thrown.push(message);
  };
  window.addEventListener("error", onError);
  using mounted = mountAt(engine, PANE);
  const reader = await openContents(mounted);
  const offer = async (outline: Parameters<PdfReader["offerOutline"]>[0]) => {
    reader.offerOutline(outline);
    await frames(3);
    return titles(reader);
  };
  const markLast = async () => {
    await reader.navigate({ pageIndex: 5 });
    await frames(3);
    return markedRow(reader);
  };
  const marked = await markLast();
  const shorter = await offer(OUTLINE.slice(0, 1));
  await offer(OUTLINE);
  await markLast();
  row(reader, "Methods")
    ?.querySelector<HTMLElement>("[data-zpr-part='fold']")
    ?.click();
  await frames(2);
  const folded = titles(reader);
  const inside = { title: "Inside", pageIndex: 1, top: null, items: [] };
  const replaced = await offer([
    { title: "Preface", pageIndex: 0, top: null, items: [] },
    { title: "Part", pageIndex: 1, top: null, items: [inside] },
  ]);
  await offer(OUTLINE);
  await markLast();
  await offer(null);
  const takenBack = textOf(reader.root, "list-empty");
  const offeredAgain = await offer(OUTLINE);
  partsIn(reader.root, "list-close")[0]?.click();
  await frames(3);
  window.removeEventListener("error", onError);
  return {
    marked,
    shorter,
    folded,
    replaced,
    takenBack,
    offeredAgain,
    closed: partsIn(reader.root, "sidebar").length === 0,
    thrown,
  };
}

async function openMenu(
  { root }: PdfReader,
  { menus }: TestHost,
): Promise<Record<string, boolean>> {
  const { length } = menus;
  partsIn(root, "contents-more")[0]!.click();
  await until("the menu", () => menus.length > length);
  return Object.fromEntries(
    menus.at(-1)!.map(({ id, disabled }) => [id, disabled !== true]),
  );
}

async function menu(engine: PdfEngine): Promise<ContentsReport["menu"]> {
  using mounted = mountAt(engine, PANE);
  const { host } = mounted;
  const reader = await openContents(mounted);
  await reader.navigate({ pageIndex: 3 });
  await until("the section", () =>
    Boolean(markedRow(reader)?.includes("Sampling")),
  );
  const choose = async (id: string) => {
    host.choose(id);
    await frames(2);
    return titles(reader);
  };
  const open = await openMenu(reader, host);
  const collapsed = await choose("collapse-all");
  const whileCollapsed = await openMenu(reader, host);
  const shownSection = await choose("show-section");
  const focus = document.activeElement!.textContent;
  await openMenu(reader, host);
  await choose("collapse-all");
  await openMenu(reader, host);
  const expanded = await choose("expand-all");
  return { open, collapsed, whileCollapsed, shownSection, focus, expanded };
}

const LONG = Array.from({ length: 48 }, (_, at) => ({
  title: `Section ${at + 1}`,
  pageIndex: Math.floor(at / 6),
  top: null,
  items: [],
}));

async function follows(
  engine: PdfEngine,
  style: string,
  options?: Parameters<typeof mountAt>[2],
): Promise<boolean> {
  using mounted = mountAt(engine, style, options);
  const reader = await openContents(mounted);
  reader.offerOutline(LONG);
  await until("the long outline", () => titles(reader).length === LONG.length);
  await reader.navigate({ pageIndex: 5 });
  await until("the mark", () => markedRow(reader)?.includes("36") === true);
  await frames(2);
  const box = partsIn(reader.root, "outline")[0]!.getBoundingClientRect();
  const marked = row(reader, "Section 36").getBoundingClientRect();
  return marked.top >= box.top && marked.bottom <= box.bottom;
}

async function none(engine: PdfEngine): Promise<ContentsReport["none"]> {
  using mounted = mountAt(engine, PANE);
  const reader = await openContents(mounted);
  reader.offerOutline(null);
  await shownPart(reader.root, "list-empty");
  const text = textOf(reader.root, "list-empty");
  partsIn(reader.root, "list-empty-action")[0]!.click();
  await shownPart(reader.root, "thumbnail");
  return { text, panel: reader.state.get().sidebar.panel };
}

async function nothingFound(
  engine: PdfEngine,
): Promise<ContentsReport["nothingFound"]> {
  using mounted = mountAt(engine, PANE);
  const reader = await openContents(mounted);
  searchFor(reader, "zebra");
  await shownPart(reader.root, "list-empty");
  const text = textOf(reader.root, "list-empty");
  const action = partsIn(reader.root, "list-empty-action")[0]!;
  action.focus();
  action.click();
  await frames(2);
  return { text, rows: titles(reader), focus: focusIn() };
}

async function firstByArrow(engine: PdfEngine): Promise<string | null> {
  using mounted = mountAt(engine, PANE);
  const reader = await openContents(mounted);
  const field = searchFor(reader, "samp");
  await until("the hit", () => titles(reader).length === 2);
  press(field, "ArrowDown");
  return document.activeElement!.textContent;
}

/** Nothing can bring a line near the end of the last page to the upper edge. */
async function pressedOnLastPage(engine: PdfEngine): Promise<string | null> {
  using mounted = mountAt(engine, PANE);
  const reader = await openContents(mounted);
  const onLastPage = (title: string, top: number | null) => ({
    title,
    pageIndex: 7,
    top,
    items: [],
  });
  reader.offerOutline([
    onLastPage("Appendix", null),
    onLastPage("Thanks", 160),
    onLastPage("Sources", 80),
  ]);
  await until("the three entries", () => titles(reader).length === 3);
  row(reader, "Thanks").click();
  await within(
    "the last page",
    stateWhere(reader, ({ pageIndex }) => pageIndex === 7),
  );
  await within("settled at the end", reader.settled());
  await frames(3);
  return markedRow(reader);
}

async function address(engine: PdfEngine): Promise<ContentsReport["address"]> {
  using mounted = mountAt(engine, PANE, {
    source: fixtureSource("pdf-reader/chrome.pdf"),
  });
  const reader = await openContents(mounted);
  row(reader, "Project site").click();
  await frames(2);
  return {
    opened: [...mounted.host.opened],
    pageIndex: reader.state.get().pageIndex,
  };
}

export async function run(): Promise<ContentsReport> {
  installStyles();
  using engine = testEngine();
  return {
    outlineChanges: await outlineChanges(engine),
    menu: await menu(engine),
    follows: {
      inPane: await follows(engine, PANE),
      inCard: await follows(engine, `${PANE} transform: scale(0.5);`, {
        kind: "canvas",
      }),
    },
    none: await none(engine),
    nothingFound: await nothingFound(engine),
    firstByArrow: await firstByArrow(engine),
    pressedOnLastPage: await pressedOnLastPage(engine),
    address: await address(engine),
  };
}
