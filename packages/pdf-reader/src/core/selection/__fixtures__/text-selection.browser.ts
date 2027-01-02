import type {
  PdfReader,
  ReaderExtension,
  WholeDocumentSource,
} from "#/core/index.ts";
import type { FixturePdf } from "#test/fixtures.ts";
import type { TestHost } from "#test/host.ts";

import { writeHoldUnit } from "#/core/persist/settings.ts";
import { testHost } from "#test/host.ts";
import { buildPdf, bytesSource } from "#test/pdf.ts";
import {
  fixtureSource,
  frame,
  installStyles,
  mountFixture,
  observeFor,
  testEngine,
  until,
  within,
  scrollHandled,
} from "#test/reader.ts";

type Point = readonly [x: number, y: number];

export interface TextSelectionReport {
  readonly sentences: {
    readonly selections: readonly (string | null)[];
    readonly noticesAtRelease: readonly number[];
  };
  readonly word: string | null;
  readonly wordAgain: string | null;
  readonly dragged: string | null;
  readonly whileDragging: string | null;
  readonly whileMovingEnd: string | null;
  readonly movedEnd: string | null;
  readonly crossed: string | null;
  readonly afterLostTouch: string | null;
  readonly inEmptySpace: string | null;
  readonly scrolled: string | null;
  readonly pinched: string | null;
  readonly tapped: string | null;
  readonly mouse: string | null;
  readonly clickAllowedAfter: {
    readonly longPress: boolean;
    readonly movedEnd: boolean;
    readonly tap: boolean;
  };
  readonly atEdge: { readonly lastLine: boolean; readonly scrollsOn: boolean };
  readonly fromEdge: {
    readonly alongTopLine: HandleDrag;
    readonly alongLastLine: HandleDrag;
    readonly backToLastLine: HandleDrag;
    readonly upScrolls: boolean;
    readonly downScrolls: boolean;
  };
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
  readonly besideLineEnd: {
    readonly pastStamp: string | null;
    readonly droppedByStamp: string | null;
    readonly grabbedAgain: string | null;
    readonly pastShortLine: string | null;
    readonly byNextColumn: string | null;
    readonly besideStamp: string | null;
    readonly onTurnedPage: string | null;
    readonly pressedByStamp: string | null;
    readonly cutAtEmptyPage: string | null;
  };
  readonly bracket: {
    readonly forward: string | null;
    readonly backward: string | null;
  };
  readonly systemEdge: {
    readonly startClear: boolean;
    readonly startMovedIn: string | null;
    readonly endClear: boolean;
    readonly endMovedIn: string | null;
    readonly leavesWithText: boolean;
  };
  readonly menus: {
    readonly afterSelecting: number;
    readonly copied: string | undefined;
    readonly more: readonly string[];
    readonly link: string | undefined;
    readonly quoted: string | undefined;
    readonly onAnnotation: readonly string[];
    readonly selectedOnAnnotation: string | null;
    readonly barWithOtherControls: boolean;
    readonly barAfter: boolean;
  };
  readonly native: string;
  readonly onHighlight: {
    readonly held: string | null;
    readonly cardAfterHold: boolean;
    readonly heldAgain: {
      readonly selected: string | null;
      readonly menu: readonly string[];
      readonly card: boolean;
    };
    readonly dragged: string | null;
    readonly adjusted: string | null;
    readonly tapped: string | null;
    readonly cardAfterTap: boolean;
    readonly cardStaysAfterSecondTap: boolean;
  };
  readonly fileReplacedBehindAnotherTab: {
    readonly chosen: string | null;
    readonly left: string | null;
    readonly takesBack: { readonly before: boolean; readonly after: boolean };
    readonly takesEscape: boolean;
  };
}

interface HandleDrag {
  readonly text: string | null;
  readonly scrolled: number;
}

let nextPointer = 1;

function pointer(
  type: string,
  [clientX, clientY]: Point,
  {
    id,
    by = "touch",
    timeStamp,
  }: {
    readonly id: number;
    readonly by?: string;
    readonly timeStamp?: number;
  },
): void {
  const target =
    document.elementFromPoint(clientX, clientY) ?? document.documentElement;
  const event = new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX,
    clientY,
    button: 0,
    pointerId: id,
    pointerType: by,
  });
  if (timeStamp !== undefined)
    Object.defineProperty(event, "timeStamp", { value: timeStamp });
  target.dispatchEvent(event);
}

