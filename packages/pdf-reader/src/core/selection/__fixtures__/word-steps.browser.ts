import type {
  ReaderColor,
  ReadyMarks,
} from "#/core/extensions/contribution.ts";
import type { PdfReader, ReaderHost } from "#/core/index.ts";
import type { Mounted } from "#test/reader.ts";

import { testHost } from "#test/host.ts";
import {
  fixtureSource,
  frame,
  installStyles,
  mountFixture,
  observeFor,
  pagesOf,
  part,
  testEngine,
  until,
  within,
} from "#test/reader.ts";

type Box = readonly [left: number, top: number, width: number, height: number];

export interface WordStepsReport {
  readonly drag: {
    readonly whileDragging: string | null;
    readonly stripWhileDragging: boolean;
    readonly words: string | null;
    readonly stripAfterLift: boolean;
    readonly afterCollapse: string | null;
  };
  readonly keyboard: readonly (string | null)[];
  readonly twoPages: readonly number[];
  readonly page: readonly number[];
  readonly keys: {
    readonly marked: readonly string[];
    readonly stripAfterMark: boolean;
    readonly selectionAfterMark: string;
    readonly ignored: readonly string[];
  };
  readonly underlines: {
    readonly key: AfterAction;
    readonly menu: AfterAction;
    readonly refused: AfterAction;
  };
  readonly failed: {
    readonly asked: number;
    readonly words: string | null;
    readonly strip: boolean;
  };
  readonly row: {
    readonly marked: readonly string[];
    readonly moved: readonly string[];
    readonly colors: number;
    readonly chosen: readonly (string | undefined)[];
    readonly recolored: readonly string[];
    readonly commented: number;
  };
  readonly form: {
    readonly wide: readonly (string | undefined)[];
    readonly chosen: readonly (string | undefined)[];
    readonly recolored: readonly string[];
    readonly off: readonly boolean[];
  };
  readonly grip: {
    readonly clear: boolean;
    readonly overLine: boolean;
    readonly wordsHidden: boolean;
  };
  readonly foot: { readonly beside: boolean; readonly hidden: boolean };
  readonly open: readonly number[];
  readonly sentence: readonly (string | boolean | null)[];
  readonly copies: readonly string[];
  readonly blocked: readonly (string | undefined)[];
  readonly alone: readonly (string | undefined)[];
  readonly reports: number;
}

interface AfterAction {
  readonly underlined: readonly string[];
  readonly words: string | null;
  readonly strip: boolean;
}

const COLORS: readonly ReaderColor[] = [
  "#ffd400",
  "#ff6666",
  "#5fb236",
  "#2ea8e5",
  "#a28ae5",
  "#e56eee",
  "#f19837",
  "#aaaaaa",
].map((value) => ({ value, name: value }));

const engine = testEngine();

function wordsOf({ textSelection }: PdfReader): string | null {
  const words = textSelection.get();
  return words === null || words === "adjusting" ? words : words.text;
}

const has = (reader: PdfReader, name: string) =>
  reader.root.querySelector(`[data-zpr-part='${name}']`) !== null;

const partsIn = (reader: PdfReader, name: string) =>
  [...part(reader, name).querySelectorAll<HTMLElement>("button")].map(
    ({ dataset }) => dataset.zprPart,
  );

function endOf(
  reader: PdfReader,
  text: string,
  { page = 0, edge = "start" }: { page?: number; edge?: "start" | "end" } = {},
) {
  const layer = reader.pageAt(page)!.textLayer!;
  for (const span of layer.querySelectorAll("span:not(.markedContent)")) {
    const node = span.firstChild;
    const from = node?.textContent?.indexOf(text) ?? -1;
    if (!node || from < 0) continue;
    const offset = edge === "start" ? from : from + text.length;
    const range = document.createRange();
    range.setStart(node, from);
    range.setEnd(node, from + text.length);
    const { left, right, top, bottom } = range.getBoundingClientRect();
    return {
      node,
      offset,
      x: edge === "start" ? left + 0.5 : right - 0.5,
      y: (top + bottom) / 2,
    };
  }
  throw new Error(`Page ${page} shows no ${text}`);
}

type End = ReturnType<typeof endOf>;

