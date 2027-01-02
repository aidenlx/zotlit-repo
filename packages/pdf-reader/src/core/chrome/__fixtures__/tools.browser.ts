import type { ContentNode } from "#/core/extensions/contribution.ts";
import type { Edge } from "#/core/shell/edge.ts";
import type { Mounted } from "#test/reader.ts";

import { NAME_STAYS_MS } from "#/core/chrome/tool-words.tsx";
import { namedTool } from "#test/contributions.ts";
import { testHost } from "#test/host.ts";
import {
  effectsRun,
  fixtureSource,
  installStyles,
  mountFixture,
  observeFor,
  pagesOf,
  part,
  press,
  testEngine,
  until,
  within,
} from "#test/reader.ts";

interface Words {
  readonly kind: string | undefined;
  readonly text: string | null;
}

interface PlacedBar {
  readonly stored: unknown;
  readonly insetPx: Readonly<Record<Edge, number>>;
}

export interface ToolsReport {
  readonly heldTool: {
    readonly whileHeld: Words | null;
    readonly afterLift: Words | null;
    readonly inHand: string | undefined;
  };
  readonly placed: Readonly<Record<"byArrow" | "byMenu" | "byDrop", PlacedBar>>;
  readonly passageLine: {
    readonly overBarPx: number;
    readonly overLowerEdgePx: Readonly<
      Record<"barAtBottom" | "barAway", number>
    >;
  };
  readonly keys: {
    readonly reachedByArrowRight: readonly (string | undefined)[];
    readonly tabStops: number;
    readonly arrowsHeardOutside: readonly string[];
    readonly held: readonly string[];
    readonly reasons: readonly (string | undefined)[];
  };
  readonly pressOnAnnotation: {
    readonly cardWhenTaken: boolean;
    readonly cardWhenLeft: boolean;
  };
  readonly focusAfterDone: string | undefined;
  readonly pressInScrolledNote: {
    readonly focusInReader: boolean;
    readonly noteMovedPx: number;
  };
  readonly row: {
    readonly focusAfterTools: string | undefined;
    readonly lastToolWholeAtFirst: boolean;
    readonly lastToolWholeWhenTaken: boolean;
    readonly doneStays: boolean;
    readonly nameIsOverTool: Readonly<
      Record<"afterSlide" | "openedSlid" | "openedWhole", boolean>
    >;
  };
  readonly panel: {
    readonly afterFirstPress: boolean;
    readonly name: string | null | undefined;
    readonly hasFocus: boolean;
    readonly overBarPx: number;
    readonly mounts: number;
    readonly mountsAfterNewColor: number;
    readonly afterPressOnPaper: PanelState;
    readonly afterToolWithNoOptions: PanelState;
    readonly afterClose: PanelState;
  };
  readonly panelInBar: {
    readonly overRowPx: number;
    readonly hasFocus: boolean;
    readonly afterClose: PanelState;
    readonly focusAfterClose: string | undefined;
    readonly paperHasFocusAfterPressOnIt: boolean;
  };
  readonly reports: number;
}

interface PanelState {
  readonly isOpen: boolean;
  readonly inHand: string | undefined;
}

const NAMES = ["one", "two", "three", "four", "five", "six", "seven"];
const BLOCKED = "This library is read-only.";

function contributeTools({ reader }: Mounted, held: string[]): void {
  reader.contribute(
    "tools",
    NAMES.map((name) =>
      namedTool(name, {
        blocked: name === "three" ? BLOCKED : null,
        held: (inHand) => {
          held.push(`${name} ${inHand ? "taken" : "put down"}`);
        },
      }),
    ),
  );
}

const toolIn = ({ reader }: Mounted, id: string) =>
  reader.root.querySelector<HTMLElement>(`[data-tool="${id}"]`)!;

const focused = () => document.activeElement as HTMLElement;

