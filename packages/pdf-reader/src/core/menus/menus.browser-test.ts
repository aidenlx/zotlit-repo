import type {
  ContextTarget,
  PdfEngine,
  PdfReader,
  ReaderExtension,
} from "#/core/index.ts";
import type { TextContent } from "#/pdfjs.ts";
import type { TestHost } from "#test/host.ts";

import { annotatedText } from "#/core/annotations/annotations.ts";
import { builtInItems } from "#/core/menus/menus.ts";
import { testHost } from "#test/host.ts";
import {
  fixtureSource,
  installStyles,
  mountFixture,
  frame,
  nextEvent,
  part,
  stateWhere,
  testEngine,
  topEdge,
  until,
  within,
} from "#test/reader.ts";

interface Chosen {
  readonly ids: readonly string[];
  readonly copied: Readonly<Record<string, string>>;
}

interface CopyEvent {
  readonly text: string;
  readonly handled: boolean;
}

export interface MenusReport {
  readonly text: Chosen;
  readonly textIndex: number;
  readonly relanded: readonly (string | null)[];
  readonly annotation: Chosen;
  readonly link: Chosen;
  readonly page: Chosen;
  readonly thumbnail: Chosen;
  readonly outline: Chosen;
  readonly methods: Chosen;
  readonly targets: readonly string[];
  readonly popup: {
    readonly copied: string;
    readonly escape: boolean;
    readonly gone: boolean;
    readonly stale: boolean;
    readonly optionClosed: boolean;
  };
  readonly titled: readonly string[];
  readonly highlights: readonly (string | null)[];
  readonly copyKey: {
    readonly page: CopyEvent;
    readonly caret: CopyEvent;
    readonly findInput: CopyEvent;
  };
  readonly quoted: {
    readonly text: Chosen;
    readonly relanded: string;
    readonly copiedBeforeMd5: string | undefined;
    readonly heldByPdfjs: string;
    readonly twoPages: string | undefined;
    readonly annotation: Chosen;
    readonly popup: string;
  };
  readonly offered: {
    readonly before: boolean;
    readonly pages: readonly string[];
    readonly pageIndex: number;
    readonly fromTop: number;
    readonly revealed: readonly boolean[];
    readonly link: Chosen;
    readonly afterReload: number;
  };
}

async function openMenu(
  host: TestHost,
  target: Element,
  point: readonly [number, number],
): Promise<void> {
  const before = host.menus.length;
  target.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: point[0],
      clientY: point[1],
      button: 2,
    }),
  );
  await until("the menu", () => host.menus.length > before);
}

async function chooseAll(host: TestHost): Promise<Chosen> {
  const menu = host.menus.at(-1) ?? [];
  const copied: Record<string, string> = {};
  for (const item of menu) {
    const before = host.copied.length;
    item.run();
    await frame();
    if (host.copied.length > before) copied[item.id] = host.copied.at(-1)!;
  }
  return {
    ids: menu.map((item) => item.id),
    copied,
  };
}

function center(element: Element): [number, number] {
  const box = element.getBoundingClientRect();
  return [box.left + box.width / 2, box.top + box.height / 2];
}

function pdfPoint(
  reader: PdfReader,
  pageIndex: number,
  point: readonly [number, number],
): [number, number] {
  const page = reader.pageAt(pageIndex)!;
  const [x = 0, y = 0] = page.viewport.convertToViewportPoint(
    point[0],
    point[1],
  ) as number[];
  const box = page.div.getBoundingClientRect();
  return [box.left + page.div.clientLeft + x, box.top + page.div.clientTop + y];
}

function textSpan(reader: PdfReader, pageIndex: number, text: string) {
  const spans = [
    ...(reader.pageAt(pageIndex)?.textLayer?.querySelectorAll("span") ?? []),
  ];
  const span = spans.find((element) => element.textContent === text);
  if (!span) throw new Error(`No text span ${text}`);
  return span;
}

