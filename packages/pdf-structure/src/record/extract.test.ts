import { expect, it } from "vitest";

import type {
  LineFacts,
  PageFacts,
  PageStructureRecord,
} from "@zotlit/db/pdf-record";
import { getDocument, GlobalWorkerOptions } from "@zotlit/pdfjs/lib";
import { buildPdf, contentStream } from "@zotlit/scripts/fixture/pdf-writer";

import { doiOf } from "./dois.ts";
import { extractPageStructure } from "./extract.ts";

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
    return await extractPageStructure(await task.promise);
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

it("counts the text that the page does not show", async () => {
  const record = await recordOf(
    onePage(
      [text("Seen", 740), `3 Tr ${text("Invisible", 700)}`].join("\n"),
      {},
    ),
  );

  expect(firstPage(record).quality).toEqual({
    chars: "SeenInvisible".length,
    invisible: "Invisible".length,
    noUnicode: 0,
  });
});

it("reads a formula across Greek and symbol fonts with Latin glyph names", async () => {
  const record = await recordOf(
    onePage(
      "BT /F1 10 Tf 72 700 Td (U) Tj /F2 10 Tf <f0> Tj /F3 10 Tf (q) Tj /F2 10 Tf <debc> Tj ET",
      {
        font: `${HELVETICA}
          /F2 << /Type /Font /Subtype /Type1 /BaseFont /BBJGKN+AdvP4C4E74
            /Encoding << /Differences [188 /onequarter 222 /Thorn 240 /eth] >> /ToUnicode 5 0 R >>
          /F3 << /Type /Font /Subtype /Type1 /BaseFont /BAOGFJ+AdvTTcd7bcd39 /Encoding /WinAnsiEncoding >>`,
        objects: [
          contentStream(
            "begincmap 1 begincodespacerange <bc> <fe> endcodespacerange 3 beginbfchar <bc> <00bc> <de> <00de> <f0> <00f0> endbfchar endcmap",
          ),
        ],
      },
    ),
  );

  expect(firstPage(record).lines[0]!.text).toBe("U(θ)=");
});

it("reads a slash drawn over a relation as one negated sign", async () => {
  const record = await recordOf(
    onePage(
      "BT /F1 10 Tf 72 700 Td (6) Tj T* (2) Tj 0 -20 Td (6) Tj T* <bc> Tj ET",
      {
        font: "<< /Type /Font /Subtype /Type1 /BaseFont /OGNHKB+AdvP4C4E74 /Encoding /WinAnsiEncoding >>",
      },
    ),
  );

  expect(firstPage(record).lines.map((line) => line.text)).toEqual(["∉", "≠"]);
});

it("counts a letter with no Unicode value, and not the bullets of symbol fonts", async () => {
  const toUnicode =
    "/CIDInit /ProcSet findresource begin begincmap 1 begincodespacerange <00> <FF> endcodespacerange 3 beginbfchar <41> <F09F> <42> <F0B7> <43> <F062> endbfchar endcmap end";
  const font = (name: string) =>
    `<< /Type /Font /Subtype /Type1 /BaseFont /ABCDEF+${name} /ToUnicode 5 0 R >>`;
  const record = await recordOf(
    onePage(
      `${text("A", 700)} BT /F2 20 Tf 72 660 Td (B) Tj 0 -40 Td (C) Tj ET`,
      {
        font: `${font("Wingdings")} /F2 ${font("SymbolMT")}`,
        objects: [contentStream(toUnicode)],
      },
    ),
  );

  expect(firstPage(record).quality).toMatchObject({ chars: 3, noUnicode: 1 });
});

it("keeps ≥30 yrs and 95°C across font changes without guessing a degree in a key", async () => {
  const record = await recordOf(
    onePage(
      `BT /F2 10 Tf 72 700 Td <01> Tj /F1 10 Tf (30 yrs) Tj
       0 -30 Td (95) Tj /F2 7 Tf 3.6 Ts <03> Tj /F1 10 Tf 0 Ts (C) Tj
       0 -30 Td (Key) Tj /F2 7 Tf 3.6 Ts <03> Tj ET`,
      {
        font: `${HELVETICA} /F2 << /Type /Font /Subtype /Type1 /BaseFont /CBGCOM+AdvP4C4E74
          /FirstChar 1 /LastChar 3 /Widths [770 0 500] /Encoding << /Differences [1 /C21 3 /C14] >> >>`,
      },
    ),
  );

  const lines = firstPage(record).lines.map((line) => line.text);
  expect(lines).toEqual(["≥30 yrs", "95°C", "Key"]);
});

it("indexes a name with an acute painted before its base letter", async () => {
  const record = await recordOf(
    onePage(
      `BT /F1 10 Tf 72 700 Td (Gonz) Tj
       /F2 10 Tf 22.5 0.5 Td <01> Tj
       /F1 10 Tf 0 -0.5 Td (alez) Tj ET`,
      {
        font: `${HELVETICA} /F2 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica
          /FirstChar 1 /LastChar 1 /Widths [550] /Encoding << /Differences [1 /acute] >> >>`,
      },
    ),
  );

  expect(firstPage(record).lines.map((line) => line.text)).toEqual([
    "González",
  ]);
});

