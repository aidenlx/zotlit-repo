import type { ContentNode } from "#/core/extensions/contribution.ts";
import type { PdfEngine, PdfReader } from "#/core/index.ts";
import type { PDFPageProxy } from "#/pdfjs.ts";
import type { Mounted } from "#test/reader.ts";

import { oneOfEach } from "#test/contributions.ts";
import { testHost } from "#test/host.ts";
import {
  fixtureSource,
  frame,
  installStyles,
  mountFixture,
  stateWhere,
  testEngine,
  topEdge,
  until,
  within,
} from "#test/reader.ts";

const PDF = "pdf-reader/navigation.pdf";

const OUTLINE = [
  { title: "Introduction", pageIndex: 0, top: null, items: [] },
  {
    title: "Methods",
    pageIndex: 2,
    top: null,
    items: [
      { title: "Sampling", pageIndex: 3, top: null, items: [] },
      { title: "Analyse", pageIndex: 4, top: null, items: [] },
    ],
  },
  { title: "Résultats", pageIndex: 5, top: null, items: [] },
];

interface Seen {
  readonly at: string | null;
  readonly focus: string | null;
}

export interface ListReport {
  readonly wide: {
    readonly opened: Seen;
    readonly paperNarrower: boolean;
    readonly lineMovedPoints: number;
    readonly tabByArrow: string | null;
    readonly rows: readonly string[];
    readonly folded: readonly string[];
    readonly unfoldedByKey: readonly string[];
    readonly afterPress: Seen & { readonly pageIndex: number };
    readonly marked: string | null;
    readonly found: readonly string[];
    readonly foundParts: readonly string[];
    readonly searchCleared: Seen & { readonly query: string };
    readonly left: Seen;
    readonly unpinned: Seen;
    readonly scaleToBeforeOpen: number;
    readonly overAfterPress: Seen & { readonly pageIndex: number };
    readonly edgeMovedPointsByPane: number;
    readonly cornerButton: boolean;
  };
  readonly searchBeforeFindWords: {
    readonly typed: readonly string[];
    readonly found: readonly string[];
  };
  readonly pages: {
    readonly count: number;
    readonly paintedAtTheTop: readonly number[];
    readonly paintedAtTheEnd: readonly number[];
    readonly topWidthsAtTheEnd: readonly number[];
    readonly decodedPagesAtTheEnd: readonly number[];
    readonly drawnAtOnce: number;
    readonly byKeys: {
      readonly focus: string | null;
      readonly pageIndex: number;
    };
  };
  readonly narrow: {
    readonly opened: Seen;
    readonly pulledDown: Seen;
    readonly afterPress: Seen & { readonly pageIndex: number };
    readonly escaped: Seen;
  };
  readonly pull: {
    readonly during: { readonly shown: number; readonly kept: number };
    readonly takenBack: { readonly shown: number; readonly kept: number };
    readonly done: { readonly shown: number; readonly kept: number };
    readonly stillOpen: string | null;
  };
  readonly extension: {
    readonly mounts: number;
    readonly unmounts: number;
    readonly forms: readonly string[];
    readonly places: readonly (string | null)[];
    readonly placeWhileWriting: string | null;
    readonly text: string;
  };
  readonly phone: {
    readonly opened: boolean;
    readonly tabByArrow: string | null;
    readonly pageIndex: number;
    readonly open: boolean;
    readonly focus: string | null;
  };
}

const partsIn = (root: ParentNode, name: string) => [
  ...root.querySelectorAll<HTMLElement>(`[data-zpr-part="${name}"]`),
];

async function shownPart(root: ParentNode, name: string): Promise<HTMLElement> {
  await until(`the part ${name}`, () => partsIn(root, name).length > 0);
  return partsIn(root, name)[0]!;
}

function focusIn(): string | null {
  const { activeElement } = document;
  const part = activeElement?.closest<HTMLElement>("[data-zpr-part]");
  return part?.dataset.zprPart ?? null;
}

const seen = ({ root }: PdfReader): Seen => ({
  at: partsIn(root, "sidebar")[0]?.dataset.at ?? null,
  focus: focusIn(),
});

const titles = ({ root }: PdfReader) =>
  partsIn(root, "outline-item").map(
    (row) => row.querySelector(".tree-item-inner")!.textContent,
  );

