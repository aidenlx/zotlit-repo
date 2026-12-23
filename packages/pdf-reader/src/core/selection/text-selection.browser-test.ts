import type { PdfReader, ReaderExtension } from "#/core/index.ts";
import type { FixturePdf } from "#test/fixtures.ts";
import type { TestHost } from "#test/host.ts";

import { testHost } from "#test/host.ts";
import {
  fixtureSource,
  forkText,
  frame,
  installStyles,
  mountFixture,
  observeFor,
  testEngine,
  until,
  within,
} from "#test/reader.ts";

type Point = readonly [x: number, y: number];

export interface TextSelectionReport {
  readonly word: string | null;
  readonly wordAgain: string | null;
  readonly dragged: string | null;
  readonly whileDragging: string | null;
  readonly movedEnd: string | null;
  readonly crossed: string | null;
  readonly afterLostTouch: string | null;
  readonly inEmptySpace: string | null;
  readonly scrolled: string | null;
  readonly pinched: string | null;
  readonly tapped: string | null;
  readonly mouse: string | null;
  readonly atEdge: { readonly lastLine: boolean; readonly scrollsOn: boolean };
  readonly nextPage: {
    readonly text: string | null;
    readonly pages: readonly number[];
  };
  readonly turned: {
    readonly wanted: string;
    readonly got: string | null;
    readonly offBy: number;
  };
  readonly columns: {
    readonly endsAboveStart: boolean;
    readonly handlesUnderBar: number;
    readonly overCoveredSpace: boolean;
  };
  readonly menus: {
    readonly afterSelecting: number;
    readonly copied: string | undefined;
    readonly more: readonly string[];
    readonly link: string | undefined;
    readonly onAnnotation: readonly string[];
    readonly selectedOnAnnotation: string | null;
    readonly barWithOtherControls: boolean;
    readonly barAfter: boolean;
  };
  readonly native: string;
}

let nextPointer = 1;

function pointer(
  type: string,
  [clientX, clientY]: Point,
  { id, by = "touch" }: { readonly id: number; readonly by?: string },
): void {
  const target =
    document.elementFromPoint(clientX, clientY) ?? document.documentElement;
  target.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      clientX,
      clientY,
      button: 0,
      pointerId: id,
      pointerType: by,
    }),
  );
}

class Hand {
  readonly #reader: PdfReader;

  constructor(reader: PdfReader) {
    this.#reader = reader;
  }

  get text(): string | null {
    return this.#reader.textSelection?.get()?.text ?? null;
  }

  tap(at: Point): void {
    const id = nextPointer++;
    pointer("pointerdown", at, { id });
    pointer("pointerup", at, { id });
  }

  async press(at: Point): Promise<{
    move(to: Point): Promise<void>;
    lift(): Promise<string | null>;
  }> {
    const id = nextPointer++;
    pointer("pointerdown", at, { id });
    await until(
      `the word under a finger at ${at.join()}`,
      () => this.marks().length > 0,
    );
    await until(
      `the drag of the press at ${at.join()} with ${this.text} selected`,
      () => this.#reader.textSelection?.get() === null,
    );
    return this.#held(id, at);
  }

  hold(end: "start" | "end"): {
    move(to: Point): Promise<void>;
    lift(): Promise<string | null>;
  } {
    const id = nextPointer++;
    const box = this.handle(end).getBoundingClientRect();
    const at: Point = [box.x + box.width / 2, box.y + box.height / 2];
    pointer("pointerdown", at, { id });
    return this.#held(id, at);
  }

  handle(end: "start" | "end"): HTMLElement {
    return this.#reader.root.querySelector<HTMLElement>(
      `[data-zpr-part='selection-handle'][data-end='${end}']`,
    )!;
  }

  marks(): DOMRect[] {
    return [
      ...this.#reader.root.querySelectorAll("[data-zpr-part='selection-mark']"),
    ].map((mark) => mark.getBoundingClientRect());
  }

  #held(id: number, from: Point) {
    let at = from;
    return {
      move: async (to: Point) => {
        at = to;
        pointer("pointermove", to, { id });
        await frame();
        await frame();
      },
      lift: async () => {
        pointer("pointerup", at, { id });
        await frame();
        return this.text;
      },
    };
  }
}