function mouse(type: string, { node, x, y }: End): void {
  node.parentElement!.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      clientX: x,
      clientY: y,
      button: 0,
      pointerId: 1,
      pointerType: "mouse",
    }),
  );
}

async function select(from: End, to: End): Promise<void> {
  const changed = new Promise((resolve) => {
    document.addEventListener("selectionchange", resolve, { once: true });
  });
  document
    .getSelection()!
    .setBaseAndExtent(from.node, from.offset, to.node, to.offset);
  await changed;
}

async function drag(from: End, to: End): Promise<void> {
  mouse("pointerdown", from);
  await select(from, to);
  mouse("pointerup", to);
  await frame();
}

async function choose(reader: PdfReader, text: string): Promise<void> {
  await drag(endOf(reader, text), endOf(reader, text, { edge: "end" }));
  await until(`the words ${text}`, () => wordsOf(reader) === text);
}

function press(
  reader: PdfReader,
  key: string,
  {
    target = pagesOf(reader),
    ...options
  }: KeyboardEventInit & { readonly target?: HTMLElement } = {},
): void {
  target.dispatchEvent(
    new KeyboardEvent("keydown", {
      key,
      bubbles: true,
      cancelable: true,
      ...options,
    }),
  );
}

async function opened(
  style = "",
  name: Parameters<typeof fixtureSource>[0] = "pdf-reader/chrome.pdf",
  device: Partial<ReaderHost> = {},
): Promise<Mounted> {
  const source = fixtureSource(name);
  const host = Object.assign(testHost(source.name), device);
  const mounted = mountFixture(engine, { source, host });
  mounted.element.style.cssText += style;
  const { reader } = mounted;
  await within("ready", reader.whenReady());
  await within("settled", reader.settled());
  await within("page 1", reader.whenRendered(0));
  return mounted;
}

function marking(
  { reader }: Mounted,
  { mark, makes = true }: { mark?: ReadyMarks["mark"]; makes?: boolean } = {},
) {
  const log = {
    marked: [] as string[],
    recolored: [] as string[],
    underlined: [] as string[],
    commented: 0,
    end: () => contribution[Symbol.dispose](),
  };
  const contribution = reader.contribute("selection", {
    marks: {
      kind: "ready",
      colors: COLORS,
      recent: COLORS.slice(0, 3),
      color: COLORS[0]!,
      mark:
        mark ??
        (async ({ text }, { value }) => {
          log.marked.push(`${text} ${value}`);
          return {
            recolor: (color) => {
              log.recolored.push(color.value);
            },
            comment: () => {
              log.commented++;
            },
          };
        }),
      comment: () => {
        log.commented++;
      },
    },
    actions: [
      {
        id: "underline",
        icon: "underline",
        name: "Underline",
        blocked: null,
        key: "u",
        run: async ({ text }) => {
          log.underlined.push(text);
          return makes;
        },
      },
    ],
  });
  return log;
}

async function dragging(): Promise<WordStepsReport["drag"]> {
  using mounted = await opened();
  const { reader } = mounted;
  const from = endOf(reader, "resume");
  const to = endOf(reader, "resume", { edge: "end" });
  mouse("pointerdown", from);
  await select(from, to);
  await frame();
  const whileDragging = wordsOf(reader);
  const stripWhileDragging = has(reader, "selection-strip");
  mouse("pointerup", to);
  await until("the words", () => wordsOf(reader) === "resume");
  await frame();
  const words = wordsOf(reader);
  const stripAfterLift = has(reader, "selection-strip");

  mouse("pointerdown", from);
  await select(from, from);
  mouse("pointerup", from);
  await frame();
  return {
    whileDragging,
    stripWhileDragging,
    words,
    stripAfterLift,
    afterCollapse: wordsOf(reader),
  };
}

async function byKeyboard(): Promise<WordStepsReport["keyboard"]> {
  using mounted = await opened();
  const { reader } = mounted;
  const told: (string | null)[] = [];
  using stack = new DisposableStack();
  stack.defer(
    reader.textSelection.subscribe(() => told.push(wordsOf(reader))),
  );
  await select(
    endOf(reader, "resume"),
    endOf(reader, "resume", { edge: "end" }),
  );
  await until("the words at rest", () => wordsOf(reader) === "resume");
  return [...told];
}

