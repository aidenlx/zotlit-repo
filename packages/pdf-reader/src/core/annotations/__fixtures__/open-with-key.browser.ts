import type { PaintedPage, PressKey, PressTab } from "#test/reader.ts";

import { bytesSource, pagesPdf } from "#test/pdf.ts";
import {
  frame,
  installStyles,
  mountFixture,
  testEngine,
  until,
  within,
} from "#test/reader.ts";

export interface OpenWithKeyReport {
  readonly cards: readonly {
    readonly key: string;
    readonly focused: string;
    readonly isCardOfFocused: boolean;
    readonly cardHasFocus: boolean;
    readonly scrolled: number;
    readonly closed: boolean;
    readonly focusedAfter: string;
  }[];
  readonly link: { readonly followed: string[]; readonly card: boolean };
  readonly focusedAfterZoom: string;
}

const annotation = (kind: string, rect: string, rest: string) =>
  `<< /Type /Annot /Subtype ${kind} /Rect [${rect}] ${rest} >>`;
const quads = (top: number) =>
  `/QuadPoints [72 ${top} 200 ${top} 72 ${top - 20} 200 ${top - 20}]`;

const ANNOTATIONS = [
  annotation(
    "/Link",
    "72 700 200 720",
    "/Border [0 0 0] /A << /S /URI /URI (https://example.com/) >>",
  ),
  annotation(
    "/Highlight",
    "72 640 200 660",
    `${quads(660)} /C [1 1 0] /Contents (On a highlight)`,
  ),
  annotation(
    "/Underline",
    "72 600 200 620",
    `${quads(620)} /C [1 0 0] /Contents (On an underline)`,
  ),
  annotation(
    "/Text",
    "72 560 92 580",
    "/Name /Note /C [1 1 0] /Contents (A note)",
  ),
].join(" ");

const focused = () => {
  const { activeElement } = document;
  const section = activeElement?.closest(".annotationLayer > section");
  const kind = Array.from(section?.classList ?? []).find((name) =>
    name.endsWith("Annotation"),
  );
  return kind ?? activeElement?.tagName ?? "";
};

export async function run(
  pressTab: PressTab,
  _paintedPage: PaintedPage,
  pressKey: PressKey,
): Promise<OpenWithKeyReport> {
  installStyles();
  using engine = testEngine();
  using mounted = mountFixture(engine, {
    source: bytesSource("marks.pdf", pagesPdf(3, { 0: ANNOTATIONS })),
  });
  const { reader } = mounted;
  await within("ready", reader.whenReady());
  const page = reader.pageAt(0)!.div;
  await until(
    "the annotations",
    () => page.querySelectorAll(".annotationLayer > section").length >= 4,
  );
  const card = () =>
    reader.root.querySelector<HTMLElement>(
      "[data-zpr-part='annotation-popup']",
    );
  const tabTo = async (kind: string) => {
    for (let count = 0; count < 10 && focused() !== kind; count++)
      await pressTab();
  };
  const openCard = async (key: "Enter" | "Space") => {
    await pressKey(key);
    await until("the card", () => card() !== null);
    await frame();
  };

  const followed: string[] = [];
  page.addEventListener("click", (event) => {
    const link = (event.target as Element).closest("a");
    if (!link) return;
    event.preventDefault();
    followed.push(link.href);
  });
  reader.focus();
  await tabTo("linkAnnotation");
  await pressKey("Enter");
  await frame();
  const link = { followed, card: card() !== null };

  const cards: OpenWithKeyReport["cards"][number][] = [];
  for (const [kind, key] of [
    ["highlightAnnotation", "Enter"],
    ["underlineAnnotation", "Space"],
    ["textAnnotation", "Enter"],
  ] as const) {
    await tabTo(kind);
    const before = focused();
    const { annotationId } = (document.activeElement as HTMLElement).dataset;
    const { scrollTop } = reader.container;
    await openCard(key);
    const shown = card();
    const opened = {
      isCardOfFocused: shown?.dataset.annotationId === annotationId,
      cardHasFocus: shown?.contains(document.activeElement) ?? false,
      scrolled: reader.container.scrollTop - scrollTop,
    };
    reader.command("escape");
    await frame();
    cards.push({
      key,
      focused: before,
      ...opened,
      closed: card() === null,
      focusedAfter: focused(),
    });
  }

  await openCard("Enter");
  reader.command("zoom-in");
  await within("settled", reader.settled());
  reader.command("escape");
  await frame();
  return { cards, link, focusedAfterZoom: focused() };
}