async function showPage(reader: PdfReader, pageIndex: number) {
  await reader.navigate({ pageIndex });
  await within(`page ${pageIndex}`, reader.whenRendered(pageIndex));
  await within("settled", reader.settled());
}

async function chromeMenus(
  engine: PdfEngine,
): Promise<
  Omit<MenusReport, "titled" | "highlights" | "copyKey" | "quoted" | "offered">
> {
  const targets: ContextTarget[] = [];
  const extension: ReaderExtension<null> = {
    id: "probe",
    contextMenu: (target) => {
      targets.push(target);
      return [{ id: `probe-${target.kind}`, title: "Probe", run: () => {} }];
    },
  };
  const host = Object.assign(testHost("chrome.pdf"), { linksPosition: true });
  using mounted = mountFixture(engine, {
    source: fixtureSource("pdf-reader/chrome.pdf"),
    host,
    extensions: [extension],
  });
  const { reader } = mounted;
  await within("ready", reader.whenReady());
  await within("settled", reader.settled());

  const span = textSpan(reader, 0, "The fox and the Fox.");
  const node = span.firstChild!;
  const range = document.createRange();
  range.setStart(node, 4);
  range.setEnd(node, 15);
  const selection = document.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  await openMenu(host, span, center(span));
  const text = await chooseAll(host);
  const textIndex = [
    ...(reader
      .pageAt(0)
      ?.textLayer?.querySelectorAll("span:not(.markedContent)") ?? []),
  ].indexOf(span);
  selection.removeAllRanges();
  const quote = text.copied["copy-selection-link"] ?? "";
  const subpath = quote.slice(quote.indexOf("#"), quote.indexOf("|"));
  const { scrollTop } = reader.container;
  const stalePosition = "selection=0,0,0,3";
  await reader.navigate(subpath.replace(/selection=.*/u, stalePosition));
  await within("settled", reader.settled());
  await until(
    "a mark",
    () => reader.root.querySelector("[data-zpr-highlight]") !== null,
  );
  const relanded = [
    ...new Set(
      Array.from(reader.root.querySelectorAll("[data-zpr-highlight]"), (mark) =>
        mark.getAttribute("data-zpr-highlight"),
      ),
    ),
  ];
  reader.command("escape");
  reader.container.scrollTop = scrollTop;
  await frame();

  const linkPoint = pdfPoint(reader, 0, [100, 604]);
  await openMenu(host, document.elementFromPoint(...linkPoint)!, linkPoint);
  const link = await chooseAll(host);

  const emptyPoint = pdfPoint(reader, 0, [500, 420]);
  await openMenu(host, document.elementFromPoint(...emptyPoint)!, emptyPoint);
  const page = await chooseAll(host);

  await showPage(reader, 1);
  const annotationPoint = pdfPoint(reader, 1, [150, 604]);
  const popupQuery = () =>
    reader.root.querySelector("[data-zpr-part='annotation-popup']");
  const press = (
    target: EventTarget,
    type: string,
    [x, y]: readonly [number, number],
  ) =>
    target.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        clientX: x,
        clientY: y,
        button: 0,
      }),
    );
  const pressTarget = document.elementFromPoint(...annotationPoint)!;
  press(pressTarget, "pointerdown", annotationPoint);
  press(document.body, "pointerup", [
    annotationPoint[0] + 200,
    annotationPoint[1] + 200,
  ]);
  press(pressTarget, "pointerup", annotationPoint);
  await openMenu(
    host,
    document.elementFromPoint(...annotationPoint)!,
    annotationPoint,
  );
  const stale = popupQuery() !== null;
  const annotation = await chooseAll(host);

  reader.set({ find: { open: true, query: "highlighted" } });
  await within(
    "the find match",
    stateWhere(
      reader,
      ({ find }) => find.phase === "found" && find.result !== null,
    ),
  );
  await within("settled", reader.settled());
  const scrollerBox = reader.container.getBoundingClientRect();
  reader.container.scrollTop -=
    scrollerBox.bottom - 20 - pdfPoint(reader, 1, [150, 594])[1];
  await frame();
  const popupPoint = pdfPoint(reader, 1, [150, 604]);
  const popupTarget = document.elementFromPoint(...popupPoint)!;
  const pointer = {
    bubbles: true,
    clientX: popupPoint[0],
    clientY: popupPoint[1],
    button: 0,
  };
  popupTarget.dispatchEvent(new PointerEvent("pointerdown", pointer));
  popupTarget.dispatchEvent(new PointerEvent("pointerup", pointer));
  await until(
    "the annotation popup",
    () =>
      reader.root.querySelector("[data-zpr-part='annotation-popup']") !== null,
  );
  const popupElement = reader.root.querySelector(
    "[data-zpr-part='annotation-popup']",
  )!;
  const copiedBefore = host.copied.length;
  popupElement
    .querySelector<HTMLButtonElement>("[data-zpr-part='annotation-copy']")
    ?.click();
  await until("the popup copy", () => host.copied.length > copiedBefore);
  const popupCopied = host.copied.at(-1) ?? "";
  reader.set({ find: { caseSensitive: true } });
  const optionClosed = popupQuery() === null;
  const escape = reader.command("escape");
  await frame();
  const gone =
    reader.root.querySelector("[data-zpr-part='annotation-popup']") === null;

  reader.set({ sidebar: { open: true, panel: "thumbnails" } });
  await until(
    "the thumbnails",
    () =>
      reader.root.querySelectorAll("[data-zpr-part='thumbnail']").length === 3,
  );
  const thumb = reader.root.querySelectorAll("[data-zpr-part='thumbnail']")[1]!;
  await openMenu(host, thumb, center(thumb));
  const thumbnail = await chooseAll(host);

  reader.set({ sidebar: { panel: "outline" } });
  const row = (title: string) =>
    [
      ...reader.root.querySelectorAll<HTMLElement>(
        "[data-zpr-part='outline-item']",
      ),
    ].find((element) => element.textContent?.includes(title));
  await until("the outline", () => row("Introduction") !== undefined);
  await openMenu(host, row("Introduction")!, center(row("Introduction")!));
  const outline = await chooseAll(host);
  await openMenu(host, row("Methods")!, center(row("Methods")!));
  const methods = await chooseAll(host);

  return {
    text,
    textIndex,
    relanded,
    annotation,
    link,
    page,
    thumbnail,
    outline,
    methods,
    targets: targets.map((target) =>
      target.kind === "text"
        ? `text:${target.text}:${target.link()}`
        : target.kind === "pdf-annotation"
          ? `pdf-annotation:${target.pageIndex}:${target.id}`
          : target.kind === "outline"
            ? `outline:${target.title}:${target.subpath}`
            : `${target.kind}:${target.pageIndex}`,
    ),
    popup: {
      copied: popupCopied,
      escape,
      gone,
      stale,
      optionClosed,
    },
  };
}