async function pages(): Promise<
  Pick<WordStepsReport, "twoPages" | "page">
> {
  using mounted = await opened("height: 1400px;");
  const { reader } = mounted;
  await within("page 2", reader.whenRendered(1));
  const pagesChosen = () => {
    const words = reader.textSelection.get();
    return words === null || words === "adjusting"
      ? []
      : words.pages.map(({ pageIndex }) => pageIndex);
  };
  await drag(
    endOf(reader, "resume"),
    endOf(reader, "Methods", { page: 1, edge: "end" }),
  );
  await until("words on two pages", () => pagesChosen().length === 2);
  const twoPages = pagesChosen();
  reader.textSelection.choosePage(1);
  await until("the second page", () => pagesChosen().length === 1);
  return { twoPages, page: pagesChosen() };
}

async function keys(): Promise<WordStepsReport["keys"]> {
  using mounted = await opened();
  const { reader } = mounted;
  const log = marking(mounted);
  await choose(reader, "resume");
  const field = document.createElement("input");
  reader.root.append(field);
  press(reader, "3", { isComposing: true });
  press(reader, "3", { ctrlKey: true });
  press(reader, "3", { target: field });
  await frame();
  const ignored = [...log.marked];
  press(reader, "3");
  press(reader, "3", { repeat: true });
  await until("the mark", () => log.marked.length > 0);
  await observeFor(100, "no second mark");
  return {
    marked: log.marked,
    stripAfterMark: has(reader, "selection-strip"),
    selectionAfterMark: String(document.getSelection()),
    ignored,
  };
}

async function underlining(
  how: "key" | "menu",
  makes = true,
): Promise<AfterAction> {
  using mounted = await opened();
  const { reader, host } = mounted;
  const { underlined } = marking(mounted, { makes });
  await choose(reader, "resume");
  if (how === "key") {
    press(reader, "u");
    if (!makes)
      await until("the words again", () => wordsOf(reader) === "resume");
    press(reader, "u", { repeat: true });
  } else {
    part(reader, "selection-more").click();
    await until("the menu", () => host.menus.length > 0);
    host.choose("underline");
  }
  await observeFor(100, "no second underline");
  return {
    underlined,
    words: wordsOf(reader),
    strip: has(reader, "selection-strip"),
  };
}

async function failing(): Promise<WordStepsReport["failed"]> {
  using mounted = await opened();
  const { reader } = mounted;
  let asked = 0;
  marking(mounted, {
    mark: async () => {
      asked++;
      return null;
    },
  });
  await choose(reader, "resume");
  press(reader, "1");
  await until("the words again", () => wordsOf(reader) === "resume");
  press(reader, "1", { repeat: true });
  await frame();
  return {
    asked,
    words: wordsOf(reader),
    strip: has(reader, "selection-strip"),
  };
}

const TILES = [
  "selection-highlight",
  "selection-comment",
  "selection-copy",
  "selection-more",
  "selection-close",
];

async function inRow(): Promise<WordStepsReport["row"]> {
  using mounted = await opened("width: 380px;");
  const { reader } = mounted;
  const log = marking(mounted);
  await choose(reader, "resume");
  await until("the row", () => has(reader, "selection-row"));
  const boxes = () =>
    TILES.map((name): Box => {
      const { left, top, width, height } = part(
        reader,
        name,
      ).getBoundingClientRect();
      return [left, top, width, height];
    });
  const before = boxes();
  part(reader, "selection-highlight").click();
  await until("the colors", () => has(reader, "selection-all-colors"));
  const after = boxes();
  const radios = () => [
    ...part(reader, "selection-all-colors").querySelectorAll<HTMLElement>(
      "[role='radio']",
    ),
  ];
  const chosen = () =>
    radios().findIndex((one) => one.getAttribute("aria-checked") === "true");
  const first = COLORS[chosen()]?.value;
  const colors = radios().length;
  radios()[3]!.click();
  await until("the new color", () => log.recolored.length > 0);
  const second = COLORS[chosen()]?.value;
  part(reader, "selection-comment").click();
  await until("the comment", () => log.commented > 0);
  return {
    marked: log.marked,
    moved: TILES.filter((_, at) => before[at]!.join() !== after[at]!.join()),
    colors,
    chosen: [first, second],
    recolored: log.recolored,
    commented: log.commented,
  };
}