const row = ({ root }: PdfReader, title: string) =>
  partsIn(root, "outline-item").find((element) =>
    element.textContent.includes(title),
  )!;

async function tabByArrow(root: ParentNode): Promise<string | null> {
  const openTab = () =>
    partsIn(root, "tab").find(({ dataset }) => dataset.active === "");
  const first = openTab()!;
  first.focus();
  press(first, "ArrowRight");
  await until("another tab", () => openTab() !== first);
  return document.activeElement === openTab() ? openTab()!.dataset.tab! : null;
}

function searchFor({ root }: PdfReader, words: string): HTMLInputElement {
  const [field] = partsIn(root, "contents-search") as HTMLInputElement[];
  field!.focus();
  field!.value = words;
  field!.dispatchEvent(new InputEvent("input", { bubbles: true }));
  return field!;
}

const press = (target: HTMLElement, key: string) =>
  target.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
  );

function point(
  target: HTMLElement,
  type: string,
  at: Partial<PointerEventInit>,
) {
  target.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      isPrimary: true,
      button: 0,
      buttons: type === "pointerup" ? 0 : 1,
      ...at,
    }),
  );
}

function lineUnderTheEye(reader: PdfReader): readonly [number, number] {
  const box = reader.container.getBoundingClientRect();
  const y = box.top + box.height * 0.35;
  for (let index = 0; index < reader.state.get().pageCount; index++) {
    const page = reader.pageAt(index);
    const at = page?.div.getBoundingClientRect();
    if (!at || at.top > y || at.bottom < y) continue;
    const [, inPage] = page!.viewport.convertToPdfPoint(0, y - at.top) as [
      number,
      number,
    ];
    return [index, inPage];
  }
  throw new Error("No page is under the line");
}

async function ready(mounted: Mounted): Promise<PdfReader> {
  const { reader } = mounted;
  await within("ready", reader.whenReady());
  await within("settled", reader.settled());
  reader.offerOutline(OUTLINE);
  return reader;
}

function mountAt(
  engine: PdfEngine,
  size: string,
  options: Partial<Parameters<typeof mountFixture>[1]> = {},
): Mounted {
  const mounted = mountFixture(engine, {
    source: fixtureSource(PDF),
    ...options,
  });
  mounted.element.style.cssText = `position: fixed; inset: 0 auto auto 0; ${size}`;
  return mounted;
}

