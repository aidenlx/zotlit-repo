import type { LowerEdge, PopoverCloseReason } from "#/core/host.ts";
import type { PdfEngine, ReaderZoom } from "#/core/index.ts";
import type { Mounted } from "#test/reader.ts";
import type { Shown } from "#test/surfaces.ts";

import { cell } from "#test/contributions.ts";
import { testHost } from "#test/host.ts";
import {
  addStyle,
  fixtureSource,
  frame,
  installStyles,
  mountFixture,
  observeFor,
  openWindow,
  part,
  stateWhere,
  testEngine,
  until,
  within,
} from "#test/reader.ts";
import { watchSurfaces } from "#test/surfaces.ts";

export interface DisplayReport {
  readonly keys: {
    readonly reachedByArrow: string | null | undefined;
    readonly zoomAfterEnter: ReaderZoom;
    readonly pressed: readonly (string | null)[];
    readonly open: boolean;
  };
  readonly zoom: {
    readonly zoomedIn: boolean;
    readonly backOut: boolean;
    readonly percent: ReaderZoom;
  };
  readonly closedBy: Readonly<Record<PopoverCloseReason, boolean>>;
  readonly narrow: {
    readonly pane: readonly [number, number];
    readonly panel: readonly [number, number];
  };
  readonly moved: {
    readonly leftBehind: boolean;
    readonly inTheNewWindow: boolean;
  };
  readonly closedByATransform: boolean;
  readonly focus: readonly {
    readonly part: string | undefined;
    readonly edge: string | undefined;
  }[];
  readonly fits: Readonly<
    Record<
      "Whole page" | "Fit height",
      {
        readonly inside: boolean;
        readonly fillsTheRoom: boolean;
      }
    >
  >;
  readonly covered: {
    readonly fitsAboveABar: boolean;
    readonly keyboard: {
      readonly keepsTheFit: boolean;
      readonly keepsItAtANewSize: boolean;
      readonly fitsOnceClosed: boolean;
      readonly fitsAPaneThatItLeftAsItWas: boolean;
    };
  };
  readonly goneWithTheReader: boolean;
  readonly phone: {
    readonly inSheet: boolean;
    readonly themed: readonly boolean[];
    readonly closed: boolean;
  };
  readonly reports: number;
}

const SOURCE = fixtureSource("pdf-reader/chrome.pdf");

const panel = (doc = document) =>
  doc.querySelector<HTMLElement>("[data-zpr-part='display-panel']");

const button = (name: string) =>
  [...document.querySelectorAll<HTMLElement>("button")].find(
    ({ ariaLabel, textContent }) => ariaLabel === name || textContent === name,
  )!;

const pressed = () =>
  [...panel()!.querySelectorAll("[data-pressed]")].map(
    ({ textContent }) => textContent,
  );

function key(name: string): void {
  const event = { key: name, bubbles: true, cancelable: true };
  const target = document.activeElement!;
  if (target.dispatchEvent(new KeyboardEvent("keydown", event)))
    if (name === "Enter") (target as HTMLElement).click();
  target.dispatchEvent(new KeyboardEvent("keyup", event));
}

async function openDisplay(
  { reader, host }: Mounted,
  next = watchSurfaces(host),
): Promise<Shown> {
  await within("open", reader.whenReady());
  const shown = next();
  part(reader, "display").click();
  return within("the panel", shown);
}

async function zoomFrom(mounted: Mounted): Promise<DisplayReport["zoom"]> {
  const { reader } = mounted;
  const press = async (name: string) => {
    const { scale } = reader.state.get();
    panel()!.querySelector<HTMLElement>(`[data-zpr-part="${name}"]`)!.click();
    const next = await within(
      name,
      stateWhere(reader, (state) => state.scale !== scale),
    );
    return { from: scale, to: next.scale, zoom: next.zoom };
  };
  const zoomedIn = await press("zoom-in");
  const zoomedOut = await press("zoom-out");
  await press("zoom-in");
  const { zoom } = await press("zoom-percent");
  return {
    zoomedIn: zoomedIn.to > zoomedIn.from,
    backOut: zoomedOut.to < zoomedOut.from,
    percent: zoom,
  };
}