function copyFrom(target: Element): CopyEvent {
  const clipboardData = new DataTransfer();
  const event = new ClipboardEvent("copy", {
    bubbles: true,
    cancelable: true,
    clipboardData,
  });
  target.dispatchEvent(event);
  return {
    text: clipboardData.getData("text/plain"),
    handled: event.defaultPrevented,
  };
}

async function copyKey(engine: PdfEngine): Promise<MenusReport["copyKey"]> {
  using mounted = mountFixture(engine, {
    source: fixtureSource("pdf-reader/chrome.pdf"),
  });
  const { reader } = mounted;
  await within("ready", reader.whenReady());
  await within("settled", reader.settled());
  const [first, , second] = [...reader.pageAt(0)!.textLayer!.children];
  first!.textContent = "河流保存";
  second!.textContent = "记忆";
  document
    .getSelection()!
    .setBaseAndExtent(first!.firstChild!, 0, second!.firstChild!, 2);
  const page = copyFrom(first!);
  document.getSelection()!.collapse(first!.firstChild, 1);
  const caret = copyFrom(first!);
  reader.set({ find: { open: true } });
  const input = () => reader.root.querySelector("input[type='search']");
  await until("the find input", () => input() !== null);
  const findInput = copyFrom(input()!);
  document.getSelection()!.removeAllRanges();
  return { page, caret, findInput };
}

