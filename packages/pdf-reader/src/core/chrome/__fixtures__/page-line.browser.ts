import type { MountOptions, PdfEngine, PdfReader } from "#/core/index.ts";
import type { TestHost } from "#test/host.ts";
import type { Mounted, TestWindow } from "#test/reader.ts";

import { testHost } from "#test/host.ts";
import { bytesSource, pagesPdf } from "#test/pdf.ts";
import {
  addObsidianFocusRule,
  answered,
  fixtureSource,
  frame,
  installStyles,
  mountFixture,
  pagesOf,
  part,
  scrollHandled,
  testEngine,
  until,
  within,
} from "#test/reader.ts";
import { watchSurfaces } from "#test/surfaces.ts";

interface Place {
  readonly pageIndex: number;
  readonly atEnd: boolean;
}

interface ScrollWork {
  readonly writes: number;
  readonly readsAfterWrite: boolean;
  readonly writesOnResize: number;
}

interface KnobPlace {
  /** Of the way from the left end of the line to its right end. */
  readonly percent: number;
  readonly pastPane: number;
  /** A finger on each side of the knob is on the line. */
  readonly reached: boolean;
}

export interface PageLineReport {
  readonly side: {
    readonly start: string | null;
    readonly pressOnThumbMoves: number;
    readonly pulledToEnd: Place;
    readonly end: string | null;
    readonly ring: string;
    readonly keys: readonly number[];
    readonly wheel: {
      readonly moved: number;
      readonly zoomTakesCtrl: boolean;
      readonly scale: number;
    };
  };
  readonly panel: {
    readonly fieldHasFocus: boolean;
    readonly label: number;
    readonly focusOnPaper: boolean;
    readonly movedByNothingTyped: number;
    readonly focusOnPaperAfterEscape: boolean;
    readonly unknown: {
      readonly pageIndex: number;
      readonly answer: string | null | undefined;
    };
    readonly placeInFile: number;
    readonly links: readonly string[];
  };
  readonly foot: {
    readonly tappedPast: number;
    readonly pulledToEnd: Place;
    readonly workInAFrame: ScrollWork;
    readonly knobAtEnds: readonly KnobPlace[];
    readonly ring: string;
    readonly paperUpToTheLine: boolean;
    readonly roomUnderTarget: number;
    readonly fitsAFinger: readonly boolean[];
    readonly goWithNoEnter: number;
    readonly noticeAboveTheLine: boolean;
  };
  readonly row: {
    readonly label: number;
    readonly answerToNothing: string;
    readonly countIsCut: boolean;
    readonly pageInFileIsCut: boolean;
    readonly focusOnPaper: {
      readonly afterGo: boolean;
      readonly afterClose: boolean;
    };
  };
  readonly hover: { readonly text: string; readonly opens: boolean };
}

interface Point {
  readonly x: number;
  readonly y: number;
}

const point = (type: string, at: Point, pointerType: "mouse" | "touch") =>
  new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    // The mouse is always there, so its pointer can be captured.
    pointerId: 1,
    pointerType,
    clientX: at.x,
    clientY: at.y,
  });

function pull(
  line: HTMLElement,
  pointerType: "mouse" | "touch",
  { from, to }: { readonly from: Point; readonly to: Point },
): void {
  line.dispatchEvent(point("pointerdown", from, pointerType));
  line.dispatchEvent(point("pointermove", to, pointerType));
  line.dispatchEvent(point("pointerup", to, pointerType));
  line.dispatchEvent(point("click", to, pointerType));
}

const pageIndexOf = (reader: PdfReader) => reader.state.get().pageIndex;

/** A step that scrolls nothing gives the page that it stayed on, so the assertion names it. */
async function pageAfter(reader: PdfReader, step: () => unknown) {
  const handled = scrollHandled(reader.container);
  step();
  await answered(handled);
  return pageIndexOf(reader);
}

async function placeAfter(reader: PdfReader, step: () => unknown): Promise<Place> {
  const pageIndex = await pageAfter(reader, step);
  const { scrollTop, scrollHeight, clientHeight } = reader.container;
  return { pageIndex, atEnd: scrollHeight - clientHeight - scrollTop < 1 };
}

const valueText = (line: HTMLElement) => line.getAttribute("aria-valuetext");

