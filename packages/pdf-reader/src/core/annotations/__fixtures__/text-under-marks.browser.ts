import type { TestWindow } from "#test/reader.ts";

import { buildPdf, bytesSource } from "#test/pdf.ts";
import {
  installStyles,
  mountFixture,
  observeFor,
  testEngine,
  until,
  within,
} from "#test/reader.ts";

const LINKED = "A highlight over a longer link";
const TWO_LINES = [
  "Plain words and then a mark that goes on",
  "to its end here and then a link to a place",
] as const;

const LINES = [
  { text: "A sentence with no mark", mark: null },
  {
    text: "A highlight with a comment",
    mark: "/Highlight /C [1 1 0] /T (Reader) /Contents (Note)",
  },
  { text: "A highlight with no comment", mark: "/Highlight /C [1 1 0]" },
  {
    text: "An underline with a comment",
    mark: "/Underline /C [1 0 0] /T (Reader) /Contents (Note)",
  },
  { text: LINKED, mark: "/Highlight /C [1 1 0]" },
  { text: "See https://example.com/web", mark: "/Highlight /C [1 1 0]" },
  { text: "A plain line that ends on https://example.org/end", mark: null },
] as const;

export interface TextUnderMarksReport {
  readonly scaled: readonly {
    readonly scale: number;
    readonly card: boolean;
    readonly annotationMenu: boolean;
  }[];
  readonly lines: readonly {
    readonly text: string;
    readonly selectedByDrag: string;
    readonly cardAfterClick: boolean;
    readonly linksClicked: number;
  }[];
  readonly linksClickedBesideMark: number;
  readonly doubleClick: {
    readonly selected: string;
    readonly card: boolean;
    readonly cardStays: boolean;
    readonly onPlainText: { readonly selected: string; readonly card: boolean };
  };
  readonly inBoxOfTwoLineMark: {
    readonly text: { readonly card: boolean };
    readonly link: { readonly card: boolean; readonly linksClicked: number };
  };
}