async function quoted(engine: PdfEngine): Promise<MenusReport["quoted"]> {
  const host = testHost("chrome.pdf");
  const md5 = Promise.withResolvers<string>();
  let heldByPdfjs = "";
  using mounted = mountFixture(engine, {
    source: {
      ...fixtureSource("pdf-reader/chrome.pdf"),
      readMd5: async (
        _signal: AbortSignal,
        held: (offset: number, length: number) => Promise<Uint8Array>,
      ) => {
        heldByPdfjs = new TextDecoder().decode(await held(1, 4));
        return md5.promise;
      },
    },
    host,
  });
  const { reader } = mounted;
  await within("ready", reader.whenReady());
  await showPage(reader, 1);
  await within("page 1", reader.whenRendered(0));
  const selection = document.getSelection()!;
  const first = textSpan(reader, 0, "The fox and the Fox.");
  const second = textSpan(reader, 1, "The highlighted sentence on page two.");
  await until("the MD5 read ahead of a link", () => heldByPdfjs !== "");
  selection.setBaseAndExtent(first.firstChild!, 4, second.firstChild!, 15);
  await openMenu(host, second, center(second));
  host.choose("copy-as-quote");
  const copiedBeforeMd5 = host.copied.at(-1);
  md5.resolve("0123456789abcdef0123456789abcdef");
  await frame();
  host.choose("copy-as-quote");
  const twoPages = host.copied.at(-1);
  selection.removeAllRanges();

  const annotationPoint = pdfPoint(reader, 1, [150, 604]);
  const target = document.elementFromPoint(...annotationPoint)!;
  await openMenu(host, target, annotationPoint);
  const annotation = await chooseAll(host);
  const pointer = {
    bubbles: true,
    clientX: annotationPoint[0],
    clientY: annotationPoint[1],
    button: 0,
  };
  target.dispatchEvent(new PointerEvent("pointerdown", pointer));
  target.dispatchEvent(new PointerEvent("pointerup", pointer));
  const popupCopy = () =>
    reader.root.querySelector<HTMLButtonElement>(
      "[data-zpr-part='annotation-copy']",
    );
  await until("the annotation popup", () => popupCopy() !== null);
  const before = host.copied.length;
  popupCopy()!.click();
  await until("the popup copy", () => host.copied.length > before);
  const popup = host.copied.at(-1)!;

  await showPage(reader, 0);
  const span = textSpan(reader, 0, "The fox and the Fox.");
  selection.setBaseAndExtent(span.firstChild!, 4, span.firstChild!, 15);
  await openMenu(host, span, center(span));
  const text = await chooseAll(host);
  const link = text.copied["copy-as-quote"] ?? "";
  await reader.navigate(link.slice(link.indexOf("#"), link.indexOf("|")));
  await within("settled", reader.settled());
  const quotedMark = () =>
    reader.root.querySelector("[data-zpr-highlight='term']");
  await until("the quoted words", () => quotedMark() !== null);
  const box = quotedMark()!.getBoundingClientRect();
  selection.setBaseAndExtent(span.firstChild!, 4, span.firstChild!, 15);
  const chosen = selection.getRangeAt(0).getBoundingClientRect();
  selection.removeAllRanges();
  const relanded =
    Math.abs(box.left - chosen.left) < 3 &&
    Math.abs(box.right - chosen.right) < 3
      ? "the chosen words"
      : JSON.stringify([box, chosen]);
  return {
    text,
    relanded,
    copiedBeforeMd5,
    heldByPdfjs,
    twoPages,
    annotation,
    popup,
  };
}