async function open(
  engine: PdfEngine,
  options: {
    readonly host?: Partial<TestHost>;
    readonly kind?: MountOptions["kind"];
    readonly source?: MountOptions["source"];
    readonly subpath?: string;
    readonly width?: number;
  } = {},
): Promise<Mounted> {
  const { host, width = 760, ...mount } = options;
  const mounted = mountFixture(engine, {
    source: fixtureSource("pdf-reader/chrome.pdf"),
    ...mount,
    host: Object.assign(testHost(), host),
  });
  mounted.element.style.width = `${width}px`;
  const { reader } = mounted;
  await within("the document", reader.whenReady());
  await within("the first page", reader.whenRendered(0));
  await until(
    "the page number",
    () => reader.root.querySelector(PAGE) !== null,
  );
  return mounted;
}

const panelOf = () =>
  document.querySelector<HTMLElement>('[data-zpr-part="page-panel"]');

function press(root: ParentNode, name: string): void {
  root.querySelector<HTMLElement>(`[data-zpr-part="${name}"]`)!.click();
}

function ringOf(line: HTMLElement): string {
  line.focus({ focusVisible: true });
  const { outlineStyle, outlineWidth } = getComputedStyle(line);
  return `${outlineWidth} ${outlineStyle}`;
}

async function openPanel({ reader, host }: Mounted) {
  const shown = watchSurfaces(host)();
  press(reader.root, "page-number");
  const { request, hidden } = await within("the panel", shown);
  return { panel: panelOf()!, request, hidden };
}

const PAGE = '[data-zpr-part="page-number"], [data-zpr-part="page-card"]';

function fill(root: ParentNode, text: string): HTMLInputElement {
  const field = root.querySelector<HTMLInputElement>(
    '[data-zpr-part="page-field"]',
  )!;
  field.value = text;
  field.dispatchEvent(new InputEvent("input", { bubbles: true }));
  return field;
}

function enter(root: ParentNode): void {
  root.querySelector('[data-zpr-part="page-field"]')!.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    }),
  );
}

async function type(root: ParentNode, text: string): Promise<void> {
  fill(root, text);
  await frame();
  enter(root);
}

const KEYS = ["Home", "PageDown", "ArrowDown", "ArrowUp", "End"];

async function side(engine: PdfEngine): Promise<PageLineReport["side"]> {
  using mounted = await open(engine);
  const { reader } = mounted;
  const line = part(reader, "side-line");
  await until(
    "the dashes of the chapters",
    () => line.querySelectorAll("[data-upright]").length === 2,
  );
  const start = valueText(line);
  const box = line.getBoundingClientRect();
  const thumb = line.lastElementChild!.getBoundingClientRect();
  const x = box.left + box.width / 2;
  const onThumb = { x, y: thumb.top + 5 };
  const before = reader.container.scrollTop;
  pull(line, "mouse", { from: onThumb, to: onThumb });
  const pressOnThumbMoves = reader.container.scrollTop - before;
  const pulledToEnd = await placeAfter(reader, () =>
    pull(line, "mouse", { from: onThumb, to: { x, y: box.bottom + 200 } }),
  );
  await frame();
  const end = valueText(line);
  const keys: number[] = [];
  for (const key of KEYS)
    keys.push(
      await pageAfter(reader, () =>
        line.dispatchEvent(
          new KeyboardEvent("keydown", {
            key,
            bubbles: true,
            cancelable: true,
          }),
        ),
      ),
    );
  const turn = (deltaY: number, ctrlKey: boolean) =>
    line.dispatchEvent(
      new WheelEvent("wheel", {
        deltaY,
        ctrlKey,
        bubbles: true,
        cancelable: true,
      }),
    );
  reader.set({ zoom: 1 });
  await within("100% zoom", reader.settled());
  const zoomTakesCtrl = !turn(-30, true);
  await within("one wheel step", reader.settled());
  const { scale } = reader.state.get();
  const { scrollTop } = reader.container;
  turn(-100, false);
  const moved = reader.container.scrollTop - scrollTop;
  return {
    start,
    ring: ringOf(line),
    pressOnThumbMoves,
    pulledToEnd,
    end,
    keys,
    wheel: { moved, zoomTakesCtrl, scale },
  };
}

