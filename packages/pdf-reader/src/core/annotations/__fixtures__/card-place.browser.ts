import type { LowerEdge } from "#/core/index.ts";
import type { TestWindow } from "#test/reader.ts";

import { cell } from "#test/contributions.ts";
import { testHost } from "#test/host.ts";
import { bytesSource, pagesPdf } from "#test/pdf.ts";
import {
  frame,
  installStyles,
  mountFixture,
  scrollHandled,
  testEngine,
  until,
  within,
} from "#test/reader.ts";

interface Place {
  readonly crossedEdges: readonly string[];
  readonly coversMark: boolean;
  readonly closeIsOnTop: boolean;
}

export interface CardPlaceReport {
  readonly places: Readonly<Record<string, Place>>;
  readonly longComment: { readonly scrolls: boolean };
  readonly followsScrolledAwayMark: boolean;
  readonly close: {
    readonly byMouse: {
      readonly closed: boolean;
      readonly markHasFocus: boolean;
    };
    readonly byKey: { readonly closed: boolean; readonly focusedAfter: string };
  };
}

const MARKS = {
  left: [12, 700, 60, 716],
  right: [552, 660, 600, 676],
  long: [72, 620, 200, 636],
  last: [72, 20, 200, 36],
} as const;

const CLEAR_OF_SCROLLBAR = 16;

type Mark = keyof typeof MARKS;

const highlight = (name: Mark): string => {
  const [x1, y1, x2, y2] = MARKS[name];
  const contents = name === "long" ? "A long comment. ".repeat(200) : name;
  return `<< /Type /Annot /Subtype /Highlight /Rect [${x1} ${y1} ${x2} ${y2}] /QuadPoints [${x1} ${y2} ${x2} ${y2} ${x1} ${y1} ${x2} ${y1}] /C [1 1 0] /T (Reader) /Contents (${contents}) >>`;
};

const PDF = pagesPdf(1, {
  0: (Object.keys(MARKS) as Mark[]).map(highlight).join(" "),
});