async function closedBy(engine: PdfEngine): Promise<DisplayReport["closedBy"]> {
  using mounted = mountFixture(engine, { source: SOURCE });
  const next = watchSurfaces(mounted.host);
  const closes = async (reason: PopoverCloseReason) => {
    const { request, hidden } = await openDisplay(mounted, next);
    request.onCloseRequest!(reason);
    await within(`${reason} closes the panel`, hidden);
    return panel() === null;
  };
  return {
    escape: await closes("escape"),
    back: await closes("back"),
    outside: await closes("outside"),
  };
}

async function narrow(engine: PdfEngine): Promise<DisplayReport["narrow"]> {
  using mounted = mountFixture(engine, {
    source: SOURCE,
    kind: "embed",
    extensions: [
      {
        id: "with-more",
        attach: ({ reader }) => {
          reader.contribute("commands", [
            { id: "open", icon: "", name: "Open", blocked: null, run() {} },
          ]);
        },
      },
    ],
  });
  addStyle(mounted.element, "margin-left: 400px; width: 273px;");
  await openDisplay(mounted);
  const sides = (element: HTMLElement): readonly [number, number] => {
    const { left, right } = element.getBoundingClientRect();
    return [Math.round(left), Math.round(right)];
  };
  return { pane: sides(mounted.reader.root), panel: sides(panel()!) };
}

async function moved(engine: PdfEngine): Promise<DisplayReport["moved"]> {
  using other = openWindow();
  using mounted = mountFixture(engine, { source: SOURCE });
  const next = watchSurfaces(mounted.host);
  await openDisplay(mounted, next);
  const again = next();
  other.document.body.append(mounted.element);
  mounted.reader.windowMigrated();
  await within("the panel in the new window", again);
  return {
    leftBehind: panel() !== null,
    inTheNewWindow: panel(other.document) !== null,
  };
}

async function closedByATransform(engine: PdfEngine): Promise<boolean> {
  using mounted = mountFixture(engine, { source: SOURCE });
  const { hidden } = await openDisplay(mounted);
  await observeFor(100, "a panel at rest stays open");
  if (panel() === null) return false;
  for (let step = 1; step <= 20; step++) {
    mounted.element.style.transform = `translate(0, ${-2 * step}px)`;
    await frame();
  }
  await within("the move closes the panel", hidden);
  return panel() === null;
}

async function focusOver(engine: PdfEngine): Promise<DisplayReport["focus"]> {
  using mounted = mountFixture(engine, { source: SOURCE });
  const { reader, element } = mounted;
  await within("open", reader.whenReady());
  await within("settled", reader.settled());
  part(reader, "display").focus();
  const at = async (width: number) => {
    const { scale } = reader.state.get();
    const fitted = stateWhere(reader, (state) => state.scale !== scale);
    element.style.width = `${width}px`;
    await within("the fit to the new width", fitted);
    await within("settled after the fit", reader.settled());
    const focused = document.activeElement as HTMLElement;
    return {
      part: focused.dataset.zprPart,
      edge: focused.closest<HTMLElement>(
        "[data-zpr-part='bar'], [data-zpr-part='rail']",
      )?.dataset.zprPart,
    };
  };
  return [await at(400), await at(760)];
}

const PDFJS_VERTICAL_PADDING = 5;

const fills = (page: number, room: number) =>
  page <= room && room - page <= PDFJS_VERTICAL_PADDING;

async function fits(engine: PdfEngine): Promise<DisplayReport["fits"]> {
  using mounted = mountFixture(engine, { source: SOURCE });
  const { reader, element } = mounted;
  addStyle(
    element,
    "position: fixed; top: 0; left: 0; width: 480px; height: 300px;",
  );
  await openDisplay(mounted);
  const fit = async (name: string, zoom: ReaderZoom) => {
    button(name).click();
    await within(
      name,
      stateWhere(reader, (state) => state.zoom === zoom),
    );
    await within(name, reader.settled());
    const { div } = reader.pageAt(0)!;
    const page = div.getBoundingClientRect();
    const transparentBorder = div.clientTop;
    const { top } = reader.container.getBoundingClientRect();
    const bar = part(reader, "bar").getBoundingClientRect();
    return {
      inside:
        page.top + transparentBorder >= top &&
        page.bottom - transparentBorder <= bar.top,
      fillsTheRoom: fills(page.height, bar.top - top),
    };
  };
  return {
    "Whole page": await fit("Whole page", "page-fit"),
    "Fit height": await fit("Fit height", "page-height"),
  };
}