async function panel(engine: PdfEngine): Promise<PageLineReport["panel"]> {
  using mounted = await open(engine);
  const { reader, host } = mounted;
  const first = await openPanel(mounted);
  const fieldHasFocus =
    document.activeElement?.getAttribute("data-zpr-part") === "page-field";
  const label = await pageAfter(reader, () => type(first.panel, "1"));
  const focusOnPaper = document.activeElement === pagesOf(reader);
  await within("the end of the panel", first.hidden);

  await pageAfter(reader, () => reader.container.scrollBy(0, 40));
  const { scrollTop } = reader.container;
  const untouched = await openPanel(mounted);
  enter(untouched.panel);
  await within("the end of the panel", untouched.hidden);
  await reader.settled();
  const movedByNothingTyped = reader.container.scrollTop - scrollTop;

  const escaped = await openPanel(mounted);
  escaped.request.onCloseRequest?.("escape");
  await within("the end of the panel", escaped.hidden);
  const focusOnPaperAfterEscape =
    document.activeElement === pagesOf(reader);

  const second = await openPanel(mounted);
  await type(second.panel, "99");
  await frame();
  const unknown = {
    pageIndex: pageIndexOf(reader),
    answer:
      panelOf()?.querySelector('[data-zpr-part="page-missing"]')?.textContent,
  };
  press(second.panel, "page-link");
  host.choose("copy-page-link");
  reader.set({ showPageLabels: false });
  await frame();
  const placeInFile = await pageAfter(reader, () => type(second.panel, "3"));
  return {
    fieldHasFocus,
    label,
    focusOnPaper,
    movedByNothingTyped,
    focusOnPaperAfterEscape,
    unknown,
    placeInFile,
    links: host.copied,
  };
}

const HOME_INDICATOR_PX = 25;
const TOUCH = {
  platform: { phone: false, touchScreen: true },
  lowerEdge: {
    get: () => ({ covered: HOME_INDICATOR_PX, keyboard: 0 }),
    subscribe: () => () => {},
  },
};
const PHONE = { platform: { phone: true, touchScreen: true } };

/** Obsidian gives the pane a scrollbar as soon as one box of the line goes past it. */
function knobPlace(line: HTMLElement, pane: HTMLElement): KnobPlace {
  const track = line.getBoundingClientRect();
  const box = line.lastElementChild as HTMLElement;
  const knob = box.getBoundingClientRect();
  const atRest = knob.left + knob.width / 2 - box.offsetWidth / 2;
  const y = knob.top + knob.height / 2;
  const reached = [knob.left + 0.5, knob.right - 0.5].every((x) =>
    line.contains(document.elementFromPoint(x, y)),
  );
  return {
    percent: Math.round(
      Math.abs((100 * (atRest - track.left)) / (track.width - box.offsetWidth)),
    ),
    pastPane: pane.scrollWidth - pane.clientWidth,
    reached,
  };
}

/** A read of the layout after a write makes the browser lay the page out again in the middle of a fast scroll. */
async function workOfScrolls(
  reader: PdfReader,
  line: HTMLElement,
): Promise<ScrollWork> {
  const { container } = reader;
  const work: ("read" | "write")[] = [];
  const { style } = line.parentElement!;
  const setProperty = style.setProperty.bind(style);
  style.setProperty = (...change) => {
    work.push("write");
    setProperty(...change);
  };
  Object.defineProperty(container, "scrollHeight", {
    configurable: true,
    get(this: HTMLElement): unknown {
      work.push("read");
      return Reflect.get(Element.prototype, "scrollHeight", this);
    },
  });
  container.scrollBy(0, -60);
  for (let times = 0; times < 3; times++)
    container.dispatchEvent(new Event("scroll"));
  await frame();
  await frame();
  Reflect.deleteProperty(container, "scrollHeight");
  const scroll = work.splice(0);
  const write = scroll.indexOf("write");

  const pages = pagesOf(reader);
  container.addEventListener(
    "scroll",
    () => {
      pages.style.minHeight = `${pages.offsetHeight + 120}px`;
    },
    { once: true },
  );
  const handled = scrollHandled(container);
  container.scrollBy(0, -60);
  await within("scroll during resize", handled);
  await frame();
  pages.style.removeProperty("min-height");
  Reflect.deleteProperty(style, "setProperty");
  return {
    writes: scroll.filter((kind) => kind === "write").length,
    readsAfterWrite: write >= 0 && scroll.slice(write).includes("read"),
    writesOnResize: work.length,
  };
}