function contextMenu([clientX, clientY]: Point): void {
  document.elementFromPoint(clientX, clientY)!.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX,
      clientY,
    }),
  );
}

function liftAllowsClick(at: Point, id: number): boolean {
  pointer("pointerup", at, { id });
  const target = document.elementFromPoint(...at) ?? document.documentElement;
  return target.dispatchEvent(
    new TouchEvent("touchend", { bubbles: true, cancelable: true }),
  );
}

class Hand {
  readonly #reader: PdfReader;
  clickAllowed = false;

  constructor(reader: PdfReader) {
    this.#reader = reader;
  }

  get text(): string | null {
    const selected = this.#reader.textSelection?.get() ?? null;
    return selected === "adjusting" ? selected : (selected?.text ?? null);
  }

  get pages(): number[] {
    const selected = this.#reader.textSelection?.get() ?? null;
    return selected === null || selected === "adjusting"
      ? []
      : selected.pages.map(({ pageIndex }) => pageIndex);
  }

  tap(at: Point, timeStamp?: number): void {
    const id = nextPointer++;
    pointer("pointerdown", at, { id, timeStamp });
    this.clickAllowed = liftAllowsClick(at, id);
  }

  async press(at: Point): Promise<{
    move(to: Point): Promise<void>;
    lift(to?: Point): Promise<string | null>;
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

  async moveEnd(
    end: "start" | "end",
    path: readonly Point[],
  ): Promise<string | null> {
    const [x, y] = middle(this.handle(end).getBoundingClientRect());
    const [endX, endY] = middle(
      this.handle(end)
        .querySelector("[data-zpr-part='selection-stem']")!
        .getBoundingClientRect(),
    );
    const grip = this.hold(end);
    for (const [toX, toY] of path)
      await grip.move([toX + x - endX, toY + y - endY]);
    return grip.lift();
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
      lift: async (to?: Point) => {
        if (to) pointer("pointermove", to, { id });
        this.clickAllowed = liftAllowsClick(to ?? at, id);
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

async function mounted(
  name: FixturePdf | WholeDocumentSource,
  extension?: ReaderExtension<null>,
  { systemEdge, wordMode = true }: {
    systemEdge?: number;
    wordMode?: boolean;
  } = {},
) {
  const source = typeof name === "string" ? fixtureSource(name) : name;
  const host: TestHost = testHost(source.name);
  if (wordMode) writeHoldUnit(host, "word");
  const fixture = mountFixture(engine, {
    source,
    host: Object.assign(host, { ownTextSelection: true, systemEdge }),
    ...(extension && { extensions: [extension] }),
  });
  const { reader } = fixture;
  await within("ready", reader.whenReady());
  await within("settled", reader.settled());
  await within("page 1", reader.whenRendered(0));
  return { fixture, reader, host, hand: new Hand(reader) };
}

async function sentences() {
  const { fixture, reader, hand, host } = await mounted(
    bytesSource("stamped.pdf", stampedPaper()),
    undefined,
    { wordMode: false },
  );
  using _ = fixture;
  await reader.navigate({ pageIndex: 6 });
  await within("page 7", reader.whenRendered(6));
  await within("settled", reader.settled());
  const center = (text: string) => middle(boxOf(reader, 6, text));
  const first = center("claim");
  const last = center("next");
  const press = await hand.press(first);
  await press.move(last);
  await press.move([last[0], last[1] + 50]);
  const moved = await press.lift();
  reader.textSelection?.clear();
  const back = await hand.press(first);
  let notices = 0;
  host.notify = () => notices++;
  await back.move(center("mass"));
  const returned = await back.lift(first);
  const onReturn = notices;
  const shorter = await hand.moveEnd("end", [center("its")]);
  reader.textSelection?.clear();
  const fallback = await (await hand.press(first)).lift(center("mass"));
  return {
    selections: [moved, returned, shorter, fallback],
    noticesAtRelease: [onReturn, notices],
  };
}

async function gestures() {
  const { fixture, reader, hand } = await mounted("pdf-reader/chrome.pdf");
  using _ = fixture;
  const center = (text: string) => middle(boxOf(reader, 0, text));

  const word = await (await hand.press(center("resume"))).lift();
  const afterLongPress = hand.clickAllowed;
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
  const whileMovingEnd = hand.text;
  const movedEnd = await grip.lift();
  const afterMovedEnd = hand.clickAllowed;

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
    new TouchEvent("touchstart", {
      bubbles: true,
      cancelable: true,
      touches,
      changedTouches: touches,
    }),
  );
  await observeFor(700, "a second finger ends the long press");
  target.dispatchEvent(new TouchEvent("touchend", { bubbles: true }));
  const pinched = hand.text;

  hand.tap(center("not a"));
  const tapped = hand.text;
  const afterTap = hand.clickAllowed;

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
    whileMovingEnd,
    movedEnd,
    crossed,
    afterLostTouch,
    inEmptySpace,
    scrolled,
    pinched,
    tapped,
    mouse: mouseText,
    clickAllowedAfter: {
      longPress: afterLongPress,
      movedEnd: afterMovedEnd,
      tap: afterTap,
    },
    atEdge,
    nextPage: {
      text: nextPage,
      pages: hand.pages,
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

async function barOverCoveredSpace(
  reader: PdfReader,
  hand: Hand,
  line: DOMRect,
): Promise<boolean> {
  const view = reader.container.getBoundingClientRect();
  const free = 130;
  reader.root.style.setProperty(
    "--zotlit-covered-bottom",
    `${window.innerHeight - view.top - free}px`,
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

function stampedPaper(): Uint8Array {
  const text = (x: number, y: number, words: string) =>
    `BT /F1 12 Tf ${x} ${y} Td (${words}) Tj ET`;
  const turned = (x: number, y: number, words: string) =>
    `BT /F1 12 Tf 0 1 -1 0 ${x} ${y} Tm (${words}) Tj ET`;
  const lines = (x: number, y: number, words: readonly string[]) =>
    words.map((line, at) => text(x, y - at * 14, line));
  const pages = [
    [
      ...lines(72, 420, [
        "The left column begins with a line",
        "that is as wide as the whole column",
        "short left end.",
      ]),
      ...lines(330, 420, [
        "Second column starts on this line",
        "and it goes on with another wide line",
        "that is as wide as the whole column",
        "short right end.",
      ]),
      turned(30, 300, "Stamp that runs up the margin of the page"),
    ],
    lines(72, 720, ["Another page begins here with a line", "and one more."]),
    [
      text(72, 580, "Running header of a page with a wide table"),
      turned(200, 520, "Table of the numbers that need a wide page"),
      turned(214, 520, "First row of the turned table with a number"),
    ],
    [text(72, 580, "Some words before a page with no text")],
    [],
    [text(72, 720, "The text after a page that has none.")],
    [
      text(72, 746, "mass = 3."),
      text(72, 720, "A claim with its source [16]. And the next."),
    ],
  ];
  return buildPdf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${pages.map((_, at) => `${3 + at * 2} 0 R`).join(" ")}] /Count ${pages.length} >>`,
    ...pages.flatMap((content, at) => {
      const stream = content.join("\n");
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 ${content.length > 0 ? 792 : 60}] /Contents ${4 + at * 2} 0 R /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> >>`,
        `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
      ];
    }),
  ]);
}

async function besideLineEnd(): Promise<TextSelectionReport["besideLineEnd"]> {
  const { fixture, reader, hand } = await mounted(
    bytesSource("stamped.pdf", stampedPaper()),
  );
  using _ = fixture;
  reader.set({ zoom: 0.3 });
  await within("page 2", reader.whenRendered(1));
  await within("settled", reader.settled());
  const at = (pageIndex: number, words: string) =>
    middle(boxOf(reader, pageIndex, words));
  const startOf = (pageIndex: number, words: string): Point => {
    const box = boxOf(reader, pageIndex, words);
    return [box.left + 1, middle(box)[1]];
  };
  const rightOf = (words: string, by: number): Point => {
    const box = boxOf(reader, 0, words);
    return [box.right + by, middle(box)[1]];
  };
  const select = async (pageIndex: number, word: string) => {
    reader.textSelection?.clear();
    await (await hand.press(at(pageIndex, word))).lift();
  };
  const blank = [rightOf("right end.", 6), rightOf("right end.", 12)];

  await select(1, "begins");
  const pastStamp = await hand.moveEnd("start", [
    ...blank,
    startOf(0, "another"),
  ]);

  await select(1, "begins");
  const droppedByStamp = await hand.moveEnd("start", blank);
  const grabbedAgain = await hand.moveEnd("start", [startOf(0, "another")]);

  await select(0, "starts");
  const pastShortLine = await hand.moveEnd("start", [
    at(0, "short"),
    rightOf("left end.", 6),
    rightOf("left end.", 12),
  ]);

  await select(0, "end.");
  const byNextColumn = await hand.moveEnd("end", [
    [boxOf(reader, 0, "short right end.").left - 4, at(0, "end.")[1]],
  ]);

  await select(0, "Stamp");
  const margin = boxOf(reader, 0, "margin");
  const besideStamp = await hand.moveEnd("end", [
    [margin.right + 4, margin.top + 1],
  ]);

  await select(0, "right");
  const stamp = boxOf(reader, 0, "Stamp that runs up the margin of the page");
  const text = boxOf(reader, 0, "short left end.");
  const pressedByStamp = await (
    await hand.press([
      text.left - (text.left - stamp.right) / 4,
      middle(text)[1],
    ])
  ).lift();

  await reader.navigate({ pageIndex: 1 });
  await within("page 3", reader.whenRendered(2));
  await within("settled", reader.settled());
  await select(1, "more");
  const onTurnedPage = await hand.moveEnd("end", [at(2, "ow")]);

  await reader.navigate({ pageIndex: 3 });
  await within("page 6", reader.whenRendered(5));
  await within("settled", reader.settled());
  await select(3, "before");
  await hand.moveEnd("end", [at(5, "after")]);
  reader.textSelection?.endOn(4);
  const cutAtEmptyPage = await hand.moveEnd("start", [startOf(3, "words")]);
  return {
    pastStamp,
    droppedByStamp,
    grabbedAgain,
    pastShortLine,
    byNextColumn,
    besideStamp,
    onTurnedPage,
    pressedByStamp,
    cutAtEmptyPage,
  };
}

async function bracket(): Promise<TextSelectionReport["bracket"]> {
  const { fixture, reader, hand } = await mounted(
    bytesSource("stamped.pdf", stampedPaper()),
  );
  using _ = fixture;
  const pageIndex = 6;
  await reader.navigate({ pageIndex });
  await within("page 7", reader.whenRendered(pageIndex));
  await within("settled", reader.settled());
  const across = async (first: string, last: string) => {
    reader.textSelection?.clear();
    const drag = await hand.press(middle(boxOf(reader, pageIndex, first)));
    await drag.move(middle(boxOf(reader, pageIndex, last)));
    return drag.lift();
  };
  return {
    forward: await across("claim", "16"),
    backward: await across("16", "claim"),
  };
}

async function fromEdge(): Promise<TextSelectionReport["fromEdge"]> {
  const { fixture, reader, hand } = await mounted(
    bytesSource("stamped.pdf", stampedPaper()),
  );
  using _ = fixture;
  reader.set({ zoom: 2 });
  await within("settled", reader.settled());
  const { container } = reader;
  const view = container.getBoundingClientRect();
  const lineFromEdge = 45;
  const line = () => boxOf(reader, 0, "that is as wide as the whole column");
  const dragHandle = async (
    end: "start" | "end",
    path: (at: { from: Point; lineEnd: number }) => readonly Point[],
  ): Promise<HandleDrag> => {
    reader.textSelection?.clear();
    container.scrollTop +=
      end === "start"
        ? line().top - view.top - lineFromEdge
        : line().bottom - view.bottom + lineFromEdge;
    const box = line();
    const wordX = end === "start" ? box.right - 8 : box.left + 8;
    await (await hand.press([wordX, middle(box)[1]])).lift();
    const before = container.scrollTop;
    const from = middle(hand.handle(end).getBoundingClientRect());
    const [stemX] = middle(
      hand
        .handle(end)
        .querySelector("[data-zpr-part='selection-stem']")!
        .getBoundingClientRect(),
    );
    const lineEnd =
      from[0] + (end === "start" ? box.left + 1 : box.right - 1) - stemX;
    const grip = hand.hold(end);
    for (const to of path({ from, lineEnd })) await grip.move(to);
    await observeFor(200, "the finger rests at the end of its way");
    const scrolled = container.scrollTop - before;
    return { text: await grip.lift(), scrolled };
  };
  return {
    alongTopLine: await dragHandle("start", ({ from: [, y], lineEnd }) => [
      [lineEnd, y],
    ]),
    alongLastLine: await dragHandle("end", ({ from: [, y], lineEnd }) => [
      [lineEnd, y + 2],
    ]),
    backToLastLine: await dragHandle("end", ({ from: [x, y], lineEnd }) => [
      [x, y - 60],
      [lineEnd, y],
    ]),
    upScrolls:
      (await dragHandle("start", ({ from: [x, y] }) => [[x, y - 40]]))
        .scrolled < 0,
    downScrolls:
      (
        await dragHandle("end", ({ from: [x] }) => [
          [x, window.innerHeight - 1],
        ])
      ).scrolled > 0,
  };
}

async function besideSystemEdge(): Promise<TextSelectionReport["systemEdge"]> {
  const systemEdge = 32;
  const { fixture, reader, hand } = await mounted(
    bytesSource("stamped.pdf", stampedPaper()),
    undefined,
    { systemEdge },
  );
  using _ = fixture;
  reader.set({ zoom: 2 });
  await within("settled", reader.settled());
  const { container } = reader;
  const view = container.getBoundingClientRect();
  const fromEdge = 10;
  const line = () => boxOf(reader, 0, "and it goes on with another wide line");
  const scrollAcross = async (by: number) => {
    const handled = scrollHandled(container);
    container.scrollLeft += by;
    await within("the sideways scroll", handled);
  };
  const sides = (end: "start" | "end") =>
    hand.handle(end).getBoundingClientRect();
  const center = (end: "start" | "end", part: "dot" | "stem") =>
    middle(
      hand
        .handle(end)
        .querySelector(`[data-zpr-part='selection-${part}']`)!
        .getBoundingClientRect(),
    )[0];

  container.scrollTop += line().top - view.top - view.height / 2;
  await scrollAcross(line().left - view.left - 100);
  await (await hand.press(middle(boxOf(reader, 0, "goes")))).lift();
  await hand.moveEnd("start", [[line().left + 1, middle(line())[1]]]);
  await scrollAcross(line().left - view.left - fromEdge);
  const startClear = sides("start").left >= systemEdge;
  const goes = boxOf(reader, 0, "goes");
  const startMovedIn = await hand.moveEnd("start", [
    [goes.left + 1, middle(goes)[1]],
  ]);

  await scrollAcross(line().right - view.right + 100);
  reader.textSelection?.clear();
  await (await hand.press(middle(boxOf(reader, 0, "another")))).lift();
  await hand.moveEnd("end", [[line().right - 1, middle(line())[1]]]);
  await scrollAcross(line().right - view.right + fromEdge);
  const endClear = sides("end").right <= window.innerWidth - systemEdge;
  const another = boxOf(reader, 0, "another");
  const endMovedIn = await hand.moveEnd("end", [
    [another.right - 1, middle(another)[1]],
  ]);
  await scrollAcross(boxOf(reader, 0, "another").right - view.right - fromEdge);
  return {
    startClear,
    startMovedIn,
    endClear,
    endMovedIn,
    leavesWithText: Math.abs(center("end", "dot") - center("end", "stem")) < 1,
  };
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
  Object.assign(host, { linksPosition: true });
  own.reader.root
    .querySelector<HTMLButtonElement>("[data-zpr-part='selection-more']")
    ?.click();
  await until("the menu", () => host.menus.length > 0);
  const more = host.menus.at(-1)!.map(({ id }) => id);
  host.choose("copy-selection-link");
  const link = host.copied.at(-1);
  Object.assign(host, { linksPosition: false });
  const before = host.menus.length;
  own.reader.root
    .querySelector<HTMLButtonElement>("[data-zpr-part='selection-more']")
    ?.click();
  await until(
    "the menu with a link to the text",
    () => host.menus.length > before,
  );
  host.choose("copy-selection-link");
  const quoted = host.copied.at(-1);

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
    quoted,
    onAnnotation: host.menus.at(-1)!.map((item) => item.id),
    selectedOnAnnotation: hand.text,
    barWithOtherControls,
    barAfter,
  };
}

async function onHighlight(): Promise<TextSelectionReport["onHighlight"]> {
  const { fixture, reader, host, hand } = await mounted(
    "pdf-reader/chrome.pdf",
  );
  using _ = fixture;
  const pageIndex = 1;
  await reader.navigate({ pageIndex });
  await within("page 2", reader.whenRendered(pageIndex));
  await within("settled", reader.settled());
  const center = (text: string) => middle(boxOf(reader, pageIndex, text));
  const card = () =>
    reader.root.querySelector("[data-zpr-part='annotation-popup']") !== null;

  fixture.element.style.transformOrigin = "top left";
  fixture.element.style.transform = "scale(0.6)";
  await (await hand.press(center("sentence"))).lift();
  await observeFor(100, "the lift of a long press opens no card");
  const held = hand.text;
  const cardAfterHold = card();

  const id = nextPointer++;
  pointer("pointerdown", center("sentence"), { id });
  contextMenu(center("sentence"));
  await until("the menu of the selected word", () => host.menus.length > 0);
  pointer("pointerup", center("sentence"), { id });
  await observeFor(300, "the lift after the menu opens no card");
  const heldAgain = {
    selected: hand.text,
    menu: host.menus.at(-1)!.map((item) => item.id),
    card: card(),
  };

  const drag = await hand.press(center("highlighted"));
  await drag.move(center("sentence"));
  const dragged = await drag.lift();

  const sentence = boxOf(reader, pageIndex, "sentence");
  const adjusted = await hand.moveEnd("start", [
    [sentence.left + 1, middle(sentence)[1]],
  ]);
  const [x, y] = center("sentence");
  hand.tap([x, y], 1000);
  await until("the card of the highlight", card);
  const popup = reader.root.querySelector("[data-zpr-part='annotation-popup']")!;
  hand.tap([x + 10, y], 1200);
  await observeFor(300, "the second tap leaves the card as it is");
  return {
    held,
    cardAfterHold,
    heldAgain,
    dragged,
    adjusted,
    tapped: hand.text,
    cardAfterTap: card(),
    cardStaysAfterSecondTap: popup.isConnected,
  };
}

async function fileReplacedBehindAnotherTab(): Promise<
  TextSelectionReport["fileReplacedBehindAnotherTab"]
> {
  const source = fixtureSource("pdf-reader/chrome.pdf");
  const { fixture, reader, host, hand } = await mounted(source);
  using _ = fixture;
  let holds = 0;
  Object.assign(host, {
    holdBack: () => {
      holds++;
      return () => {
        holds--;
      };
    },
  });
  const at = middle(boxOf(reader, 0, "resume"));
  const chosen = await (await hand.press(at)).lift();
  const before = holds > 0;
  const show = async (display: "none" | "") => {
    fixture.element.style.display = display;
    await frame();
    await frame();
  };
  await show("none");
  source.change();
  await until("the new file", () => source.reads > 1);
  await show("");
  await within("ready", reader.whenReady());
  await within("settled in front", reader.settled());
  return {
    chosen,
    left: hand.text,
    takesBack: { before, after: holds > 0 },
    takesEscape: reader.command("escape"),
  };
}

let engine: ReturnType<typeof testEngine>;

export async function run(): Promise<TextSelectionReport> {
  installStyles();
  engine = testEngine();
  try {
    return {
      sentences: await sentences(),
      ...(await gestures()),
      turned: await turned(),
      columns: await columns(),
      besideLineEnd: await besideLineEnd(),
      bracket: await bracket(),
      fromEdge: await fromEdge(),
      systemEdge: await besideSystemEdge(),
      menus: await menus(),
      onHighlight: await onHighlight(),
      fileReplacedBehindAnotherTab: await fileReplacedBehindAnotherTab(),
    };
  } finally {
    engine[Symbol.dispose]();
  }
}
