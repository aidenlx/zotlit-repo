import type { LowerEdge, Observable } from "#/core/index.ts";

import { cell } from "#test/contributions.ts";
import { testHost } from "#test/host.ts";
import {
  fixtureSource,
  frame,
  installStyles,
  mountFixture,
  testEngine,
  until,
  within,
} from "#test/reader.ts";

interface Seen {
  readonly form: string | undefined;
  readonly lowerRoomPx: number;
}

export interface SurroundingsReport {
  readonly wide: Seen;
  readonly narrow: Seen;
  readonly inAnotherPlace: Seen;
  readonly phone: Seen;
  readonly onItsSide: Seen;
  readonly embed: Seen;
  readonly input: {
    readonly finger: string | undefined;
    readonly mouseAtOnce: string | undefined;
  };
  /** Whether the root says that the device has a touch screen. */
  readonly touch: { readonly desktop: boolean; readonly phone: boolean };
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
  const mount = (options: {
    readonly phone?: boolean;
    readonly kind?: "embed";
  }) =>
    mountFixture(engine, {
      source: fixtureSource("pdf-reader/chrome.pdf"),
      kind: options.kind ?? "view",
      host: {
        ...testHost(),
        platform: {
          phone: options.phone === true,
          touchScreen: options.phone === true,
        },
        lowerEdge,
      },
    });
  const seenIn =
    ({ reader, element }: ReturnType<typeof mount>) =>
    async (css: string): Promise<Seen> => {
      element.style.cssText = `position: fixed; ${css}`;
      await frame();
      await frame();
      return {
        form: reader.root.dataset.zprForm,
        lowerRoomPx: Number.parseFloat(
          getComputedStyle(reader.container).paddingBottom,
        ),
      };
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
  await until("the mouse", () => moveMouse() === "mouse");

  const landed = (): Landed => ({
    marked: root.querySelector("[data-zpr-highlight]") !== null,
    said: root.querySelector('[data-zpr-part="passage-bar"]') !== null,
  });
  desktop.element.style.display = "none";
  await until("behind another tab", () => root.clientWidth === 0);
  await frame();
  await frame();
  await within("navigated", desktop.reader.navigate(MOVED_PASSAGE));
  await within("settled", desktop.reader.settled());
  const behindAnotherTab = landed();
  desktop.element.style.display = "";
  await until("in front", () => landed().said);
  await within("settled in front", desktop.reader.settled());
  const inFront = landed();

  using phone = mount({ phone: true });
  const onPhone = seenIn(phone);
  using embed = mount({ kind: "embed" });
  const hasTouch = ({ reader }: ReturnType<typeof mount>) =>
    "zprTouch" in reader.root.dataset;
  return {
    wide,
    narrow,
    inAnotherPlace,
    phone: await onPhone("inset: 0 auto 0 0; width: 390px;"),
    onItsSide: await onPhone("inset: auto 0 0; height: 300px;"),
    embed: await seenIn(embed)("inset: 0;"),
    input: { finger, mouseAtOnce },
    touch: { desktop: hasTouch(desktop), phone: hasTouch(phone) },
    link: { behindAnotherTab, inFront },
  };
}