async function covered(engine: PdfEngine): Promise<DisplayReport["covered"]> {
  const edge = cell<LowerEdge>({ covered: 0, keyboard: 0 });
  using mounted = mountFixture(engine, {
    source: SOURCE,
    host: Object.assign(testHost(), { lowerEdge: edge }),
  });
  const { reader, element } = mounted;
  addStyle(
    element,
    "position: fixed; bottom: 0; left: 0; width: 480px; height: 400px;",
  );
  await within("open", reader.whenReady());
  reader.set({ zoom: "page-fit" });
  await within("the whole page", reader.settled());
  const pageHeight = () => reader.pageAt(0)!.div.offsetHeight;
  const fillsTheRoom = () =>
    fills(
      pageHeight(),
      part(reader, "bar").getBoundingClientRect().top -
        reader.container.getBoundingClientRect().top,
    );
  const fitsAgain = async (change: () => void) => {
    change();
    await within("the new fit", reader.settled());
    return fillsTheRoom();
  };
  const fitsAboveABar = await fitsAgain(() =>
    edge.set({ covered: 100, keyboard: 0 }),
  );
  const fitted = pageHeight();
  const resize = (paneHeight: number, keyboard: number) => {
    // Obsidian makes its app shorter by the keyboard.
    element.style.bottom = `${keyboard}px`;
    element.style.height = `${paneHeight - keyboard}px`;
    edge.set({ covered: Math.max(100, keyboard), keyboard });
  };
  const keepsTheFit = async (paneHeight: number, keyboard: number) => {
    resize(paneHeight, keyboard);
    await observeFor(200, "the keyboard changes no fit");
    return pageHeight() === fitted;
  };
  const whileOpen = await keepsTheFit(400, 200);
  const closed = await keepsTheFit(400, 0);
  await keepsTheFit(400, 200);
  const keepsItAtANewSize = await keepsTheFit(300, 150);
  const fitsOnceClosed = await fitsAgain(() => resize(300, 0));

  edge.set({ covered: 100, keyboard: 100 });
  element.style.height = "400px";
  await observeFor(200, "a new size under the keyboard");
  const fitsAPaneThatItLeftAsItWas = await fitsAgain(() =>
    edge.set({ covered: 100, keyboard: 0 }),
  );
  return {
    fitsAboveABar,
    keyboard: {
      keepsTheFit: whileOpen && closed,
      keepsItAtANewSize,
      fitsOnceClosed,
      fitsAPaneThatItLeftAsItWas,
    },
  };
}

export async function run(): Promise<DisplayReport> {
  installStyles();
  using engine = testEngine();
  const wide = mountFixture(engine, { source: SOURCE });
  await openDisplay(wide);
  button("Fit width").focus();
  key("ArrowRight");
  await until(
    "the next choice",
    () => document.activeElement !== button("Fit width"),
  );
  const reachedByArrow = document.activeElement?.textContent;
  key("Enter");
  const { zoom } = await within(
    "the zoom",
    stateWhere(wide.reader, (state) => state.zoom !== "page-width"),
  );
  await within("the fit", wide.reader.settled());
  const keys = {
    reachedByArrow,
    zoomAfterEnter: zoom,
    pressed: pressed(),
    open: panel() !== null,
  };
  const zoomed = await zoomFrom(wide);
  wide[Symbol.dispose]();
  const goneWithTheReader = panel() === null;

  using phone = mountFixture(engine, {
    source: SOURCE,
    host: Object.assign(testHost(), {
      platform: { phone: true, touchScreen: true },
    }),
  });
  const { hidden } = await openDisplay(phone);
  const before = phone.reader.state.get().themed;
  const inSheet = panel()!.closest("[role='dialog']") !== panel();
  panel()!.querySelector<HTMLElement>("[role='switch'] input")!.click();
  const { themed } = await within(
    "the theme",
    stateWhere(phone.reader, (state) => state.themed !== before),
  );
  button("Close").click();
  await within("Close closes the panel", hidden);
  return {
    keys,
    zoom: zoomed,
    closedBy: await closedBy(engine),
    narrow: await narrow(engine),
    moved: await moved(engine),
    closedByATransform: await closedByATransform(engine),
    focus: await focusOver(engine),
    fits: await fits(engine),
    covered: await covered(engine),
    goneWithTheReader,
    phone: { inSheet, themed: [before, themed], closed: panel() === null },
    reports: wide.host.reports.length + phone.host.reports.length,
  };
}