function boxOf(reader: PdfReader, pageIndex: number, text: string): DOMRect {
  const spans =
    reader
      .pageAt(pageIndex)
      ?.textLayer?.querySelectorAll("span:not(.markedContent)") ?? [];
  for (const span of spans) {
    const node = span.firstChild;
    const at = node?.textContent?.indexOf(text) ?? -1;
    if (!node || at < 0) continue;
    const range = document.createRange();
    range.setStart(node, at);
    range.setEnd(node, at + text.length);
    return range.getBoundingClientRect();
  }
  throw new Error(`Page ${pageIndex} shows no ${text}`);
}

const middle = (box: DOMRect): Point => [
  box.x + box.width / 2,
  box.y + box.height / 2,
];

async function mounted(name: FixturePdf, extension?: ReaderExtension<null>) {
  const host: TestHost = testHost(name);
  const fixture = mountFixture(engine, {
    source: fixtureSource(name),
    host: Object.assign(host, {
      ownTextSelection: true,
      legacyText: () => forkText(() => fixture.reader),
    }),
    ...(extension && { extensions: [extension] }),
  });
  const { reader } = fixture;
  await within("ready", reader.whenReady());
  await within("settled", reader.settled());
  await within("page 1", reader.whenRendered(0));
  return { fixture, reader, host, hand: new Hand(reader) };
}

async function gestures() {
  const { fixture, reader, hand } = await mounted("pdf-reader/chrome.pdf");
  using _ = fixture;
  const center = (text: string) => middle(boxOf(reader, 0, text));

  const word = await (await hand.press(center("resume"))).lift();
  const wordAgain = await (await hand.press(center("naive"))).lift();

  const drag = await hand.press(center("fox and"));
  await drag.move(center("the Fox"));
  const whileDragging = hand.text;
  const dragged = await drag.lift();

  const grip = hand.hold("end");
  const end = hand.handle("end").getBoundingClientRect();
  const from: Point = [end.x + end.width / 2, end.y + end.height / 2];
  const last = boxOf(reader, 0, "Fox.");
  const first = boxOf(reader, 0, "The fox and the Fox.");
  await grip.move([from[0] + last.width, from[1]]);
  const movedEnd = await grip.lift();

  const over = hand.hold("end");
  await over.move([from[0] - first.width - 40, from[1]]);
  const crossed = await over.lift();

  const lost = hand.hold("start");
  await lost.move(center("Introduction"));
  const afterLostTouch = await (await hand.press(center("foxes"))).lift();

  const empty = nextPointer++;
  const nowhere: Point = [
    reader.container.getBoundingClientRect().left + 500,
    middle(boxOf(reader, 0, "Go to page three"))[1] + 80,
  ];
  pointer("pointerdown", nowhere, { id: empty });
  await observeFor(700, "a long press in empty space selects nothing");
  pointer("pointerup", nowhere, { id: empty });
  const inEmptySpace = hand.text;

  const scroll = nextPointer++;
  pointer("pointerdown", center("not a"), { id: scroll });
  pointer("pointermove", center("resume"), { id: scroll });
  pointer("pointercancel", center("resume"), { id: scroll });
  const scrolled = hand.text;

  const pinch = nextPointer++;
  pointer("pointerdown", center("not a"), { id: pinch });
  const target = reader.pageAt(0)!.div;
  const touches = [1, 2].map(
    (identifier) => new Touch({ identifier, target, clientX: 9, clientY: 9 }),
  );
  target.dispatchEvent(
    new TouchEvent("touchstart", { bubbles: true, cancelable: true, touches }),
  );
  await observeFor(700, "a second finger ends the long press");
  target.dispatchEvent(new TouchEvent("touchend", { bubbles: true }));
  const pinched = hand.text;

  hand.tap(center("not a"));
  const tapped = hand.text;

  const mouse = nextPointer++;
  const by = "mouse";
  const start = boxOf(reader, 0, "foxes are");
  pointer("pointerdown", [start.left + 1, middle(start)[1]], { id: mouse, by });
  await until("the page text", () => {
    pointer("pointermove", [start.right - 1, middle(start)[1]], {
      id: mouse,
      by,
    });
    return hand.marks().length > 0;
  });
  pointer("pointerup", [start.right - 1, middle(start)[1]], { id: mouse, by });
  const mouseText = hand.text;

  reader.textSelection?.clear();
  const down = await hand.press(center("foxes"));
  const view = reader.container.getBoundingClientRect();
  await down.move([center("foxes")[0], view.bottom - 4]);
  await until("the scroll at the edge", () => reader.container.scrollTop > 200);
  await down.lift();
  const stopped = reader.container.scrollTop;
  await observeFor(100, "no scroll follows the end of the drag");
  const atEdge = {
    lastLine: hand.text?.endsWith("project page Go") ?? false,
    scrollsOn: reader.container.scrollTop !== stopped,
  };

  reader.textSelection?.clear();
  reader.container.scrollTop = 0;
  reader.set({ zoom: 0.4 });
  await within("page 2", reader.whenRendered(1));
  await within("settled", reader.settled());
  const across = await hand.press(center("foxes"));
  await across.move(middle(boxOf(reader, 1, "Methods")));
  await until("the text of both pages", () => hand.marks().length > 1);
  const nextPage = await across.lift();
  return {
    word,
    wordAgain,
    dragged,
    whileDragging,
    movedEnd,
    crossed,
    afterLostTouch,
    inEmptySpace,
    scrolled,
    pinched,
    tapped,
    mouse: mouseText,
    atEdge,
    nextPage: {
      text: nextPage,
      pages:
        reader.textSelection?.get()?.pages.map(({ pageIndex }) => pageIndex) ??
        [],
    },
    native: document.getSelection()?.toString() ?? "",
  };
}