async function wide(engine: PdfEngine): Promise<ListReport["wide"]> {
  const header = document.createElement("div");
  header.style.cssText = "position: absolute; inset: auto 0 0 auto;";
  document.body.append(header);
  using mounted = mountAt(engine, "width: 1100px; height: 560px;", {
    listButtonPlace: header,
  });
  const reader = await ready(mounted);
  await reader.navigate({ pageIndex: 1 });
  reader.container.scrollTop += 260;
  await within("settled at the place", reader.settled());
  const [pageBefore, lineBefore] = lineUnderTheEye(reader);
  const { scale } = reader.state.get();

  const button = await shownPart(header, "list-button");
  button.focus();
  button.click();
  await shownPart(reader.root, "sidebar");
  await within(
    "the fit beside the list",
    stateWhere(reader, (state) => state.scale < scale),
  );
  await within("settled beside the list", reader.settled());
  const opened = seen(reader);
  const [pageAfter, lineAfter] = lineUnderTheEye(reader);
  const beside = reader.state.get().scale;

  const tab = await tabByArrow(reader.root);
  await shownPart(reader.root, "outline-item");
  const rows = titles(reader);
  row(reader, "Methods")
    .querySelector<HTMLElement>("[data-zpr-part='fold']")!
    .click();
  await until("the fold", () => titles(reader).length < rows.length);
  const folded = titles(reader);
  row(reader, "Methods").focus();
  press(row(reader, "Methods"), "ArrowRight");
  await until("the unfold", () => titles(reader).length === rows.length);
  const unfoldedByKey = titles(reader);
  press(row(reader, "Methods"), "ArrowRight");
  await until("the focus on the row below", () =>
    document.activeElement!.textContent.includes("Sampling"),
  );
  press(row(reader, "Sampling"), "Enter");
  await within(
    "page 4",
    stateWhere(reader, ({ pageIndex }) => pageIndex === 3),
  );
  const afterPress = { ...seen(reader), pageIndex: 3 };
  await reader.navigate({ pageIndex: 5 });
  await until(
    "the mark of the last section",
    () => row(reader, "Résultats").dataset.active === "",
  );
  const marked =
    partsIn(reader.root, "outline-item").filter(
      ({ dataset }) => dataset.active === "",
    )[0]?.textContent ?? null;

  const field = searchFor(reader, "analyse");
  await until("the found rows", () => titles(reader).length === 2);
  const found = titles(reader);
  const foundParts = [
    ...reader.root.querySelectorAll(".suggestion-highlight"),
  ].map(({ textContent }) => textContent);
  reader.command("escape");
  await until(
    "the cleared search",
    () => titles(reader).length === rows.length,
  );
  const searchCleared = { ...seen(reader), query: field.value };
  reader.command("escape");
  await frame();
  const left = seen(reader);

  partsIn(reader.root, "list-pin")[0]!.click();
  await until("the list over the paper", () => seen(reader).at === "floating");
  await within(
    "the fit to the whole pane",
    stateWhere(reader, (state) => state.scale > beside),
  );
  const unpinned = seen(reader);
  const scaleToBeforeOpen = reader.state.get().scale / scale;
  row(reader, "Introduction").focus();
  row(reader, "Introduction").click();
  await until("the closed list", () => seen(reader).at === null);
  await within(
    "page 1",
    stateWhere(reader, ({ pageIndex }) => pageIndex === 0),
  );
  const overAfterPress = { ...seen(reader), pageIndex: 0 };

  await reader.navigate({ pageIndex: 3 });
  await within("settled at page 4", reader.settled());
  const edge = topEdge(reader, 3);
  mounted.element.style.width = "800px";
  await within(
    "the fit to a narrower pane",
    stateWhere(reader, (state) => state.scale < scale * 0.8),
  );
  await within("settled in the narrower pane", reader.settled());
  const edgeMovedPointsByPane = Math.abs(topEdge(reader, 3) - edge);

  header.style.display = "none";
  mounted.element.style.width = "1090px";
  const corner = await shownPart(reader.root, "list-button");
  header.remove();
  return {
    opened,
    paperNarrower: beside < scale,
    lineMovedPoints:
      pageBefore === pageAfter ? Math.abs(lineAfter - lineBefore) : Infinity,
    tabByArrow: tab,
    rows,
    folded,
    unfoldedByKey,
    afterPress,
    marked,
    found,
    foundParts,
    searchCleared,
    left,
    unpinned,
    scaleToBeforeOpen,
    overAfterPress,
    edgeMovedPointsByPane,
    cornerButton: corner.isConnected,
  };
}

async function searchBeforeFindWords(
  engine: PdfEngine,
): Promise<ListReport["searchBeforeFindWords"]> {
  const host = testHost();
  const { promise: asked, resolve: give } = Promise.withResolvers<void>();
  using mounted = mountAt(engine, "width: 760px; height: 420px;", {
    host: {
      ...host,
      findWords: async () => {
        await asked;
        return host.findWords();
      },
    },
  });
  const reader = await ready(mounted);
  reader.set({ sidebar: { open: true, panel: "outline" } });
  await shownPart(reader.root, "outline-item");
  const field = searchFor(reader, "resultats");
  await frame();
  await frame();
  const typed = [field.value, ...titles(reader)];
  give();
  await until("the found row", () => titles(reader).length === 1);
  return { typed, found: titles(reader) };
}

function mostDrawingsAtOnce(pages: readonly PDFPageProxy[]): () => number {
  let now = 0;
  let most = 0;
  for (const page of pages) {
    const render = page.render.bind(page);
    page.render = (parameters) => {
      const task = render(parameters);
      if (parameters.viewport.width > 250 * devicePixelRatio) return task;
      most = Math.max(most, ++now);
      const done = () => now--;
      task.promise.then(done, done);
      return task;
    };
  }
  return () => most;
}