it("marks a line that has all its characters outside the clip", async () => {
  const record = await recordOf(
    onePage(
      [
        text("Seen", 740),
        `q 0 690 100 40 re W n ${text("Half shown", 700)} ${text("Clipped", 660)} Q`,
      ].join("\n"),
      {},
    ),
  );

  expect(
    firstPage(record).lines.map((line) => [line.text, line.clipped]),
  ).toEqual([
    ["Seen", false],
    ["Half shown", false],
    ["Clipped", true],
  ]);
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
    onePage(text("Text", 900, 150), {
      page: "/MediaBox [100 200 712 992] /Rotate 90 /UserUnit 2",
    }),
  );

  const page = firstPage(record);
  expect(page).toMatchObject({
    view: [100, 200, 712, 992],
    rotate: 90,
    userUnit: 2,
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

it.for([
  [
    "the numbers that the pages print",
    (page: number) => `Rivers ${page} June`,
    "",
    ["1", "2", "3"],
  ],
  ["none when the pages print no number", () => "Rivers", "", null],
  [
    "none when the labels are those of the file",
    () => "Rivers",
    "/PageLabels << /Nums [0 << /S /r >>] >>",
    null,
  ],
] as const)("detects as labels %s", async ([, foot, catalog, labels]) => {
  const record = await recordOf(
    buildPdf([
      `<< /Type /Catalog /Pages 2 0 R ${catalog} >>`,
      "<< /Type /Pages /Kids [3 0 R 5 0 R 7 0 R] /Count 3 >>",
      ...[1, 2, 3].flatMap((page) => [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${page * 2 + 2} 0 R /Resources << /Font << /F1 ${HELVETICA} >> >> >>`,
        contentStream(`${text("Text", 700)}\n${text(foot(page), 40)}`),
      ]),
    ]),
  );

  expect(record.detectedLabels).toEqual(labels);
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

  const record = await extractPageStructure(document);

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

const raisedTexts = ({ text: line, raised }: LineFacts) =>
  raised?.map(({ span, fontSize, rise }) => [
    line.slice(...span),
    fontSize,
    rise,
  ]);

it("gives the place, the size and the height of each raised run of a line", async () => {
  const record = await recordOf(
    onePage(
      [
        partsLine(700, [
          ["nnnnnnnnnn"],
          ["14-16", 8, 12],
          ["nnnnnn"],
          ["16]", 8, 12],
        ]),
        partsLine(640, [["  nnn   nnn"], ["ref.", 4, 14], ["7", 9, 10]]),
        partsLine(580, [["nnn"], ["2", -4, 12], ["nnn"]]),
        partsLine(520, [["nnnnnnnnnn"], ["1984", 0, 14], ["nnnnnn"]]),
      ].join("\n"),
      {},
    ),
  );

  expect(firstPage(record).lines.map(raisedTexts)).toEqual([
    [
      ["14-16", 12, 8],
      ["16]", 12, 8],
    ],
    [
      ["ref.", 14, 4],
      ["7", 10, 9],
    ],
    undefined,
    undefined,
  ]);
});

it("finds a number that the text rise operator raises, and not one that it lowers", async () => {
  const record = await recordOf(
    onePage(
      "BT /F1 20 Tf 72 700 Td (method) Tj /F1 12 Tf 8 Ts (14) Tj /F1 20 Tf 0 Ts (water) Tj /F1 12 Tf -4 Ts (2) Tj ET",
      {},
    ),
  );

  const [line] = firstPage(record).lines;
  expect(raisedTexts(line!)).toEqual([["14", 12, 8]]);
  expect(line!.baseline).toBe(700);
});

it("counts the place of a raised run after the text is composed", async () => {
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
      raised: [{ span: [4, 5] }],
    },
  ]);
});

it("measures a raised run from the baseline of the line, also when the PDF prints a character many times", async () => {
  const at = (value: string, x: number, y: number) =>
    `BT /F1 20 Tf ${x} ${y} Td (${value}) Tj ET`;
  const record = await recordOf(
    onePage(
      [
        ...[0, 0.2, 0.4, 0.6].map((shift) => at("n", 72 + shift, 700)),
        at("nn", 84, 703),
        at("n", 107, 710),
      ].join("\n"),
      {},
    ),
  );

  const [line] = firstPage(record).lines;
  expect(line).toMatchObject({ text: "nnnn", baseline: 700 });
  expect(raisedTexts(line!)).toEqual([
    ["nn", 20, 3],
    ["n", 20, 10],
  ]);
});

it("gives no raised run for an accent that joins its letter", async () => {
  const toUnicode =
    "/CIDInit /ProcSet findresource begin begincmap 1 begincodespacerange <00> <FF> endcodespacerange 2 beginbfchar <65> <0065> <39> <0301> endbfchar endcmap end";
  const record = await recordOf(
    onePage(partsLine(700, [["eee"], ["9", 8]]), {
      font: "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /ToUnicode 5 0 R >>",
      objects: [contentStream(toUnicode)],
    }),
  );

  const [line] = firstPage(record).lines;
  expect(line!.text).toBe("ee\u{e9}");
  expect(line!.raised).toBeUndefined();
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

  const record = await extractPageStructure(document);

  const ref = { page: 0, x: 72, y: 650.3 };
  expect(firstPage(record).links).toEqual([
    { box: [72, 100, 80, 110], target: ref },
    { box: [90, 100, 98, 110], target: ref },
    { box: [72, 80, 80, 90], target: { page: 0, x: null, y: 500 } },
  ]);
  expect(asked).toEqual(["ref", "missing"]);
  await task.destroy();
});