async function offered(engine: PdfEngine): Promise<MenusReport["offered"]> {
  const host = testHost("navigation.pdf");
  const source = fixtureSource("pdf-reader/navigation.pdf");
  using mounted = mountFixture(engine, { source, host });
  const { reader } = mounted;
  await within("ready", reader.whenReady());
  await within("settled", reader.settled());
  const rows = () => [
    ...reader.root.querySelectorAll<HTMLElement>(
      "[data-zpr-part='outline-item']",
    ),
  ];
  const outlineDisabled = () => {
    part(reader, "sidebar-menu").click();
    return host.menus.at(-1)!.find(({ id }) => id === "outline")!.disabled;
  };
  const before = outlineDisabled() === true;
  const wide = reader.state.get().scale;
  const fitted = stateWhere(reader, ({ scale }) => scale < wide);
  reader.set({ sidebar: { open: true, panel: "outline" } });
  await within("the fit to the open sidebar", fitted);
  reader.offerOutline([
    { title: "Introduction", pageIndex: 0, top: null, items: [] },
    { title: "Methods", pageIndex: 3, top: 299.4, items: [] },
    { title: "Results", pageIndex: 5, top: 700, items: [] },
  ]);
  await until("the offered outline", () => rows().length === 3);
  await until("the menu item", () => outlineDisabled() === false);
  const pagesShown = () =>
    rows().map((row) => row.lastElementChild!.textContent ?? "");
  await until("the page numbers", () =>
    pagesShown().every((page) => page !== ""),
  );
  const pages = pagesShown();
  rows()[1]!.querySelector<HTMLElement>("button")!.click();
  await until("page 4", () => reader.state.get().pageIndex === 3);
  await within("settled at the section", reader.settled());
  const { pageIndex } = reader.state.get();
  const fromTop = topEdge(reader, 3) - 300;
  await openMenu(host, rows()[1]!, center(rows()[1]!));
  const link = await chooseAll(host);

  await showPage(reader, 6);
  part(reader, "sidebar-menu").click();
  host.choose("reveal-in-outline");
  const active = () => rows().map((row) => row.dataset.active !== undefined);
  await until("the revealed section", () => active()[2] === true);
  const revealed = active();

  const reloaded = nextEvent(reader, "ready");
  source.change();
  await within("ready after the reload", reloaded);
  await within("settled after the reload", reader.settled());
  return {
    before,
    pages,
    pageIndex,
    fromTop,
    revealed,
    link,
    afterReload: rows().length,
  };
}

function titled(): MenusReport["titled"] {
  const host = testHost("chrome.pdf");
  const source = { host, name: "chrome.pdf", pageLabels: null };
  return [
    "1 Introduction ",
    "Results and discussion of the experiment on the reading of PDFs",
  ].map((title) => {
    const [item] = builtInItems(
      source,
      { kind: "outline", title, subpath: "#page=1" },
      null,
    );
    item!.run();
    return host.copied.at(-1) ?? "";
  });
}

function highlightOf(lines: readonly [string, string]): Promise<string | null> {
  const [left, right] = [100, 120];
  const items = lines.map((line, row) => ({
    chars: Array.from(line, (u, at) => ({
      u,
      rect: [
        left + at * 10,
        700 - row * 20,
        left + at * 10 + 10,
        710 - row * 20,
      ],
      fontSize: 10,
    })),
  }));
  return annotatedText(
    { textContent: () => Promise.resolve({ items } as TextContent) },
    0,
    {
      id: "9R",
      subtype: "Highlight",
      rect: [left, 680, right, 710],
      quadPoints: [710, 690].flatMap((top) => [
        left,
        top,
        right,
        top,
        left,
        top - 10,
        right,
        top - 10,
      ]),
    },
  );
}

export async function run(): Promise<MenusReport> {
  installStyles();
  using engine = testEngine();
  return {
    ...(await chromeMenus(engine)),
    titled: titled(),
    highlights: await Promise.all([
      highlightOf(["河流", "记忆"]),
      highlightOf(["강과", "물이"]),
    ]),
    copyKey: await copyKey(engine),
    quoted: await quoted(engine),
    offered: await offered(engine),
  };
}