async function pages(engine: PdfEngine): Promise<ListReport["pages"]> {
  using mounted = mountAt(engine, "width: 760px; height: 420px;");
  const reader = await ready(mounted);
  const { proxy } = reader.document.get()!;
  const pdfPages = await Promise.all(
    Array.from({ length: proxy.numPages }, (_, at) => proxy.getPage(at + 1)),
  );
  const drawnAtOnce = mostDrawingsAtOnce(pdfPages);
  reader.set({
    sidebar: { open: true, panel: "thumbnails", width: 200, place: "beside" },
  });
  const list = await shownPart(reader.root, "thumbnails");
  await shownPart(list, "thumbnail");
  const canvases = () => [...list.querySelectorAll("canvas")];
  const painted = () =>
    canvases().flatMap(({ dataset }, index) =>
      dataset.painted === "" ? [index] : [],
    );
  const settledAt = async (index: number) => {
    let last = "";
    let same = 0;
    await until(`the pictures around page ${index + 1}`, () => {
      const now = painted().join();
      same = now === last ? same + 1 : 0;
      last = now;
      return painted().includes(index) && same > 30;
    });
    return painted();
  };
  const paintedAtTheTop = await settledAt(0);
  list.scrollTop = list.scrollHeight;
  const paintedAtTheEnd = await settledAt(canvases().length - 1);
  const topWidthsAtTheEnd = paintedAtTheTop.map(
    (index) => canvases()[index]!.width,
  );
  const decodedPagesAtTheEnd = pdfPages.flatMap(({ _intentStates }, index) =>
    _intentStates.size > 0 ? [index] : [],
  );
  list.scrollTop = 0;
  await settledAt(0);
  const first = partsIn(list, "thumbnail")[0]!;
  first.focus();
  press(first, "ArrowDown");
  press(partsIn(list, "thumbnail")[1]!, "ArrowDown");
  const third = partsIn(list, "thumbnail")[2]!;
  const { pageNumber } = (document.activeElement as HTMLElement).dataset;
  third.click();
  const { pageIndex } = await within(
    "page 3",
    stateWhere(reader, (state) => state.pageIndex === 2),
  );
  return {
    count: canvases().length,
    paintedAtTheTop,
    paintedAtTheEnd,
    topWidthsAtTheEnd,
    decodedPagesAtTheEnd,
    drawnAtOnce: drawnAtOnce(),
    byKeys: { focus: pageNumber ?? null, pageIndex },
  };
}

async function narrow(engine: PdfEngine): Promise<ListReport["narrow"]> {
  using mounted = mountAt(engine, "width: 440px; height: 600px;");
  const reader = await ready(mounted);
  const open = async () => {
    const browse = await shownPart(reader.root, "browse");
    browse.focus();
    browse.click();
    await shownPart(reader.root, "list-head");
  };
  const closed = () =>
    until("the closed sheet", () => seen(reader).at === null);
  await open();
  const opened = seen(reader);
  const strip = partsIn(reader.root, "list-head")[0]!.parentElement!;
  strip.setPointerCapture = () => {};
  // Chromium gives the focus of a press to the nearest element that can take it.
  (document.activeElement as HTMLElement).blur();
  strip.closest<HTMLElement>("[tabindex]")?.focus();
  point(strip, "pointerdown", { clientY: 300 });
  point(strip, "pointermove", { clientY: 400 });
  point(strip, "pointermove", { clientY: 560 });
  point(strip, "pointerup", { clientY: 560 });
  await closed();
  const pulledDown = seen(reader);
  await open();
  const third = partsIn(reader.root, "thumbnail")[2]!;
  third.focus();
  third.click();
  await closed();
  await within(
    "page 3",
    stateWhere(reader, ({ pageIndex }) => pageIndex === 2),
  );
  const afterPress = { ...seen(reader), pageIndex: 2 };
  await open();
  reader.command("escape");
  await closed();
  return { opened, pulledDown, afterPress, escaped: seen(reader) };
}