async function turned(): Promise<TextSelectionReport["turned"]> {
  const { fixture, reader, hand } = await mounted(
    "excerpt-rendering/excerpt-rendering.pdf",
  );
  using _ = fixture;
  const pageIndex = 1;
  await reader.navigate({ pageIndex });
  await within("page 2", reader.whenRendered(pageIndex));
  await within("settled", reader.settled());
  const wanted = "rotation";
  const box = boxOf(reader, pageIndex, wanted);
  const got = await (await hand.press(middle(box))).lift();
  const [mark] = hand.marks();
  const [x, y] = middle(box);
  const [markX, markY] = mark ? middle(mark) : [0, 0];
  return { wanted, got, offBy: Math.hypot(markX - x, markY - y) };
}

async function columns(): Promise<TextSelectionReport["columns"]> {
  const { fixture, reader, hand } = await mounted(
    "sandve-2013/sandve-2013.pdf",
  );
  using _ = fixture;
  const pageIndex = 1;
  reader.set({ zoom: 0.6 });
  await reader.navigate({ pageIndex });
  await within("page 2", reader.whenRendered(pageIndex));
  await within("settled", reader.settled());
  const { div, textLayer } = reader.pageAt(pageIndex)!;
  const page = div.getBoundingClientRect();
  const view = reader.container.getBoundingClientRect();
  const lines = Array.from(textLayer!.querySelectorAll("span"), (span) =>
    span.getBoundingClientRect(),
  ).filter(
    ({ width, top, bottom }) =>
      width > page.width / 5 &&
      width < page.width / 2 &&
      top > view.top + 100 &&
      bottom < view.bottom - 100,
  );
  const start = lines.findLast(({ left }) => left === lines[0]!.left)!;
  const end = lines.find(
    ({ left, top }) => left > start.right && top > start.top - 95,
  )!;
  const drag = await hand.press([start.right - 4, middle(start)[1]]);
  await drag.move([end.left + 4, middle(end)[1]]);
  await drag.lift();
  const bar = reader.root
    .querySelector("[data-zpr-part='selection-bar']")!
    .getBoundingClientRect();
  const handles = (["start", "end"] as const).map((side) =>
    hand.handle(side).getBoundingClientRect(),
  );
  return {
    endsAboveStart: handles[1]!.top < handles[0]!.top,
    handlesUnderBar: handles.filter(
      (handle) =>
        handle.left < bar.right &&
        handle.right > bar.left &&
        handle.top < bar.bottom &&
        handle.bottom > bar.top,
    ).length,
    overCoveredSpace: await barOverCoveredSpace(reader, hand, lines[0]!),
  };
}