function key(name: string): void {
  const event = { key: name, bubbles: true, cancelable: true };
  focused().dispatchEvent(new KeyboardEvent("keydown", event));
  focused().dispatchEvent(new KeyboardEvent("keyup", event));
}

async function toolsButton({ reader }: Mounted): Promise<HTMLElement> {
  await within("open", reader.whenReady());
  const button = () =>
    reader.root.querySelector<HTMLElement>("[data-zpr-part='tools']");
  await until("the Tools button", () => button() !== null);
  return button()!;
}

async function openTools(mounted: Mounted): Promise<void> {
  (await toolsButton(mounted)).click();
  await until("the tools", () => toolIn(mounted, "one") !== null);
}

async function withKeys(mounted: Mounted): Promise<ToolsReport["keys"]> {
  const held: string[] = [];
  contributeTools(mounted, held);
  await openTools(mounted);
  const { reader } = mounted;
  const buttons = [
    ...reader.root.querySelectorAll<HTMLElement>("[role='toolbar'] button"),
  ];
  const tabStops = buttons.filter(({ tabIndex }) => tabIndex === 0).length;
  toolIn(mounted, "one").focus();
  const arrowsHeardOutside: string[] = [];
  mounted.element.addEventListener("keydown", (event) =>
    arrowsHeardOutside.push(event.key),
  );
  const reachedByArrowRight: (string | undefined)[] = [];
  for (const _ of NAMES) {
    const before = focused();
    key("ArrowRight");
    await until("the next button", () => focused() !== before);
    reachedByArrowRight.push(
      focused().dataset.tool ?? focused().dataset.zprPart,
    );
  }
  const acrossTheBar = "ArrowDown";
  key(acrossTheBar);
  const reasons: (string | undefined)[] = [];
  for (const _ of ["first press", "second press"]) {
    const blocked = toolIn(mounted, "three");
    for (const type of ["pointerdown", "pointerup", "click"])
      pointer(type, blocked, { detail: 1 });
    await effectsRun();
    reasons.push(
      reader.root.querySelector<HTMLElement>(
        "[data-zpr-part='tool-words'][data-kind='reason']",
      )?.textContent,
    );
  }
  toolIn(mounted, "two").click();
  await until("the second tool", () => held.length === 3);
  return {
    reachedByArrowRight,
    tabStops,
    arrowsHeardOutside,
    held: [...held],
    reasons,
  };
}

async function onAnnotation({
  reader,
}: Mounted): Promise<ToolsReport["pressOnAnnotation"]> {
  await reader.navigate({ pageIndex: 1 });
  await within("page 2", reader.whenRendered(1));
  await within("settled", reader.settled());
  const card = () =>
    reader.root.querySelector("[data-zpr-part='annotation-popup']") !== null;
  const takes = new AbortController();
  reader.container.addEventListener(
    "pointerdown",
    (event) => event.preventDefault(),
    takes,
  );
  press(reader, 1);
  await observeFor(300, "a card that a press of a tool must not open");
  const cardWhenTaken = card();
  takes.abort();
  press(reader, 1);
  await until("the card", card);
  return { cardWhenTaken, cardWhenLeft: card() };
}

function deferToolNameExpiry(): void {
  const setTimer = window.setTimeout.bind(window);
  Object.assign(window, {
    setTimeout: (run: () => void, milliseconds: number) =>
      setTimer(run, milliseconds === NAME_STAYS_MS ? 2 ** 30 : milliseconds),
  });
}

function isNameOver({ reader }: Mounted, tool: HTMLElement): boolean {
  const name = part(reader, "tool-words").getBoundingClientRect();
  const { left, width } = tool.getBoundingClientRect();
  const middle = left + width / 2;
  return name.left <= middle && middle <= name.right;
}

async function openedName(mounted: Mounted, id: string): Promise<boolean> {
  part(mounted.reader, "tools-done").click();
  await until("the row to go", () => toolIn(mounted, id) === null);
  await openTools(mounted);
  await effectsRun();
  return isNameOver(mounted, toolIn(mounted, id));
}

