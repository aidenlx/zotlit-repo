import type { PdfEngine, PdfReader } from "#/core/index.ts";
import type { Mounted } from "#test/reader.ts";

import { addTab, frames, mountAt, partsIn, shownPart } from "#test/list.ts";
import { bytesSource, sizedPdf } from "#test/pdf.ts";
import {
  fixtureSource,
  installStyles,
  testEngine,
  until,
  within,
} from "#test/reader.ts";

export interface PagesReport {
  readonly labels: {
    readonly captions: readonly (string | null)[];
    readonly names: readonly (string | null)[];
    readonly menuOf: string | null;
    readonly menuOfNext: string | null;
    readonly link: string | undefined;
  };
  readonly marks: readonly {
    readonly page: string | undefined;
    readonly box: readonly string[];
    readonly color: string;
  }[];
  readonly follows: boolean;
  /** What a scroll by equal steps moves on the screen, down and up. */
  readonly steps: Readonly<
    Record<"a4" | "slides", { readonly down: number[]; readonly up: number[] }>
  >;
  readonly kept: {
    readonly before: number;
    readonly drawn: number;
    readonly left: number;
  };
}

const A4 = [595, 842] as const;
const SLIDE = [960, 540] as const;

async function openPages(mounted: Mounted): Promise<{
  readonly reader: PdfReader;
  readonly list: HTMLElement;
}> {
  const { reader } = mounted;
  await within("ready", reader.whenReady());
  await within("settled", reader.settled());
  reader.set({
    sidebar: { open: true, panel: "thumbnails", width: 200, place: "beside" },
  });
  const list = await shownPart(reader.root, "thumbnails");
  await shownPart(list, "thumbnail");
  return { reader, list };
}

const thumbnails = (list: HTMLElement) => partsIn(list, "thumbnail");

const inSight = (list: HTMLElement) => {
  const box = list.getBoundingClientRect();
  return thumbnails(list).filter((one) => {
    const { top, bottom } = one.getBoundingClientRect();
    return bottom > box.top && top < box.bottom;
  });
};

const drawn = (list: HTMLElement) =>
  until("the pictures in sight", () =>
    inSight(list).every(
      (one) => one.querySelector("canvas")!.dataset.painted === "",
    ),
  );

async function labels(engine: PdfEngine): Promise<PagesReport["labels"]> {
  using mounted = mountAt(engine, "width: 1000px; height: 420px;", {
    source: fixtureSource("pdf-reader/chrome.pdf"),
  });
  const { reader, list } = await openPages(mounted);
  const captionOf = (one: Element | undefined) =>
    one?.parentElement!.lastElementChild!.textContent ?? null;
  const menuOf = () => {
    const [more, ...others] = partsIn(list, "page-more");
    return others.length === 0
      ? captionOf(
          more?.parentElement!.parentElement!.firstElementChild ?? undefined,
        )
      : "more than one";
  };
  const first = menuOf();
  await reader.navigate({ pageIndex: 1 });
  await until("the next page", () => menuOf() !== first);
  const menuOfNext = menuOf();
  partsIn(list, "page-more")[0]!.click();
  mounted.host.choose("copy-page-link");
  return {
    captions: thumbnails(list).map(captionOf),
    names: thumbnails(list).map(({ ariaLabel }) => ariaLabel),
    menuOf: first,
    menuOfNext,
    link: mounted.host.copied.at(-1),
  };
}

async function marks(engine: PdfEngine): Promise<PagesReport["marks"]> {
  using mounted = mountAt(engine, "width: 1000px; height: 420px;");
  addTab(mounted, {
    marks: [
      { pageIndex: 1, rects: [[61.2, 79.2, 306, 158.4]], color: "#ffd400" },
    ],
  });
  const { list } = await openPages(mounted);
  await shownPart(list, "thumbnail-mark");
  return partsIn(list, "thumbnail-mark").map((mark) => {
    const { left, top, width, height, backgroundColor } = mark.style;
    return {
      page: mark.closest<HTMLElement>("[data-zpr-part='thumbnail']")!.dataset
        .pageNumber,
      box: [left, top, width, height].map((side) =>
        Number.parseFloat(side).toFixed(1),
      ),
      color: backgroundColor,
    };
  });
}

async function follows(engine: PdfEngine): Promise<boolean> {
  using mounted = mountAt(engine, "width: 1000px; height: 420px;");
  const { reader, list } = await openPages(mounted);
  await reader.navigate({ pageIndex: 6 });
  const [, , , , , , seventh] = thumbnails(list);
  await until("the mark", () => seventh!.dataset.active === "");
  await frames(2);
  return inSight(list).includes(seventh!);
}

const STEP_PX = 60;

/** Safari does not hold the place of what is on the screen. */
function withNoScrollAnchoring(list: HTMLElement): void {
  list.style.setProperty("overflow-anchor", "none");
}

async function steps(
  engine: PdfEngine,
  size: readonly [number, number],
): Promise<PagesReport["steps"]["a4"]> {
  const pages = Array.from({ length: 40 }, () => size);
  using mounted = mountAt(engine, "width: 1000px; height: 420px;", {
    source: bytesSource("steps.pdf", sizedPdf(pages)),
  });
  const { list } = await openPages(mounted);
  withNoScrollAnchoring(list);
  const [, , held] = thumbnails(list);
  const moved = async (by: number) => {
    const sizes = new Set<number>();
    for (let step = 0; step < 30; step++) {
      const { top } = held!.getBoundingClientRect();
      list.scrollTop += by;
      await drawn(list);
      sizes.add(Math.round(held!.getBoundingClientRect().top - top));
    }
    return [...sizes];
  };
  return { down: await moved(STEP_PX), up: await moved(-STEP_PX) };
}

/** Of a PDF that loads in parts, the reader knows only the pages that it has read. */
async function kept(engine: PdfEngine): Promise<PagesReport["kept"]> {
  const bytes = sizedPdf([A4, ...Array.from({ length: 29 }, () => SLIDE)]);
  using mounted = mountAt(engine, "width: 1000px; height: 420px;", {
    source: {
      kind: "ranged",
      key: "parts.pdf",
      name: "parts.pdf",
      size: bytes.length,
      read: async (offset, length) => bytes.slice(offset, offset + length),
    },
  });
  const { list } = await openPages(mounted);
  const [, , , , , , , , , , , , , , , far] = thumbnails(list);
  const height = () => far!.querySelector("canvas")!.offsetHeight;
  const before = height();
  const isDrawn = () => far!.querySelector("canvas")!.dataset.painted === "";
  list.scrollTop = far!.offsetTop;
  far!.scrollIntoView({ block: "center" });
  await until("the far picture", isDrawn);
  const whileDrawn = height();
  list.scrollTop = 0;
  await until("the far picture gone", () => !isDrawn());
  return { before, drawn: whileDrawn, left: height() };
}

export async function run(): Promise<PagesReport> {
  installStyles();
  using engine = testEngine();
  return {
    labels: await labels(engine),
    marks: await marks(engine),
    follows: await follows(engine),
    steps: { a4: await steps(engine, A4), slides: await steps(engine, SLIDE) },
    kept: await kept(engine),
  };
}
