import type { DocumentBytes } from "#/core/engine/engine.ts";
import type { DocumentSource, PdfReader } from "#/core/index.ts";

import { buildPdf, bytesSource } from "#test/pdf.ts";
import {
  frame,
  installStyles,
  mountFixture,
  observeFor,
  part,
  testEngine,
  until,
  within,
} from "#test/reader.ts";

const RIVER = "Rivers carry sand to the sea in each environment.";
const SAMPLES = "All samples were kept cold.";
const GLACIERS = "Glaciers move slowly down the valley.";

const PAGES = [
  ["We kept notes.", RIVER, "The hills lose"],
  ["their soil to the wind.", SAMPLES],
  [],
  [SAMPLES, "The end."],
  ["Rain", "falls", "on", "the", "high", "ground.", GLACIERS],
  ["Snow"],
  ["Hail"],
  ["Fog"],
  [GLACIERS],
];

const pdf = (pages: readonly (readonly string[])[]) =>
  buildPdf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${pages.map((_, index) => `${3 + index * 2} 0 R`).join(" ")}] /Count ${pages.length} >>`,
    ...pages.flatMap((lines, index) => {
      const shown = lines.map((line) => `(${line}) Tj T*`).join(" ");
      const content = `BT /F1 16 Tf 24 TL 72 240 Td ${shown} ET`;
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 300] /Contents ${4 + index * 2} 0 R /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> >>`,
        `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
      ];
    }),
  ]);

interface Seen {
  /** `<page number>: <words under the mark>`. */
  readonly passage: readonly string[];
  readonly term: readonly string[];
  readonly firstMarkInView: boolean;
  readonly said: string;
  readonly pageIndex: number;
  /** Of the first mark, from the top of the view: 1 is the end of the view. */
  readonly height: number | null;
}

export interface PassageReport {
  readonly states: Readonly<Record<string, Seen>>;
  readonly zoomed: Seen;
  readonly steps: readonly Seen[];
  readonly closed: Seen;
  readonly cancelled: Seen;
  readonly lowOnPage: Seen;
  readonly linkWithMd5: Readonly<
    Record<"sourceWithoutMd5" | "sourceMd5" | "sourceReadMd5", Seen>
  >;
  readonly escaped: readonly Seen[];
  readonly left: Seen;
  readonly behind: Pick<Seen, "passage" | "said">;
  readonly inFront: Seen;
  readonly errors: readonly string[];
}

function underMarks(reader: PdfReader, kind: "passage" | "term"): string[] {
  const document = reader.root.ownerDocument;
  return [
    ...reader.root.querySelectorAll<HTMLElement>(
      `[data-zpr-highlight="${kind}"]`,
    ),
  ].map((mark) => {
    const page = mark.closest<HTMLElement>("[data-page-number]")!;
    const box = mark.getBoundingClientRect();
    const texts = document.createTreeWalker(
      page.querySelector(".textLayer")!,
      NodeFilter.SHOW_TEXT,
    );
    const range = document.createRange();
    let words = "";
    for (let text = texts.nextNode(); text; text = texts.nextNode())
      for (let at = 0; at < text.textContent!.length; at++) {
        range.setStart(text, at);
        range.setEnd(text, at + 1);
        const { x, y, width, height } = range.getBoundingClientRect();
        const middle = [x + width / 2, y + height / 2] as const;
        if (
          middle[0] > box.left &&
          middle[0] < box.right &&
          middle[1] > box.top &&
          middle[1] < box.bottom
        )
          words += text.textContent![at];
      }
    return `${page.dataset.pageNumber}: ${words}`;
  });
}

function seen(reader: PdfReader): Seen {
  const mark = reader.root.querySelector("[data-zpr-highlight]");
  const box = mark?.getBoundingClientRect();
  const view = reader.container.getBoundingClientRect();
  return {
    passage: underMarks(reader, "passage"),
    term: underMarks(reader, "term"),
    firstMarkInView:
      box !== undefined && box.top >= view.top && box.bottom <= view.bottom,
    said:
      reader.root.querySelector('[data-zpr-part="passage-bar"]')?.textContent ??
      "",
    pageIndex: reader.state.get().pageIndex,
    height: box === undefined ? null : (box.top - view.top) / view.height,
  };
}

async function landed(reader: PdfReader, link: string): Promise<Seen> {
  await within(link, reader.navigate(link));
  await within(`settled after ${link}`, reader.settled());
  // pdf.js reads the page number in the frame after a scroll.
  await frame();
  await frame();
  return seen(reader);
}

const LINKS = {
  exact: "#page=1&exact=carry+sand+to+the+sea&prefix=Rivers+&suffix=+in+each",
  overPageEnd:
    "#page=1&end-page=2&exact=hills+lose+their+soil&prefix=The+&suffix=+to+the+wind",
  moved: "#page=4&exact=carry+sand+to+the+sea&prefix=Rivers+&suffix=+in+each",
  pageTooHigh:
    "#page=40&exact=carry+sand+to+the+sea&prefix=Rivers+&suffix=+in+each",
  changed:
    "#page=1&exact=Rivers+carry+land+to+the+sea&prefix=kept+notes.+&suffix=+in+each+environment.",
  textAroundChanged:
    "#page=1&exact=carry+sand+to+the+sea&prefix=Streams+&suffix=+in+each+environment.&md5=01234567",
  noText: "#page=3&exact=Rivers+dig+valleys&prefix=&suffix=",
  notFound: "#page=2&exact=Rivers+dig+valleys&prefix=&suffix=",
  pastEnd: "#page=40&exact=Rivers+dig+valleys&prefix=&suffix=",
};

export async function run(): Promise<PassageReport> {
  installStyles();
  using engine = testEngine();
  const source = bytesSource("passage.pdf", pdf(PAGES));
  using mounted = mountFixture(engine, {
    source,
    subpath: LINKS.exact,
  });
  const { reader, host } = mounted;
  await within("ready", reader.whenReady());
  await within("settled", reader.settled());
  const states: Record<string, Seen> = { mount: seen(reader) };
  for (const [name, link] of Object.entries(LINKS))
    states[name] = await landed(reader, link);

  await landed(reader, LINKS.exact);
  reader.set({ zoom: 2 });
  await until("zoom", () => reader.state.get().scale === 2);
  await within("settled after zoom", reader.settled());
  const zoomed = seen(reader);

  const steps = [
    await landed(reader, "#page=4&exact=samples+were+kept&prefix=All+&suffix="),
  ];
  for (const name of ["passage-next", "passage-next", "passage-previous"]) {
    part(reader, name).click();
    await within(`settled after ${name}`, reader.settled());
    steps.push(seen(reader));
  }
  part(reader, "passage-close").click();
  await until("closed", () => seen(reader).said === "");
  const closed = seen(reader);

  const inGlaciers = "&exact=move+slowly&prefix=Glaciers+&suffix=+down";
  const lowOnPage = await landed(reader, `#page=5${inGlaciers}`);
  const MD5 = "a".repeat(32);
  const withMd5 = `#page=9${inGlaciers}&md5=${MD5.slice(0, 8)}`;
  const landedIn = async (
    knows: Pick<DocumentSource, "md5"> & Partial<DocumentBytes>,
  ) => {
    using opened = mountFixture(engine, {
      source: { ...source, ...knows },
      subpath: withMd5,
    });
    await within("ready", opened.reader.whenReady());
    await within("settled", opened.reader.settled());
    return seen(opened.reader);
  };
  const linkWithMd5 = {
    sourceWithoutMd5: await landedIn({}),
    sourceMd5: await landedIn({ md5: MD5 }),
    sourceReadMd5: await landedIn({ readMd5: async () => MD5 }),
  };

  await landed(reader, LINKS.moved);
  reader.command("escape");
  await until("escaped", () => seen(reader).said === "");
  const escaped = [seen(reader)];
  reader.command("escape");
  escaped.push(seen(reader));

  await landed(reader, LINKS.moved);
  const left = await landed(reader, "#page=2");

  await landed(reader, LINKS.pastEnd);
  mounted.element.style.display = "none";
  await until("behind", () => reader.root.clientWidth === 0);
  await frame();
  await frame();
  const behind = await landed(reader, LINKS.moved);
  mounted.element.style.display = "";
  await until("in front", () => seen(reader).said !== "");
  await within("settled in front", reader.settled());
  const inFront = seen(reader);

  const closing = mountFixture(engine, {
    source: bytesSource(
      "long.pdf",
      pdf(Array.from({ length: 200 }, () => PAGES[0]!)),
    ),
  });
  await within("ready", closing.reader.whenReady());
  await within("navigated", closing.reader.navigate(LINKS.notFound));
  closing.reader.command("escape");
  await within("settled after a cancel", closing.reader.settled());
  const cancelled = seen(closing.reader);
  void closing.reader.navigate(LINKS.notFound);
  await frame();
  closing[Symbol.dispose]();
  await observeFor(300, "a close during a search reports no failure");
  return {
    states,
    zoomed,
    steps,
    closed,
    cancelled,
    lowOnPage,
    linkWithMd5,
    escaped,
    left,
    behind: { passage: behind.passage, said: behind.said },
    inFront,
    errors: [...host.reports, ...closing.host.reports].map(({ error }) =>
      String(error),
    ),
  };
}