const checkedColor = (reader: PdfReader) =>
  COLORS[
    [
      ...part(reader, "selection-all-colors").querySelectorAll(
        "[role='radio']",
      ),
    ].findIndex((one) => one.getAttribute("aria-checked") === "true")
  ]?.value;

async function throughForms(): Promise<WordStepsReport["form"]> {
  using mounted = await opened("width: 380px;");
  const { reader, element } = mounted;
  const log = marking(mounted);
  const widen = async (width: number, name: string) => {
    element.style.width = `${width}px`;
    await until(name, () => has(reader, name));
  };
  await choose(reader, "resume");
  await until("the row of the made mark", () => has(reader, "selection-row"));
  part(reader, "selection-highlight").click();
  await until("the colors", () => has(reader, "selection-all-colors"));
  await widen(900, "selection-strip");
  const wide = partsIn(reader, "selection-strip").filter(Boolean);
  const first = checkedColor(reader);
  part(reader, "selection-all-colors")
    .querySelectorAll<HTMLElement>("[role='radio']")[3]!
    .click();
  await until("the new color", () => log.recolored.length > 0);
  await widen(380, "selection-row");
  const chosen = [first, checkedColor(reader)];
  log.end();
  await until("no colors", () => !has(reader, "selection-all-colors"));
  const off = [has(reader, "selection-row")];
  marking(mounted);
  await frame();
  off.push(has(reader, "selection-row"));
  return { wide, chosen, recolored: log.recolored, off };
}

async function atFoot(): Promise<WordStepsReport["foot"]> {
  using mounted = await opened("width: 380px;");
  const { reader, element } = mounted;
  marking(mounted);
  await within("page 2", reader.whenRendered(1));
  const words = () => endOf(reader, "Methods", { page: 1, edge: "end" });
  const top = () => part(reader, "bar").getBoundingClientRect().top;
  const { offsetHeight } = element;
  element.style.height = `${offsetHeight + words().y + 20 - top()}px`;
  await frame();
  await frame();
  await drag(endOf(reader, "Methods", { page: 1 }), words());
  await until("the row at the foot", () => has(reader, "selection-row"));
  const beside = top() - words().y < 44;
  part(reader, "selection-highlight").click();
  await until("the colors", () => has(reader, "selection-all-colors"));
  await frame();
  await frame();
  return { beside, hidden: words().y > top() };
}

async function gripAtFootLine(): Promise<WordStepsReport["grip"]> {
  // The window edge lifts the foot line of a reader that goes below it, as in the short test window of Windows.
  using mounted = await opened("height: calc(100vh + 40px);", undefined, {
    ownTextSelection: true,
    platform: { phone: false, touchScreen: true },
  });
  const { reader, element } = mounted;
  marking(mounted);
  const { container } = reader;
  await until("the foot line", () => has(reader, "foot-line"));
  const lineTop = () => part(reader, "foot-line").getBoundingClientRect().top;
  const words = endOf(reader, "Go to page three");
  // The short reader is in the window, so its foot line is at its bottom.
  const { top } = element.getBoundingClientRect();
  const { offsetHeight: foot } = part(reader, "foot-line");
  element.style.height = `${words.y - 12 - top + foot}px`;
  await frame();
  reader.textSelection.choosePage(0);
  await until("the strip", () => has(reader, "selection-strip"));
  await frame();
  await frame();
  const centerOf = (name: string) => {
    const { left, top, width, height } = reader.root
      .querySelector(`[data-end='end']${name}`)!
      .getBoundingClientRect();
    return [left + width / 2, top + height / 2] as const;
  };
  const dot = () => centerOf(" [data-zpr-part='selection-dot']");
  const takesTouch = () =>
    Boolean(
      document
        .elementFromPoint(...dot())
        ?.closest("[data-zpr-part='selection-handle']"),
    );
  const clear = centerOf("")[1] < lineTop();
  container.scrollTop = 20;
  await frame();
  const overLine = dot()[1] > lineTop() && takesTouch();
  container.scrollTop = 0;
  await frame();
  await frame();
  return { clear, overLine, wordsHidden: takesTouch() };
}