async function inRow(mounted: Mounted): Promise<ToolsReport["row"]> {
  contributeTools(mounted, []);
  (await toolsButton(mounted)).focus();
  await openTools(mounted);
  await until("the focus", () => focused().dataset.tool !== undefined);
  const focusAfterTools = focused().dataset.tool;
  const last = toolIn(mounted, "seven");
  const lane = last.parentElement!;
  const isWhole = () => {
    const tool = last.getBoundingClientRect();
    const room = lane.getBoundingClientRect();
    return tool.left >= room.left - 1 && tool.right <= room.right + 1;
  };
  const done = part(mounted.reader, "tools-done");
  const { left } = done.getBoundingClientRect();
  const lastToolWholeAtFirst = isWhole();
  last.click();
  await until("the last tool in sight", isWhole);
  await atRest(last);
  await effectsRun();
  const lastToolWholeWhenTaken = isWhole();
  const doneStays = done.getBoundingClientRect().left === left;
  const afterSlide = isNameOver(mounted, last);
  const openedSlid = await openedName(mounted, "seven");
  mounted.element.style.width = "667px";
  const openedWhole = await openedName(mounted, "seven");
  return {
    focusAfterTools,
    lastToolWholeAtFirst,
    lastToolWholeWhenTaken,
    doneStays,
    nameIsOverTool: { afterSlide, openedSlid, openedWhole },
  };
}

function pointer(type: string, on: Element, init: PointerEventInit): void {
  on.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      isPrimary: true,
      pointerId: 1,
      ...init,
    }),
  );
}

async function withHeldTool(
  mounted: Mounted,
): Promise<ToolsReport["heldTool"]> {
  const { root } = mounted.reader;
  const words = (): Words | null => {
    const box = root.querySelector<HTMLElement>("[data-zpr-part='tool-words']");
    return box && { kind: box.dataset.kind, text: box.textContent };
  };
  const tool = toolIn(mounted, "four");
  pointer("pointerdown", tool, { pointerType: "touch" });
  await observeFor(500, "a finger that rests on a tool");
  const whileHeld = words();
  pointer("pointerup", tool, { pointerType: "touch" });
  pointer("click", tool, { pointerType: "touch", detail: 1 });
  await effectsRun();
  return {
    whileHeld,
    afterLift: words(),
    inHand: root.querySelector<HTMLElement>("[data-tool][aria-pressed='true']")
      ?.dataset.tool,
  };
}

function inScrolledNote({
  reader,
  element,
}: Mounted): ToolsReport["pressInScrolledNote"] {
  const restOfNote = document.createElement("div");
  restOfNote.style.height = "3000px";
  element.after(restOfNote);
  window.scrollTo(0, 200);
  focused().blur();
  const before = window.scrollY;
  pointer("mousedown", part(reader, "tools"), {});
  const report = {
    focusInReader: document.activeElement === pagesOf(reader),
    noteMovedPx: window.scrollY - before,
  };
  restOfNote.remove();
  return report;
}

async function atRest(element: Element): Promise<DOMRect> {
  let last = element.getBoundingClientRect();
  let still = 0;
  await until("the element at rest", () => {
    const now = element.getBoundingClientRect();
    const isStill =
      now.left === last.left &&
      now.top === last.top &&
      now.height === last.height &&
      element.getAnimations().length === 0;
    still = isStill ? still + 1 : 0;
    last = now;
    return still > 3;
  });
  return last;
}

async function placedBar({ reader, host }: Mounted): Promise<PlacedBar> {
  const bar = part(reader, "tool-bar");
  const pane = bar.parentElement!.getBoundingClientRect();
  const { left, top, right, bottom } = await atRest(bar);
  return {
    stored: host.storage.get("tool-bar"),
    insetPx: {
      top: top - pane.top,
      bottom: pane.bottom - bottom,
      left: left - pane.left,
      right: pane.right - right,
    },
  };
}

