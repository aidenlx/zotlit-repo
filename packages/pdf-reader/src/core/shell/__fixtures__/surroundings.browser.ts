import type { LowerEdge, Observable, PdfReader } from "#/core/index.ts";

import { TOUCH_ECHO_MS } from "#/core/shell/input-kind.ts";
import { cell } from "#test/contributions.ts";
import { testHost } from "#test/host.ts";
import { bytesSource, linesPdf } from "#test/pdf.ts";
import {
  fixtureSource,
  frame,
  installStyles,
  mountFixture,
  nextEvent,
  observeFor,
  part,
  testEngine,
  until,
  within,
} from "#test/reader.ts";

interface Seen {
  readonly form: string | undefined;
  readonly coveredPx: number;
}

export interface SurroundingsReport {
  readonly wide: Seen;
  readonly narrow: Seen;
  readonly inAnotherPlace: Seen;
  readonly phone: Seen;
  readonly onItsSide: Seen;
  readonly withKeyboard: Seen;
  readonly searchClearsKeyboard: boolean;
  readonly match: {
    readonly top: number;
    readonly bottom: number;
    readonly paneTop: number;
    readonly visibleBottom: number;
  };
  readonly paneJustEndsAboveKeyboard: Seen;
  readonly withKeyboardButton: Seen;
  readonly embed: Seen;
  readonly scrollbar: number;
  readonly canvas: number;
  readonly enlarged: ReturnType<PdfReader["paperInView"]>;
  readonly clipped: number;
  readonly input: {
    readonly finger: string | undefined;
    readonly mouseAtOnce: string | undefined;
    readonly mouseLater: string | undefined;
  };
  readonly rootSaysTouch: {
    readonly desktop: boolean;
    readonly phone: boolean;
  };
  /** Of a link that lands on a passage: whether the reader marks it and speaks of it. */
  readonly link: {
    readonly behindAnotherTab: Landed;
    readonly inFront: Landed;
  };
}

interface Landed {
  readonly marked: boolean;
  readonly said: boolean;
}

const MOVED_PASSAGE =
  "#page=2&exact=fox+and+the+Fox&prefix=The+&suffix=.+foxes";