async function pull(engine: PdfEngine): Promise<ListReport["pull"]> {
  using mounted = mountAt(engine, "width: 1000px; height: 420px;");
  const reader = await ready(mounted);
  reader.set({
    sidebar: { open: true, panel: "outline", width: 240, place: "beside" },
  });
  const handle = await shownPart(reader.root, "sidebar-resizer");
  handle.setPointerCapture = () => {};
  const list = partsIn(reader.root, "sidebar")[0]!;
  const now = () => ({
    shown: list.offsetWidth,
    kept: reader.state.get().sidebar.width,
  });
  const pullTo = async (clientX: number) => {
    const { right } = list.getBoundingClientRect();
    point(handle, "pointerdown", { clientX: right });
    point(handle, "pointermove", { clientX: (right + clientX) / 2 });
    point(handle, "pointermove", { clientX });
    await until("the pulled width", () => list.offsetWidth === clientX);
  };
  await pullTo(330);
  const during = now();
  reader.command("escape");
  await until("the width from before", () => list.offsetWidth === 240);
  point(handle, "pointerup", { clientX: 330 });
  await frame();
  const takenBack = now();
  await pullTo(300);
  point(handle, "pointerup", { clientX: 300 });
  await within(
    "the kept width",
    stateWhere(reader, ({ sidebar }) => sidebar.width === 300),
  );
  await frame();
  return { during, takenBack, done: now(), stillOpen: seen(reader).at };
}

async function extension(engine: PdfEngine): Promise<ListReport["extension"]> {
  using mounted = mountAt(engine, "width: 1100px; height: 560px;");
  const reader = await ready(mounted);
  const forms: string[] = [];
  let mounts = 0;
  let unmounts = 0;
  const node: ContentNode = {
    mount: (container, { form }) => {
      mounts++;
      forms.push(form.get());
      form.subscribe((next) => forms.push(next));
      container.append(document.createElement("textarea"));
      return {
        save: null,
        unmount: () => {
          unmounts++;
          container.replaceChildren();
        },
      };
    },
  };
  mounted.extensions.add(
    {
      id: "notes",
      attach: ({ reader: own }) => {
        const tab = oneOfEach(() => {}, node)["sidebar-tab"];
        own.contribute("sidebar-tab", { ...tab, thumbnailMarks: [] });
      },
    },
    { host: null, subpath: null },
  );
  reader.set({ sidebar: { open: true } });
  await shownPart(reader.root, "tab");
  partsIn(reader.root, "tab").at(-1)!.click();
  const place = await shownPart(reader.root, "list-extension");
  const field = place.querySelector("textarea")!;
  field.value = "a note";
  const places: (string | null)[] = [seen(reader).at];
  const goTo = async (at: string) => {
    await until(`the list ${at}`, () => seen(reader).at === at);
    places.push(at);
  };
  reader.set({ sidebar: { place: "over" } });
  await goTo("floating");
  reader.set({ sidebar: { place: "beside" } });
  await goTo("docked");
  reader.set({ sidebar: { place: "over" } });
  await goTo("floating");
  field.focus();
  mounted.element.style.width = "460px";
  await frame();
  await frame();
  await frame();
  const placeWhileWriting = seen(reader).at;
  field.blur();
  await goTo("sheet");
  return {
    mounts,
    unmounts,
    forms,
    places,
    placeWhileWriting,
    text: reader.root.querySelector("textarea")!.value,
  };
}

async function phone(engine: PdfEngine): Promise<ListReport["phone"]> {
  using mounted = mountAt(engine, "width: 390px; height: 700px;", {
    host: { ...testHost(), platform: { phone: true, touchScreen: true } },
  });
  const reader = await ready(mounted);
  const browse = await shownPart(reader.root, "browse");
  browse.focus();
  browse.click();
  const opened = await shownPart(document, "thumbnail");
  const inHost = !reader.root.contains(opened);
  const tab = await tabByArrow(document);
  reader.set({ sidebar: { panel: "thumbnails" } });
  await shownPart(document, "thumbnail");
  const third = partsIn(document, "thumbnail")[2]!;
  third.focus();
  third.click();
  await until(
    "the closed sheet",
    () => partsIn(document, "thumbnail").length === 0,
  );
  const { pageIndex, sidebar } = await within(
    "page 3",
    stateWhere(reader, (state) => state.pageIndex === 2),
  );
  return {
    opened: inHost,
    tabByArrow: tab,
    pageIndex,
    open: sidebar.open,
    focus: focusIn(),
  };
}

export async function run(): Promise<ListReport> {
  installStyles();
  using engine = testEngine();
  return {
    wide: await wide(engine),
    searchBeforeFindWords: await searchBeforeFindWords(engine),
    pages: await pages(engine),
    narrow: await narrow(engine),
    pull: await pull(engine),
    extension: await extension(engine),
    phone: await phone(engine),
  };
}