function marksPdf(): Uint8Array {
  const y = (line: number) => 740 - 40 * line;
  const content = [...LINES.map(({ text }) => text), ...TWO_LINES].map(
    (text, line) => `BT /F1 20 Tf 72 ${y(line)} Td (${text}) Tj ET`,
  ).join("\n");
  const marks = LINES.flatMap(({ mark }, line) => {
    const [bottom, top] = [y(line) - 6, y(line) + 18];
    return mark
      ? [
          `<< /Type /Annot /Subtype ${mark} /Rect [60 ${bottom} 400 ${top}] /QuadPoints [60 ${top} 400 ${top} 60 ${bottom} 400 ${bottom}] >>`,
        ]
      : [];
  });
  const linkY = y(LINES.findIndex(({ text }) => text === LINKED));
  const link = `<< /Type /Annot /Subtype /Link /Border [0 0 0] /Rect [72 ${linkY - 4} 480 ${linkY + 16}] /Dest [3 0 R /XYZ 0 300 0] >>`;
  const [upper, lower] = [y(LINES.length), y(LINES.length + 1)];
  const twoLineMark = `<< /Type /Annot /Subtype /Highlight /C [1 1 0] /Rect [60 ${lower - 6} 480 ${upper + 18}] /QuadPoints [250 ${upper + 18} 480 ${upper + 18} 250 ${upper - 6} 480 ${upper - 6} 60 ${lower + 18} 200 ${lower + 18} 60 ${lower - 6} 200 ${lower - 6}] >>`;
  const linkInItsBox = `<< /Type /Annot /Subtype /Link /Border [0 0 0] /Rect [300 ${lower - 4} 440 ${lower + 16}] /Dest [3 0 R /XYZ 0 300 0] >>`;
  return buildPdf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> /Annots [${[link, linkInItsBox, ...marks, twoLineMark].join(" ")}] >>`,
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ]);
}

export async function run({ click, sendMouse }: TestWindow): Promise<TextUnderMarksReport> {
  installStyles();
  using engine = testEngine();
  using mounted = mountFixture(engine, {
    source: bytesSource("marks.pdf", marksPdf()),
  });
  const { reader } = mounted;
  await within("ready", reader.whenReady());
  await within("settled", reader.settled());
  const page = (await within("page 1", reader.whenRendered(0)))!;
  await until(
    "the marks, the links and the web links",
    () => page.div.querySelectorAll(".linkAnnotation").length >= 4,
  );
  const card = () =>
    reader.root.querySelector("[data-zpr-part='annotation-popup']") !== null;
  let linksClicked = 0;
  page.div.addEventListener(
    "click",
    (event) => {
      if (!(event.target as Element).closest("a")) return;
      linksClicked++;
      event.preventDefault();
      event.stopPropagation();
    },
    { capture: true },
  );
  const clickAt = async (x: number, y: number) => {
    linksClicked = 0;
    await click(x, y);
  };
  const boxOf = (text: string) =>
    [...page.textLayer!.querySelectorAll("span")]
      .find((element) => element.textContent === text)!
      .getBoundingClientRect();

  const word = (text: string) => {
    const { left, top, width, height } = boxOf(text);
    return { x: left + width / 4, y: top + height / 2 };
  };
  const press = async (at: ReturnType<typeof word>, clickCount: number) => {
    await sendMouse({ type: "mousePressed", ...at, clickCount });
    await sendMouse({ type: "mouseReleased", ...at, clickCount });
  };
  const selected = () => document.getSelection()!.toString().trim();

  const marked = word(LINES[1].text);
  await press(marked, 1);
  await press(marked, 2);
  await observeFor(300, "a double click opens the card and selects no word");
  const afterDoubleClick = { selected: selected(), card: card() };
  await press(word(LINES[0].text), 1);
  await until("the card to close", () => !card());
  await press(marked, 1);
  await until("the card of the first click", card);
  const popup = reader.root.querySelector("[data-zpr-part='annotation-popup']")!;
  await press(marked, 2);
  await observeFor(300, "the second click leaves the card as it is");
  const cardStays = popup.isConnected;
  await press(word(LINES[0].text), 1);
  await press(word(LINES[0].text), 2);
  await observeFor(300, "a double click on plain text opens no card");
  const doubleClick = {
    ...afterDoubleClick,
    cardStays,
    onPlainText: { selected: selected(), card: card() },
  };

  const lines: TextUnderMarksReport["lines"][number][] = [];
  for (const { text, mark } of LINES) {
    const { left, right, top, height } = boxOf(text);
    const y = top + height / 2;
    await sendMouse({ type: "mousePressed", x: left + 1, y });
    await sendMouse({ type: "mouseMoved", x: (left + right) / 2, y });
    await sendMouse({ type: "mouseMoved", x: right - 1, y });
    await sendMouse({ type: "mouseReleased", x: right - 1, y });
    const selectedByDrag = document.getSelection()!.toString();
    await clickAt((left + right) / 2, y);
    if (mark) await until(`the card of ${text}`, card);
    lines.push({
      text,
      selectedByDrag,
      cardAfterClick: card(),
      linksClicked,
    });
  }
  const link = page.div
    .querySelector(".linkAnnotation[data-internal-link]")!
    .getBoundingClientRect();
  await clickAt(link.right - 5, link.top + link.height / 2);
  const linksClickedBesideMark = linksClicked;

  const clickInBox = async (x: number, y: number) => {
    await clickAt(x, y);
    await observeFor(300, "a click beside the words of a mark opens no card");
    return { card: card(), linksClicked };
  };
  const [upper, lower] = TWO_LINES.map(boxOf) as [DOMRect, DOMRect];
  const { card: textCard } = await clickInBox(
    upper.left + 20,
    upper.top + upper.height / 2,
  );
  const linkInBox = await clickInBox(
    lower.right - 30,
    lower.top + lower.height / 2,
  );
  const scaled = [];
  mounted.element.style.transformOrigin = "top left";
  for (const scale of [0.5, 1.5]) {
    mounted.element.style.transform = `scale(${scale})`;
    const mark = page.div.querySelector<HTMLElement>(".highlightAnnotation")!;
    const box = mark.getBoundingClientRect();
    const x = box.left + box.width * 0.8;
    const y = box.top + box.height / 2;
    await clickAt(x, y);
    await until(`the card at scale ${scale}`, card);
    const popup = reader.root.querySelector<HTMLElement>(
      "[data-zpr-part='annotation-popup']",
    )!;
    const opened = popup.dataset.annotationId === mark.dataset.annotationId;
    const before = mounted.host.menus.length;
    document.elementFromPoint(x, y)!.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
        button: 2,
      }),
    );
    await until(
      `the menu at scale ${scale}`,
      () => mounted.host.menus.length > before,
    );
    scaled.push({
      scale,
      card: opened,
      annotationMenu: mounted.host.menus
        .at(-1)!
        .some(({ id }) => id === "copy-annotation-link"),
    });
  }
  return {
    scaled,
    lines,
    linksClickedBesideMark,
    doubleClick,
    inBoxOfTwoLineMark: {
      text: { card: textCard },
      link: linkInBox,
    },
  };
}
