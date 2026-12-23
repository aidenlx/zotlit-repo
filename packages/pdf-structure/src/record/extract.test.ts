import { expect, it } from "vitest";

import type { PageFacts, PageStructureRecord } from "@zotlit/db/pdf-record";
import { getDocument, GlobalWorkerOptions, OPS } from "@zotlit/pdfjs/lib";
import { buildPdf, contentStream } from "@zotlit/scripts/fixture/pdf-writer";

import { doiOf } from "./dois.ts";
import { extractPageStructure } from "./extract.ts";
import { KEPT_BOXES, OPERATORS } from "./graphics.ts";

GlobalWorkerOptions.workerSrc = import.meta.resolve("@zotlit/pdfjs/worker");

const HELVETICA = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";

const text = (value: string, y: number, x = 72): string =>
  `BT /F1 20 Tf ${x} ${y} Td (${value}) Tj ET`;

const onePage = (
  content: string,
  {
    catalog = "",
    page = "/MediaBox [0 0 612 792]",
    resources = "",
    font = HELVETICA,
    objects = [],
  }: {
    readonly catalog?: string;
    readonly page?: string;
    readonly resources?: string;
    readonly font?: string;
    readonly objects?: readonly string[];
  },
): Buffer =>
  buildPdf([
    `<< /Type /Catalog /Pages 2 0 R ${catalog} >>`,
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R ${page} /Contents 4 0 R /Resources << /Font << /F1 ${font} >> ${resources} >> >>`,
    contentStream(content),
    ...objects,
  ]);

async function recordOf(pdf: Buffer): Promise<PageStructureRecord> {
  const task = getDocument({ data: new Uint8Array(pdf), verbosity: 0 });
  try {
    return await extractPageStructure(await task.promise, {
      contentHash: "hash",
    });
  } finally {
    await task.destroy();
  }
}

const firstPage = ({
  pages,
}: PageStructureRecord): Extract<PageFacts, { status: "read" }> => {
  const [page] = pages;
  if (page?.status !== "read") throw new Error("The page is not read");
  return page;
};

it("gives each line the color that its text is painted with", async () => {
  const record = await recordOf(
    onePage(
      [
        text("Black", 740),
        `1 g ${text("Gray operator", 700)}`,
        `1 0 0 rg ${text("RGB operator", 660)}`,
        `q 0 0 1 rg ${text("Saved", 620)} Q ${text("Restored", 580)}`,
        "/Heading Do",
        text("After the form", 500),
        `0 0 0 0 k ${text("CMYK operator", 460)}`,
        `/Spot cs 1 scn ${text("Separation", 420)}`,
        `3 Tr ${text("Invisible", 380)}`,
      ].join("\n"),
      {
        resources: `/XObject << /Heading 5 0 R >> /ColorSpace << /Spot [/Separation /Ink /DeviceRGB << /FunctionType 2 /Domain [0 1] /N 1 /C0 [1 1 1] /C1 [0 1 1] >>] >>`,
        objects: [
          contentStream(
            `0 1 0 rg ${text("In a form", 540)}`,
            `/Type /XObject /Subtype /Form /BBox [0 0 612 792] /Resources << /Font << /F1 ${HELVETICA} >> >> `,
          ),
        ],
      },
    ),
  );

  const page = firstPage(record);
  expect(page.lines.map((line) => [line.text, line.fill])).toEqual([
    ["Black", 0x000000],
    ["Gray operator", 0xffffff],
    ["RGB operator", 0xff0000],
    ["Saved", 0x0000ff],
    ["Restored", 0xff0000],
    ["In a form", 0x00ff00],
    ["After the form", 0xff0000],
    ["CMYK operator", 0xffffff],
    ["Separation", 0x00ffff],
    ["Invisible", null],
  ]);
  expect(page.quality).toMatchObject({ invisible: "Invisible".length });
});

it("composes Hangul that the PDF library takes apart", async () => {
  const toUnicode =
    "/CIDInit /ProcSet findresource begin begincmap 1 begincodespacerange <00> <FF> endcodespacerange 2 beginbfchar <41> <D55C> <42> <AE00> endbfchar endcmap end";
  const record = await recordOf(
    onePage(text("AB", 700), {
      font: "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /ToUnicode 5 0 R >>",
      objects: [contentStream(toUnicode)],
    }),
  );

  expect(firstPage(record).lines[0]!.text).toBe("\u{d55c}\u{ae00}");
});

it("keeps a dash that is alone on its line", async () => {
  const record = await recordOf(
    onePage([text("12", 700), text("-", 660), text("34", 620)].join("\n"), {}),
  );

  expect(
    firstPage(record).lines.map((line) => [line.text, line.hyphenDropped]),
  ).toEqual([
    ["12", false],
    ["-", false],
    ["34", false],
  ]);
});

it("drops a hyphen that divides a word, and keeps a dash after a space", async () => {
  const record = await recordOf(
    onePage(
      [
        text("We demon-", 700),
        text("strated a treatment -", 660),
        text("received treatment", 620),
      ].join("\n"),
      {},
    ),
  );

  expect(
    firstPage(record).lines.map((line) => [line.text, line.hyphenDropped]),
  ).toEqual([
    ["We demon", true],
    ["strated a treatment -", false],
    ["received treatment", false],
  ]);
});

it("keeps the coordinates of a page whose box does not start at zero", async () => {
  const record = await recordOf(
    onePage(`${text("Text", 900, 150)} 150 600 200 50 re f`, {
      page: "/MediaBox [100 200 712 992] /Rotate 90 /UserUnit 2",
    }),
  );

  const page = firstPage(record);
  expect(page).toMatchObject({
    view: [100, 200, 712, 992],
    rotate: 90,
    userUnit: 2,
    graphics: {
      status: "read",
      boxes: [{ type: "d", box: [150, 600, 350, 650] }],
    },
  });
  const [line] = page.lines;
  expect(line).toMatchObject({ baseline: 900, fontSize: 20 });
  expect(line!.box[0]).toBeCloseTo(150, 0);
});

it("reads the headings, lists and references of a tagged PDF with their nesting", async () => {
  const marked = (tag: string, mcid: number, value: string) =>
    `/${tag} << /MCID ${mcid} >> BDC ${text(value, 700 - 40 * mcid)} EMC`;
  const element = (parent: number, tag: string, kids: string) =>
    `<< /Type /StructElem /S /${tag} /P ${parent} 0 R /Pg 3 0 R /K ${kids} >>`;
  const record = await recordOf(
    onePage(
      [
        marked("Chapter", 0, "Chapter one"),
        marked("Span", 1, "Section"),
        marked("P", 2, "Body text"),
        `/Figure << /MCID 3 >> BDC /Span << /MCID 9 >> BDC ${text("In the figure", 580)} EMC EMC`,
        marked("Caption", 4, "Figure 1"),
        marked("Lbl", 5, "[1]"),
        marked("LBody", 6, "Rivers 2020"),
      ].join("\n"),
      {
        catalog: "/MarkInfo << /Marked true >> /StructTreeRoot 5 0 R",
        page: "/MediaBox [0 0 612 792] /StructParents 0",
        objects: [
          "<< /Type /StructTreeRoot /K 6 0 R /ParentTree 17 0 R /ParentTreeNextKey 1 /RoleMap << /Chapter /H1 >> >>",
          "<< /Type /StructElem /S /Document /P 5 0 R /K [7 0 R 8 0 R 10 0 R 11 0 R 13 0 R] >>",
          element(6, "Chapter", "0"),
          element(6, "H2", "9 0 R"),
          element(8, "Span", "1"),
          element(6, "P", "2"),
          element(6, "Figure", "[3 12 0 R]"),
          element(11, "Caption", "4"),
          element(6, "L", "14 0 R"),
          element(13, "LI", "[15 0 R 16 0 R]"),
          element(14, "Lbl", "5"),
          element(14, "BibEntry", "6"),
          "<< /Nums [0 [7 0 R 9 0 R 10 0 R 11 0 R 12 0 R 15 0 R 16 0 R]] >>",
        ],
      },
    ),
  );

  expect(record.tagged).toBe(true);
  const page = firstPage(record);
  expect(page.lines.map(({ mcid }) => mcid)).toEqual([0, 1, 2, 9, 4, 5, 6]);
  expect(page.tags).toEqual([
    { role: "H1", parent: null, lines: [0] },
    { role: "H2", parent: null, lines: [1] },
    { role: "Figure", parent: null, lines: [3, 4] },
    { role: "Caption", parent: 2, lines: [4] },
    { role: "L", parent: null, lines: [5, 6] },
    { role: "LI", parent: 4, lines: [5, 6] },
    { role: "Lbl", parent: 5, lines: [5] },
    { role: "BibEntry", parent: 5, lines: [6] },
  ]);
});

it("reads the outline with its nesting and its targets", async () => {
  const item = (title: string, parent: number, entries: string) =>
    `<< /Title (${title}) /Parent ${parent} 0 R ${entries} >>`;
  const record = await recordOf(
    onePage(text("Text", 700), {
      catalog: "/Outlines 5 0 R /Dests << /intro [3 0 R /XYZ 72 650 0] >>",
      objects: [
        "<< /Type /Outlines /First 6 0 R /Last 9 0 R /Count 4 >>",
        item(
          "Named",
          5,
          "/Dest /intro /First 7 0 R /Last 7 0 R /Count 1 /Next 8 0 R",
        ),
        item("Explicit", 6, "/Dest [3 0 R /FitH 500]"),
        item("No target", 5, "/Prev 6 0 R /Next 9 0 R /Dest /missing"),
        item("Not a page", 5, "/Prev 8 0 R /Dest [5 0 R /Fit]"),
      ],
    }),
  );

  expect(record.outline).toEqual([
    { title: "Named", parent: null, target: { page: 0, x: 72, y: 650 } },
    { title: "Explicit", parent: 0, target: { page: 0, x: null, y: 500 } },
    { title: "No target", parent: null, target: null },
    { title: "Not a page", parent: null, target: null },
  ]);
});

it("joins the pieces of a rule and keeps the largest drawings", async () => {
  const pieces = [72, 172, 272].map((x) => `${x} 500 99 0.5 re f`).join("\n");
  const squares = Array.from(
    { length: 100 },
    (_, at) => `${10 + at} 10 ${10 + at} 10 re f`,
  ).join("\n");
  const { boxes } = firstPage(
    await recordOf(onePage(`${pieces}\n${squares}`, {})),
  ).graphics;

  expect(boxes).toHaveLength(KEPT_BOXES);
  expect(boxes[0]).toEqual({ type: "d", box: [72, 500, 371, 501] });
  expect(boxes.at(-1)).toEqual({ type: "d", box: [31, 10, 62, 20] });
});

it("uses the operator numbers of the PDF library", () => {
  expect(OPS).toMatchObject(OPERATORS);
});

it("keeps the text of a page whose drawings pass the time limit", async () => {
  const task = getDocument({
    data: new Uint8Array(onePage(text("Text", 700), {})),
    verbosity: 0,
  });
  const document = await task.promise;
  const page = await document.getPage(1);
  page.getOperatorList = () => new Promise(() => {});

  const record = await extractPageStructure(document, {
    contentHash: "hash",
    graphicsTimeLimitMs: 1,
  });

  expect(firstPage(record)).toMatchObject({
    lines: [{ text: "Text" }],
    graphics: { status: "time-limit", boxes: [] },
  });
  await task.destroy();
});

it("gives the web links to a DOI, with all boxes of one DOI together", async () => {
  const link = (rect: string, url: string) =>
    `<< /Type /Annot /Subtype /Link /Rect [${rect}] /A << /S /URI /URI (${url}) >> >>`;
  const record = await recordOf(
    onePage(text("Text", 700), {
      page: `/MediaBox [0 0 612 792] /Annots [${[
        link(
          "400.4 100 540 110.6",
          "https://doi.org/10.1103/PhysRevA.92.042303",
        ),
        link(
          "72 88 120 98",
          "http://dx.doi.org/%2010.1103%2fphysreva.92.042303.",
        ),
        link("72 60 120 70", "https://example.org/10.5"),
        link("72 40 120 50", "mailto:rivers@example.org"),
      ].join(" ")}]`,
    }),
  );

  expect(firstPage(record).dois).toEqual([
    {
      doi: "10.1103/physreva.92.042303",
      rects: [
        [400, 100, 540, 111],
        [72, 88, 120, 98],
      ],
    },
  ]);
});

it.each([
  [
    "https://journals.aps.org/prl/abstract/10.1103/PhysRevLett.1.2",
    "10.1103/physrevlett.1.2",
  ],
  [
    "https://iopscience.iop.org/article/10.1088/2632-2153/ad2f51/meta",
    "10.1088/2632-2153/ad2f51",
  ],
  [
    "https://doi.org/10.1016/S0140-6736%2805%2966545-0",
    "10.1016/s0140-6736(05)66545-0",
  ],
  ["https://doi.org/10.1016/0022-2836(05))", "10.1016/0022-2836(05)"],
  [
    "http://crossmark.crossref.org/dialog/?doi=10.3389/fpsyg.2021.795153%EF%BB%BF&domain=pdf",
    "10.3389/fpsyg.2021.795153",
  ],
])("finds the DOI in %s", (url, doi) => {
  expect(doiOf(url)).toBe(doi);
});

it("keeps the text of a page whose links cannot be read", async () => {
  const task = getDocument({
    data: new Uint8Array(onePage(text("Text", 700), {})),
    verbosity: 0,
  });
  const document = await task.promise;
  const page = await document.getPage(1);
  page.getAnnotations = () => Promise.reject(new Error("broken"));

  const record = await extractPageStructure(document, { contentHash: "hash" });

  expect(firstPage(record)).toMatchObject({
    lines: [{ text: "Text" }],
    links: null,
    dois: null,
  });
  await task.destroy();
});

const partsLine = (
  y: number,
  parts: readonly (readonly [value: string, rise?: number, size?: number])[],
): string => {
  let x = 72;
  return parts
    .map(([value, rise = 0, size = 20]) => {
      const part = `BT /F1 ${size} Tf ${x} ${y + rise} Td (${value}) Tj ET`;
      x += value.length * size * 0.56;
      return part;
    })
    .join("\n");
};

it("gives the place of each raised number in the text of its line", async () => {
  const record = await recordOf(
    onePage(
      [
        partsLine(700, [
          ["nnnnnnnnnn"],
          ["14-16", 8, 12],
          ["nnnnnn"],
          ["1,2", 8, 12],
        ]),
        partsLine(640, [["  nnn   nnn"], ["7", 8, 12], ["nnn"]]),
        partsLine(580, [["nnn"], ["2", -4, 12], ["nnn"]]),
        partsLine(520, [["nnnn"], ["TM", 8, 12], ["nnnn"], ["a", 8, 12]]),
        partsLine(460, [["Year 2020, pages 12-15"]]),
        partsLine(400, [["nnnnnnnnnn"], ["31", 6, 16], ["nnnnnn"]]),
        partsLine(340, [["nnnnnnnnnn"], ["1984", 0, 14], ["nnnnnn"]]),
      ].join("\n"),
      {},
    ),
  );

  const page = firstPage(record);
  expect(
    page.lines.map((line) => line.sup?.map((span) => line.text.slice(...span))),
  ).toEqual([
    ["14-16", "1,2"],
    ["7"],
    undefined,
    undefined,
    undefined,
    ["31"],
    undefined,
  ]);
  expect(page.lines.filter((line) => "sup" in line)).toHaveLength(3);
});

it("finds a number that the text rise operator raises, and not one that it lowers", async () => {
  const record = await recordOf(
    onePage(
      "BT /F1 20 Tf 72 700 Td (method) Tj /F1 12 Tf 8 Ts (14) Tj /F1 20 Tf 0 Ts (water) Tj /F1 12 Tf -4 Ts (2) Tj ET",
      {},
    ),
  );

  const [line] = firstPage(record).lines;
  expect(line!.sup!.map((span) => line!.text.slice(...span))).toEqual(["14"]);
  expect(line!.baseline).toBe(700);
});

it("counts the place of a raised number after the text is composed", async () => {
  const toUnicode =
    "/CIDInit /ProcSet findresource begin begincmap 1 begincodespacerange <00> <FF> endcodespacerange 3 beginbfchar <41> <D55C> <42> <AE00> <39> <0039> endbfchar endcmap end";
  const record = await recordOf(
    onePage(partsLine(700, [["ABAB"], ["9", 8, 12], ["AB"]]), {
      font: "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /ToUnicode 5 0 R >>",
      objects: [contentStream(toUnicode)],
    }),
  );

  expect(firstPage(record).lines).toMatchObject([
    {
      text: "\u{d55c}\u{ae00}\u{d55c}\u{ae00}9\u{d55c}\u{ae00}",
      sup: [[4, 5]],
    },
  ]);
});

it("gives the links into the file with their targets, and leaves out a link that leads to no page", async () => {
  const link = (rect: string, dest: string) =>
    `<< /Type /Annot /Subtype /Link /Rect [${rect}] /Dest ${dest} >>`;
  const task = getDocument({
    data: new Uint8Array(
      onePage(text("Text", 700), {
        catalog: "/Dests << /ref [3 0 R /XYZ 72 650.25 0] >>",
        page: `/MediaBox [0 0 612 792] /Annots [${[
          link("72 100 80.04 110", "/ref"),
          link("90 100 98 110", "/ref"),
          link("72 80 80 90", "[3 0 R /FitH 500]"),
          link("72 60 80 70", "[4 0 R /Fit]"),
          link("72 40 80 50", "/missing"),
        ].join(" ")}]`,
      }),
    ),
    verbosity: 0,
  });
  const document = await task.promise;
  const asked: unknown[] = [];
  const getDestination = document.getDestination.bind(document);
  document.getDestination = (id) => {
    asked.push(id);
    return getDestination(id);
  };

  const record = await extractPageStructure(document, { contentHash: "hash" });

  const ref = { page: 0, x: 72, y: 650.3 };
  expect(firstPage(record).links).toEqual([
    { box: [72, 100, 80, 110], target: ref },
    { box: [90, 100, 98, 110], target: ref },
    { box: [72, 80, 80, 90], target: { page: 0, x: null, y: 500 } },
  ]);
  expect(asked).toEqual(["ref", "missing"]);
  await task.destroy();
});