export async function run(): Promise<SurroundingsReport> {
  installStyles();
  using engine = testEngine();
  const edge = cell<LowerEdge>({ covered: 0, keyboard: 0 });
  const lowerEdge: Observable<LowerEdge> = edge;
  let pane: DOMRect | undefined;
  const mount = (options: {
    readonly phone?: boolean;
    readonly kind?: "embed" | "canvas";
  }) =>
    mountFixture(engine, {
      source: options.phone
        ? bytesSource("search.pdf", linesPdf([[{ text: "Needle", size: 12 }]]))
        : fixtureSource("pdf-reader/chrome.pdf"),
      kind: options.kind ?? "view",
      host: {
        ...testHost(),
        paneRect: () => pane,
        platform: {
          phone: options.phone === true,
          touchScreen: options.phone === true,
        },
        lowerEdge,
      },
    });
  const seen = (reader: PdfReader): Seen => {
    const paper = reader.paperInView();
    return {
      form: reader.root.dataset.zprForm,
      coveredPx: reader.container.getBoundingClientRect().bottom - paper.bottom,
    };
  };
  const seenIn =
    ({ reader, element }: ReturnType<typeof mount>) =>
    async (css: string): Promise<Seen> => {
      element.style.cssText = `position: fixed; ${css}`;
      await frame();
      await frame();
      return seen(reader);
    };
  const press = (
    target: HTMLElement,
    type: string,
    init: PointerEventInit,
  ): void => {
    target.dispatchEvent(new PointerEvent(type, { bubbles: true, ...init }));
  };

  using desktop = mount({});
  await within("ready", desktop.reader.whenReady());
  const inPane = seenIn(desktop);
  edge.set({ covered: 30, keyboard: 0 });
  const wide = await inPane("inset: 0;");
  const narrow = await inPane("inset: 0 auto 0 0; width: 499px;");
  const inAnotherPlace = await inPane("inset: 0 0 200px;");
  const { container, root } = desktop.reader;
  press(container, "pointerdown", { pointerType: "touch", buttons: 1 });
  const finger = root.dataset.zprInput;
  const moveMouse = () => {
    for (const clientX of [400, 300])
      press(container, "pointermove", { pointerType: "mouse", clientX });
    return root.dataset.zprInput;
  };
  const mouseAtOnce = moveMouse();
  await observeFor(
    TOUCH_ECHO_MS + 50,
    "a mouse event this soon after a touch is its echo",
  );
  const mouseLater = moveMouse();

  const landed = (): Landed => ({
    marked: root.querySelector("[data-zpr-highlight]") !== null,
    said: root.querySelector('[data-zpr-part="passage-bar"]') !== null,
  });
  desktop.element.style.display = "none";
  await frame();
  await frame();
  await within("navigated", desktop.reader.navigate(MOVED_PASSAGE));
  await within("settled", desktop.reader.settled());
  const behindAnotherTab = landed();
  const atPassage = nextEvent(
    desktop.reader,
    "page-change",
    ({ pageIndex }) => pageIndex === 0,
  );
  desktop.element.style.display = "";
  await within("in front at the passage", atPassage);
  await within("settled in front", desktop.reader.settled());
  const inFront = landed();

  using phone = mount({ phone: true });
  const onPhone = seenIn(phone);
  using embed = mount({ kind: "embed" });
  const hasTouch = ({ reader }: ReturnType<typeof mount>) =>
    "zprTouch" in reader.root.dataset;
  const onPhoneUpright = await onPhone("inset: 0 auto 0 0; width: 390px;");
  const onItsSide = await onPhone("inset: auto 0 0; height: 300px;");
  edge.set({ covered: 280, keyboard: 280 });
  const withKeyboard = await onPhone("inset: 0 auto 0 0; width: 390px;");
  phone.element.style.bottom = "280px";
  const paneJustEndsAboveKeyboard = seen(phone.reader);
  phone.element.style.setProperty("--zotlit-keyboard-button-height", "52px");
  const withKeyboardButton = seen(phone.reader);
  await onPhone("inset: 0 auto 0 0; width: 390px;");
  await within("phone ready", phone.reader.whenReady());
  phone.reader.root.style.setProperty("--zpr-spacing", "4.375px");
  part(phone.reader, "search").click();
  await frame();
  const keyboardTop = innerHeight - edge.get().covered;
  const controls = ["search-field", "search-options", "search-close"];
  const searchClearsKeyboard = controls.every(
    (name) => part(phone.reader, name).getBoundingClientRect().bottom <= keyboardTop,
  );
  const reader = phone.reader;
  phone.element.style.setProperty("--zotlit-keyboard-button-height", "52px");
  reader.set({ zoom: 2, find: { query: "Needle" } });
  await until(
    "drawn match",
    () => reader.container.querySelector(".textLayer .highlight") !== null,
  );
  await within("settled search", reader.settled());
  phone.element.style.bottom = "280px";
  reader.command("find-next");
  await within("settled match", reader.settled());
  const { top, bottom } = reader.container
    .querySelector(".highlight.selected")!
    .getBoundingClientRect();
  const match = {
    top,
    bottom,
    paneTop: reader.container.getBoundingClientRect().top,
    visibleBottom: Math.min(
      keyboardTop,
      part(reader, "bar").getBoundingClientRect().top,
    ),
  };
  edge.set({ covered: 30, keyboard: 0 });
  const inEmbed = seenIn(embed);
  const full = await inEmbed("inset: 0;");
  const style = document.createElement("style");
  style.textContent = '[data-zpr-part="scroller"]::-webkit-scrollbar { width: 20px; }';
  embed.element.append(style);
  embed.reader.container.style.overflowY = "scroll";
  const box = "left: 10px; top: 0; width: 400px; height: 400px;";
  await inEmbed(box);
  const scrollbar = embed.reader.paperInView().right;
  using card = mount({ kind: "canvas" });
  card.reader.container.style.overflowY = "scroll";
  await seenIn(card)(`${box} transform-origin: top left; transform: scale(0.5);`);
  const canvas = card.reader.paperInView().right;
  pane = new DOMRect(60, 40, 340, 420);
  await seenIn(card)(`${box} transform-origin: top left; transform: scale(1.5);`);
  const enlarged = card.reader.paperInView();
  pane = undefined;
  await inEmbed("inset: 0 0 -100px;");
  const clipped = embed.reader.paperInView().bottom;
  return {
    wide,
    narrow,
    inAnotherPlace,
    phone: onPhoneUpright,
    onItsSide,
    withKeyboard,
    searchClearsKeyboard,
    match,
    paneJustEndsAboveKeyboard,
    withKeyboardButton,
    embed: full,
    scrollbar,
    canvas,
    enlarged,
    clipped: innerHeight - clipped,
    input: { finger, mouseAtOnce, mouseLater },
    rootSaysTouch: { desktop: hasTouch(desktop), phone: hasTouch(phone) },
    link: { behindAnotherTab, inFront },
  };
}