async function movedBar(mounted: Mounted): Promise<ToolsReport["placed"]> {
  const { reader, host } = mounted;
  const grip = () => part(reader, "tool-grip");
  grip().focus();
  key("ArrowLeft");
  const byArrow = await placedBar(mounted);
  grip().click();
  host.choose("top");
  const byMenu = await placedBar(mounted);
  const pane = part(reader, "tool-bar").parentElement!.getBoundingClientRect();
  const mouse = { pointerType: "mouse", button: 0 };
  const lowerLeft = { clientX: pane.left + 20, clientY: pane.bottom - 40 };
  const from = grip().getBoundingClientRect();
  pointer("pointerdown", grip(), {
    ...mouse,
    clientX: from.left + 4,
    clientY: from.top + 4,
  });
  pointer("pointermove", grip(), { ...mouse, ...lowerLeft });
  pointer("pointerup", grip(), { ...mouse, ...lowerLeft });
  return { byArrow, byMenu, byDrop: await placedBar(mounted) };
}

async function withPassageLine(
  mounted: Mounted,
): Promise<ToolsReport["passageLine"]> {
  const { reader, host } = mounted;
  const line = () => part(reader, "passage-bar").getBoundingClientRect();
  const overLowerEdge = () =>
    part(reader, "viewport").getBoundingClientRect().bottom - line().bottom;
  const bar = await atRest(part(reader, "tool-bar"));
  const overBarPx = bar.top - line().bottom;
  const barAtBottom = overLowerEdge();
  part(reader, "tool-grip").click();
  host.choose("top");
  await atRest(part(reader, "tool-bar"));
  return {
    overBarPx,
    overLowerEdgePx: { barAtBottom, barAway: overLowerEdge() },
  };
}

function contributePens({ reader }: Mounted) {
  let mounts = 0;
  const options: ContentNode = {
    mount: (container) => {
      mounts++;
      container.textContent = "Options of the pen";
      return { unmount: () => {}, save: null };
    },
  };
  const tools = (color: string) => [
    namedTool("pen", { blocked: null, held: () => {}, options, color }),
    namedTool("plain", { blocked: null, held: () => {} }),
  ];
  const own = reader.contribute("tools", tools("#ff6666"));
  return {
    mounts: () => mounts,
    recolor: () => own.replace(tools("#2ea8e5")),
  };
}

const toolPanel = () =>
  document.querySelector<HTMLElement>("[data-zpr-part='tool-panel']");

const panelState = ({ reader }: Mounted): PanelState => ({
  isOpen: toolPanel() !== null,
  inHand: reader.root.querySelector<HTMLElement>(
    "[data-tool][aria-pressed='true']",
  )?.dataset.tool,
});

async function openPanelOfPen(mounted: Mounted): Promise<HTMLElement> {
  toolIn(mounted, "pen").click();
  await until("the panel", () => toolPanel() !== null);
  await effectsRun();
  return toolPanel()!;
}

const holdsFocus = (panel: HTMLElement) =>
  panel === focused() || panel.parentElement === focused();

function pressPaper(reader: Mounted["reader"]): void {
  for (const type of ["pointerdown", "pointerup"])
    pointer(type, pagesOf(reader), { pointerType: "mouse" });
}

const pressClose = (panel: HTMLElement) =>
  panel.querySelector<HTMLElement>("[data-zpr-part='panel-close']")!.click();