async function foot(engine: PdfEngine): Promise<PageLineReport["foot"]> {
  using mounted = await open(engine, { host: TOUCH });
  const { reader, element } = mounted;
  element.style.cssText = "position: fixed; inset: 0;";
  await reader.settled();
  await frame();
  const line = part(reader, "foot-slider");
  const box = line.getBoundingClientRect();
  const y = box.top + box.height / 2;
  const at = (share: number) => ({ x: box.left + box.width * share, y });
  const tappedPast = await pageAfter(reader, () =>
    pull(line, "touch", { from: at(0.5), to: at(0.5) }),
  );
  const pulledToEnd = await placeAfter(reader, () =>
    pull(line, "touch", { from: at(0.5), to: at(2) }),
  );

  const workInAFrame = await workOfScrolls(reader, line);
  const knobAtEnds: KnobPlace[] = [];
  for (const direction of ["ltr", "rtl"] as const) {
    reader.root.dir = direction;
    const { left, width } = line.getBoundingClientRect();
    for (const share of [0, 0.5, 1]) {
      const to = { x: left + width * share, y };
      pull(line, "touch", { from: { x: left + width / 4, y }, to });
      await frame();
      await frame();
      knobAtEnds.push(knobPlace(line, element));
    }
  }
  reader.root.dir = "";

  const { panel: opened, hidden } = await openPanel(mounted);
  fill(opened, "1");
  await frame();
  const fitsAFinger = ["page-field", "page-go"].map((name) => {
    const { width, height } = opened
      .querySelector(`[data-zpr-part="${name}"]`)!
      .getBoundingClientRect();
    return width >= 44 && height >= 44;
  });
  const goWithNoEnter = await pageAfter(reader, () => press(opened, "page-go"));
  await within("the end of the panel", hidden);
  const overTheLine = [part(reader, "page-number"), line].map((target) => {
    const { left, width, top } = target.getBoundingClientRect();
    return document.elementFromPoint(left + width / 2, top - 4);
  });
  return {
    tappedPast,
    pulledToEnd,
    workInAFrame,
    knobAtEnds,
    ring: ringOf(line),
    paperUpToTheLine: overTheLine.every((under) =>
      reader.container.contains(under),
    ),
    roomUnderTarget: window.innerHeight - box.bottom,
    fitsAFinger,
    goWithNoEnter,
    noticeAboveTheLine: await noticeAboveTheLine(engine),
  };
}

async function noticeAboveTheLine(engine: PdfEngine): Promise<boolean> {
  using mounted = await open(engine, {
    host: TOUCH,
    subpath: "#page=1&exact=Words+that+the+page+does+not+have",
  });
  const { reader } = mounted;
  await reader.settled();
  const notice = part(reader, "passage-bar").getBoundingClientRect();
  return notice.bottom <= part(reader, "foot-line").getBoundingClientRect().top;
}

async function isCutInRow(
  engine: PdfEngine,
  text: string,
  options: NonNullable<Parameters<typeof open>[1]>,
): Promise<boolean> {
  using mounted = await open(engine, { ...options, host: PHONE });
  const { reader } = mounted;
  await reader.navigate({ pageIndex: 1 });
  press(reader.root, "page-number");
  await frame();
  const item = [...part(reader, "page-row").querySelectorAll("span")].find(
    ({ textContent }) => textContent === text,
  )!;
  const { right, top } = item.getBoundingClientRect();
  const room = item.parentElement!.getBoundingClientRect();
  const inSight = top < room.bottom;
  return (
    inSight && (right > room.right || item.scrollWidth > item.clientWidth)
  );
}

async function row(engine: PdfEngine): Promise<PageLineReport["row"]> {
  using mounted = await open(engine, { host: PHONE, width: 390 });
  const { reader } = mounted;
  const openRow = async () => {
    press(reader.root, "page-number");
    await until(
      "the row",
      () => reader.root.querySelector('[data-zpr-part="page-row"]') !== null,
    );
    return part(reader, "page-row");
  };
  const focusOnPaper = () => document.activeElement === pagesOf(reader);
  const first = await openRow();
  const label = await pageAfter(reader, () => type(first, "1"));
  const afterGo = focusOnPaper();

  const second = await openRow();
  await type(second, "");
  await frame();
  const answerToNothing = part(reader, "page-missing").textContent;
  // A tap on an iPhone takes the focus from the field and gives it to no button.
  (document.activeElement as HTMLElement).blur();
  press(second, "page-close");
  await frame();
  const afterClose = focusOnPaper();
  return {
    label,
    answerToNothing,
    countIsCut: await isCutInRow(engine, "of 209", {
      source: bytesSource("long.pdf", pagesPdf(209)),
      width: 200,
    }),
    pageInFileIsCut: await isCutInRow(engine, "Page 2 in the file", {
      width: 300,
    }),
    focusOnPaper: { afterGo, afterClose },
  };
}

async function hover(engine: PdfEngine): Promise<PageLineReport["hover"]> {
  using mounted = await open(engine, { kind: "hover", width: 400 });
  const { reader } = mounted;
  return {
    text: part(reader, "page-card").textContent,
    opens: reader.root.querySelector('[data-zpr-part="page-number"]') !== null,
  };
}

export async function run({ pressKey }: TestWindow): Promise<PageLineReport> {
  installStyles();
  addObsidianFocusRule();
  // The first Tab also gives this hidden window the focus.
  await pressKey("Tab");
  using engine = testEngine();
  return {
    side: await side(engine),
    panel: await panel(engine),
    foot: await foot(engine),
    row: await row(engine),
    hover: await hover(engine),
  };
}