async function growsToSentence(): Promise<WordStepsReport["sentence"]> {
  using mounted = await opened("", "sandve-2013/sandve-2013.pdf");
  const { reader } = mounted;
  const { marked } = marking(mounted);
  await choose(reader, "cornerstone");
  await until("the sentence", () => has(reader, "selection-sentence"));
  const button = part(reader, "selection-sentence");
  button.focus();
  button.click();
  await until("more words", () => wordsOf(reader) !== "cornerstone");
  await frame();
  const shown = ["selection-strip", "selection-sentence"].map((name) =>
    has(reader, name),
  );
  press(reader, "3", { target: document.activeElement as HTMLElement });
  await frame();
  return [...shown, ...marked];
}

async function copiesAcrossLines(): Promise<WordStepsReport["copies"]> {
  using mounted = await opened("", "rougier-2014/rougier-2014.pdf");
  const { reader, host } = mounted;
  const from = endOf(reader, "visualiza-");
  const to = endOf(reader, "would", { edge: "end" });
  await drag(from, to);
  await until("the strip", () => has(reader, "selection-strip"));
  const at = { bubbles: true, cancelable: true };
  const line = from.node.parentElement!;
  const copyKey = () => {
    const clipboardData = new DataTransfer();
    line.dispatchEvent(new ClipboardEvent("copy", { ...at, clipboardData }));
    return clipboardData.getData("text/plain");
  };
  const copied = copyKey();
  line.dispatchEvent(
    new MouseEvent("contextmenu", {
      ...at,
      clientX: from.x,
      clientY: from.y,
      button: 2,
    }),
  );
  await until("the menu", () => host.menus.length > 0);
  host.choose("copy");
  part(reader, "selection-copy").click();
  await until("both copies", () => host.copied.length === 2);
  await select(from, from);
  await select(from, to);
  return [copied, ...host.copied, copyKey()];
}

async function opensAgain(): Promise<WordStepsReport["open"]> {
  using mounted = await opened();
  const { reader, element } = mounted;
  marking(mounted);
  await choose(reader, "resume");
  await until("the strip", () => has(reader, "selection-strip"));
  part(reader, "selection-colors").click();
  await until("the colors", () => has(reader, "selection-all-colors"));
  const count = () =>
    reader.root.querySelectorAll(
      "[data-zpr-part='selection-all-colors'] [role='radio']",
    ).length;
  const before = count();
  element.style.width = "380px";
  await until("the row of the open colors", () => has(reader, "selection-row"));
  element.style.width = "760px";
  await until("the strip again", () => has(reader, "selection-strip"));
  await frame();
  return [before, count()];
}

async function withoutMarks(): Promise<
  Pick<WordStepsReport, "blocked" | "alone">
> {
  using mounted = await opened();
  const { reader } = mounted;
  await choose(reader, "resume");
  const alone = partsIn(reader, "selection-strip");
  reader.contribute("selection", {
    marks: {
      kind: "blocked",
      reason: "This library is read-only.",
      action: { name: "Help", run: () => {} },
    },
    actions: [],
  });
  await until("the reason", () => has(reader, "selection-reason"));
  return { alone, blocked: partsIn(reader, "selection-strip") };
}

export async function run(): Promise<WordStepsReport> {
  installStyles();
  const errors: unknown[] = [];
  window.addEventListener("unhandledrejection", ({ reason }) =>
    errors.push(reason),
  );
  return {
    drag: await dragging(),
    keyboard: await byKeyboard(),
    ...(await pages()),
    keys: await keys(),
    underlines: {
      key: await underlining("key"),
      menu: await underlining("menu"),
      refused: await underlining("key", false),
    },
    failed: await failing(),
    row: await inRow(),
    form: await throughForms(),
    foot: await atFoot(),
    grip: await gripAtFootLine(),
    open: await opensAgain(),
    sentence: await growsToSentence(),
    copies: await copiesAcrossLines(),
    ...(await withoutMarks()),
    reports: errors.length,
  };
}