export async function run(
  { pressKey }: TestWindow,
): Promise<CardPlaceReport> {
  installStyles();
  using engine = testEngine();
  const places: Record<string, Place> = {};

  const open = async (options: {
    readonly css: string;
    readonly kind?: "embed";
    readonly phone?: boolean;
  }) => {
    const { css, kind = "view", phone = false } = options;
    const edge = cell<LowerEdge>({ covered: 0, keyboard: 0 });
    const mounted = mountFixture(engine, {
      source: bytesSource("marks.pdf", PDF),
      kind,
      host: {
        ...testHost(),
        platform: { phone, touchScreen: phone },
        lowerEdge: edge,
      },
    });
    const { reader, element } = mounted;
    element.style.cssText = `position: fixed; ${css}`;
    await within("ready", reader.whenReady());
    await within("settled", reader.settled());
    const page = () => reader.pageAt(0)!;
    await until(
      "the annotations",
      () =>
        page().div.querySelectorAll(".highlightAnnotation").length === 4,
    );
    const markBox = (name: Mark): DOMRect => {
      const { div, viewport } = page();
      const box = div.getBoundingClientRect();
      const [x1, y1, x2, y2] = MARKS[name];
      const scale = box.width / div.offsetWidth;
      const [ax = 0, ay = 0] = viewport.convertToViewportPoint(
        x1,
        y2,
      ) as number[];
      const [bx = 0, by = 0] = viewport.convertToViewportPoint(
        x2,
        y1,
      ) as number[];
      return new DOMRect(
        box.left + (div.clientLeft + ax) * scale,
        box.top + (div.clientTop + ay) * scale,
        (bx - ax) * scale,
        (by - ay) * scale,
      );
    };
    const card = () =>
      reader.root.querySelector<HTMLElement>(
        "[data-zpr-part='annotation-popup']",
      );
    const closeButton = () =>
      card()?.querySelector<HTMLElement>("[data-zpr-part='annotation-close']");
    const bringInSight = (name: Mark) => {
      const { container } = reader;
      const pane = container.getBoundingClientRect();
      const mark = markBox(name);
      const { paddingBottom } = getComputedStyle(container);
      const room = {
        right: container.clientWidth - CLEAR_OF_SCROLLBAR,
        bottom:
          container.clientHeight -
          Number.parseFloat(paddingBottom) -
          CLEAR_OF_SCROLLBAR,
      };
      container.scrollBy(
        Math.min(0, mark.left - pane.left) +
          Math.max(0, mark.right - pane.left - room.right),
        Math.min(0, mark.top - pane.top) +
          Math.max(0, mark.bottom - pane.top - room.bottom),
      );
    };
    const press = async (name: Mark) => {
      if (card()) reader.command("escape");
      bringInSight(name);
      const { left, right, top, bottom } = markBox(name);
      const pointer = {
        bubbles: true,
        button: 0,
        pointerType: phone ? "touch" : "mouse",
        clientX: (left + right) / 2,
        clientY: (top + bottom) / 2,
      };
      const target = document.elementFromPoint(
        pointer.clientX,
        pointer.clientY,
      )!;
      target.dispatchEvent(new PointerEvent("pointerdown", pointer));
      target.dispatchEvent(new PointerEvent("pointerup", pointer));
      await until("the card", () => card() !== null);
    };
    const look = (label: string, name: Mark) => {
      const pane = reader.root.getBoundingClientRect();
      const { covered } = edge.get();
      const bar = reader.root
        .querySelector("[data-zpr-part='bar']")
        ?.getBoundingClientRect();
      const box = card()!.getBoundingClientRect();
      const mark = markBox(name);
      const lower = Math.min(
        pane.bottom,
        bar?.top ?? Infinity,
        innerHeight - covered,
      );
      const close = closeButton()?.getBoundingClientRect();
      places[label] = {
        crossedEdges: [
          box.left < pane.left && "left",
          box.right > pane.right && "right",
          box.top < pane.top && "top",
          box.bottom > lower && "bottom",
        ].filter((side) => side !== false),
        coversMark:
          box.left < mark.right &&
          box.right > mark.left &&
          box.top < mark.bottom &&
          box.bottom > mark.top,
        closeIsOnTop:
          close !== undefined &&
          closeButton()!.contains(
            document.elementFromPoint(
              (close.left + close.right) / 2,
              (close.top + close.bottom) / 2,
            ),
          ),
      };
    };
    return {
      reader,
      element,
      edge,
      card,
      closeButton,
      press,
      look,
      [Symbol.dispose]: () => mounted[Symbol.dispose](),
    };
  };

  const NARROW = "left: 300px; top: 20px; width: 251px; height: 400px;";
  let scrolls: boolean;
  let followsScrolledAwayMark: boolean;
  {
    using pane = await open({ css: NARROW });
    await pane.press("left");
    pane.look("left margin of a narrow pane", "left");
    await pane.press("right");
    pane.look("right margin of a narrow pane", "right");
    await pane.press("long");
    pane.look("long comment in a narrow pane", "long");
    const comment = pane
      .card()!
      .querySelector("[data-zpr-part='annotation-contents']")!;
    scrolls = comment.scrollHeight > comment.clientHeight;
  }
  {
    using pane = await open({ css: NARROW });
    pane.reader.set({ zoom: 1 });
    await within("settled", pane.reader.settled());
    await pane.press("left");
    pane.look("narrow pane at a fixed zoom", "left");
    pane.element.style.width = "220px";
    await frame();
    await frame();
    pane.look("the pane is narrower now", "left");
    const { container } = pane.reader;
    const scrolled = scrollHandled(container);
    container.scrollTop = container.scrollHeight;
    await scrolled;
    pane.element.style.width = "240px";
    await frame();
    await frame();
    followsScrolledAwayMark =
      pane.card()!.getBoundingClientRect().bottom <
      container.getBoundingClientRect().top;
    await pane.press("last");
    pane.look("over the bar of a narrow pane", "last");
  }
  {
    using pane = await open({ css: "inset: 0 0 auto; height: 540px;" });
    await pane.press("left");
    pane.look("left margin of a wide pane", "left");
    pane.reader.command("zoom-in");
    await within("settled", pane.reader.settled());
    pane.look("the zoom is larger now", "left");
    await pane.press("right");
    pane.look("right margin of a wide pane", "right");
    await pane.press("last");
    pane.look("last line of a wide pane", "last");
  }
  {
    using pane = await open({
      kind: "embed",
      css: "left: 20px; top: 20px; width: 260px; height: 381px;",
    });
    await pane.press("last");
    pane.look("last line of an embed", "last");
  }
  {
    using pane = await open({
      kind: "embed",
      css: "left: 20px; top: 20px; width: 400px; height: 560px; transform: scale(0.6); transform-origin: 0 0;",
    });
    const sections = pane.reader.root.querySelectorAll<HTMLElement>(
      ".highlightAnnotation",
    );
    sections[Object.keys(MARKS).indexOf("right")]!.focus();
    await pressKey("Enter");
    await until("the card of Enter", () => pane.card() !== null);
    pane.look("right margin of a canvas card", "right");
  }
  {
    using pane = await open({ phone: true, css: "inset: 0 auto 0 0; width: 320px;" });
    pane.edge.set({ covered: 34, keyboard: 0 });
    await frame();
    await pane.press("left");
    pane.look("left margin of a phone", "left");
    pane.reader.set({ zoom: 1 });
    await within("settled", pane.reader.settled());
    await pane.press("last");
    pane.look("over the bar of a phone", "last");
    await pane.press("long");
    pane.edge.set({ covered: 260, keyboard: 260 });
    await frame();
    await frame();
    pane.look("over the keyboard of a phone", "long");
  }

  using pane = await open({ css: NARROW });
  await pane.press("left");
  const clicked = pane.reader.root.querySelector(".highlightAnnotation")!;
  await until("the clicked highlight in view", () => clicked.checkVisibility());
  pane.closeButton()?.focus();
  pane.closeButton()?.click();
  const byMouse = {
    closed: pane.card() === null,
    markHasFocus: document.activeElement === clicked,
  };
  pane.reader.focus();
  const section = () =>
    document.activeElement?.closest(".annotationLayer > section");
  for (let count = 0; count < 10 && !section(); count++) await pressKey("Tab");
  await pressKey("Enter");
  await until("the card of Enter", () => pane.card() !== null);
  for (
    let count = 0;
    count < 5 && document.activeElement !== pane.closeButton();
    count++
  )
    await pressKey("Tab");
  if (document.activeElement === pane.closeButton()) await pressKey("Enter");
  return {
    places,
    longComment: { scrolls },
    followsScrolledAwayMark,
    close: {
      byMouse,
      byKey: {
        closed: pane.card() === null,
        focusedAfter:
          Array.from(section()?.classList ?? []).find((name) =>
            name.endsWith("Annotation"),
          ) ?? "",
      },
    },
  };
}