async function withPanel(mounted: Mounted): Promise<ToolsReport["panel"]> {
  const { reader } = mounted;
  const pens = contributePens(mounted);
  (await toolsButton(mounted)).click();
  await until("the tools", () => toolIn(mounted, "pen") !== null);
  const afterFirstPress = toolPanel() !== null;
  const panel = await openPanelOfPen(mounted);
  const bar = part(reader, "tool-bar").getBoundingClientRect();
  const opened = {
    afterFirstPress,
    name: document.getElementById(panel.getAttribute("aria-labelledby")!)
      ?.textContent,
    hasFocus: holdsFocus(panel),
    overBarPx: bar.top - panel.getBoundingClientRect().bottom,
    mounts: pens.mounts(),
  };
  pens.recolor();
  await effectsRun();
  const mountsAfterNewColor = pens.mounts();
  pressPaper(reader);
  await effectsRun();
  const afterPressOnPaper = panelState(mounted);
  await openPanelOfPen(mounted);
  toolIn(mounted, "plain").click();
  await effectsRun();
  const afterToolWithNoOptions = panelState(mounted);
  toolIn(mounted, "pen").click();
  await effectsRun();
  pressClose(await openPanelOfPen(mounted));
  await effectsRun();
  return {
    ...opened,
    mountsAfterNewColor,
    afterPressOnPaper,
    afterToolWithNoOptions,
    afterClose: panelState(mounted),
  };
}

async function withPanelInBar(
  mounted: Mounted,
): Promise<ToolsReport["panelInBar"]> {
  contributePens(mounted);
  (await toolsButton(mounted)).click();
  await until("the tools", () => toolIn(mounted, "pen") !== null);
  const panel = await openPanelOfPen(mounted);
  const row = part(mounted.reader, "tool-row").getBoundingClientRect();
  const opened = {
    overRowPx: row.top - panel.getBoundingClientRect().bottom,
    hasFocus: holdsFocus(panel),
  };
  pressClose(panel);
  await until("the panel to go", () => toolPanel() === null);
  await effectsRun();
  const closed = {
    afterClose: panelState(mounted),
    focusAfterClose: focused().dataset.tool,
  };
  await openPanelOfPen(mounted);
  pressPaper(mounted.reader);
  await until("the panel to go", () => toolPanel() === null);
  return {
    ...opened,
    ...closed,
    paperHasFocusAfterPressOnIt: focused() === pagesOf(mounted.reader),
  };
}

export async function run(): Promise<ToolsReport> {
  installStyles();
  deferToolNameExpiry();
  using engine = testEngine();
  const source = fixtureSource("pdf-reader/chrome.pdf");

  const wide = mountFixture(engine, { source });
  const keys = await withKeys(wide);
  const pressOnAnnotation = await onAnnotation(wide);
  await openTools(wide);
  part(wide.reader, "tools-done").focus();
  part(wide.reader, "tools-done").click();
  await until("the bar to go", () => toolIn(wide, "one") === null);
  await until("the focus", () => focused() !== document.body);
  const focusAfterDone = focused().dataset.zprPart;
  const pressInScrolledNote = inScrolledNote(wide);
  wide[Symbol.dispose]();

  const linked = mountFixture(engine, {
    source,
    subpath: "#page=1&exact=Words+that+the+page+does+not+have",
  });
  contributeTools(linked, []);
  await openTools(linked);
  const passageLine = await withPassageLine(linked);
  const heldTool = await withHeldTool(linked);
  const placed = await movedBar(linked);
  linked[Symbol.dispose]();

  const penned = mountFixture(engine, { source });
  const panel = await withPanel(penned);
  penned[Symbol.dispose]();

  const mountPhone = () => {
    const mounted = mountFixture(engine, {
      source,
      host: Object.assign(testHost(), {
        platform: { phone: true, touchScreen: true },
      }),
    });
    mounted.element.style.width = "320px";
    return mounted;
  };
  const pennedPhone = mountPhone();
  const panelInBar = await withPanelInBar(pennedPhone);
  pennedPhone[Symbol.dispose]();

  using phone = mountPhone();
  const row = await inRow(phone);
  return {
    heldTool,
    placed,
    passageLine,
    keys,
    pressOnAnnotation,
    focusAfterDone,
    pressInScrolledNote,
    row,
    panel,
    panelInBar,
    reports: [wide, linked, penned, pennedPhone, phone].flatMap(({ host }) => host.reports).length,
  };
}