/** Obsidian's floating bar covers the last part of the page on a phone. */
async function barOverCoveredSpace(
  reader: PdfReader,
  hand: Hand,
  line: DOMRect,
): Promise<boolean> {
  const view = reader.container.getBoundingClientRect();
  const free = 130;
  reader.root.style.setProperty(
    "--view-bottom-spacing",
    `${view.height - free}px`,
  );
  const [x, y] = middle(line);
  const lineAt = 40;
  reader.container.scrollTop += y - view.top - lineAt;
  await (await hand.press([x, view.top + lineAt])).lift();
  const { bottom } = reader.root
    .querySelector("[data-zpr-part='selection-bar']")!
    .getBoundingClientRect();
  return bottom > view.top + free;
}

async function menus(): Promise<TextSelectionReport["menus"]> {
  let reader: PdfReader | null = null;
  const extension: ReaderExtension<null> = {
    id: "probe",
    attach: (context) => {
      reader = context.reader;
    },
  };
  const own = await mounted("pdf-reader/chrome.pdf", extension);
  using _ = own.fixture;
  const { host, hand } = own;
  const at = middle(boxOf(own.reader, 0, "resume"));
  const contextMenu = ([clientX, clientY]: Point) =>
    document.elementFromPoint(clientX, clientY)!.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX,
        clientY,
      }),
    );
  const press = await hand.press(at);
  contextMenu(at);
  await press.lift();
  await observeFor(100, "a long press that selects opens no menu");
  const afterSelecting = host.menus.length;

  const bar = () =>
    own.reader.root.querySelector<HTMLButtonElement>(
      "[data-zpr-part='selection-copy']",
    );
  bar()?.click();
  await until("the copy", () => host.copied.length > 0);
  const copied = host.copied.at(-1);
  own.reader.root
    .querySelector<HTMLButtonElement>("[data-zpr-part='selection-more']")
    ?.click();
  await until("the menu", () => host.menus.length > 0);
  const more = host.menus.at(-1)!.map(({ id }) => id);
  host.choose("copy-selection-link");
  const link = host.copied.at(-1);

  const release = reader!.textSelection!.hideBar();
  const barWithOtherControls = bar() !== null;
  release();
  const barAfter = bar() !== null;

  hand.tap(at);
  const annotated = middle(boxOf(own.reader, 0, "project page"));
  const shown = host.menus.length;
  const id = nextPointer++;
  pointer("pointerdown", annotated, { id });
  contextMenu(annotated);
  await until("the menu of the link", () => host.menus.length > shown);
  await observeFor(600, "the link keeps the press after its menu");
  pointer("pointerup", annotated, { id });
  return {
    afterSelecting,
    copied,
    more,
    link,
    onAnnotation: host.menus.at(-1)!.map((item) => item.id),
    selectedOnAnnotation: hand.text,
    barWithOtherControls,
    barAfter,
  };
}

let engine: ReturnType<typeof testEngine>;

export async function run(): Promise<TextSelectionReport> {
  installStyles();
  engine = testEngine();
  try {
    return {
      ...(await gestures()),
      turned: await turned(),
      columns: await columns(),
      menus: await menus(),
    };
  } finally {
    engine[Symbol.dispose]();
  }
}
