import { printedPage, printedRecord } from "@zotlit/db/__fixtures__/pdf-page";
import type { PageStructureRecord, ReadPage } from "@zotlit/db/pdf-record";

const HEAD = "Journal of Rivers 12 (2020)";

const entry = (title: string, parent: number | null, page: number) => ({
  title,
  parent,
  target: { page, x: null, y: null },
});

/** The file gives the running head after the first line of the body. */
const withHeadInside = ([first, ...lines]: readonly string[]): ReadPage => {
  const page = printedPage([HEAD, first!, ...lines]);
  const [head, start, ...rest] = page.lines;
  return { ...page, lines: [start!, head!, ...rest] };
};

const recordOf = (
  pages: ReadPage[],
  outline: ReturnType<typeof entry>[],
): PageStructureRecord => ({ ...printedRecord([], { outline }), pages });

export const textPagesOf = ({ pages }: PageStructureRecord): number =>
  pages.filter((page) => page.status === "read" && page.lines.length > 0)
    .length;

const PAPER_MD5 = "5eb63bbbe01eeed093cb22bb8f5acdc3";

export const CONTRACT_PDFS = {
  paper: {
    md5: PAPER_MD5,
    record: recordOf(
      [
        printedPage([
          HEAD,
          "Rivers carry sed\u{ad}",
          "iment from the hills to the sea.",
          "101",
        ]),
        withHeadInside([
          "The delta grows with each flood, and the",
          "marsh behind it keeps the finest mud.",
          "102",
        ]),
        printedPage([HEAD, "长江流域的泥沙", "观测数据。", "103"]),
        printedPage([HEAD, "104"]),
      ],
      [entry("Sediment", null, 0), entry("泥沙", 0, 2)],
    ),
  },
  scan: {
    md5: "6f5902ac237024bdd0c176cb93063dc4",
    record: recordOf([printedPage([]), printedPage([])], [entry("Plates", null, 1)]),
  },
};

export type ContractPdf = keyof typeof CONTRACT_PDFS;

/** The first page after the last one of the paper. */
export const POSITION_PAST_END = '{"pageIndex":4,"rects":[[1,2,3,4]]}';

const passage = (
  page: number,
  text: string,
  { exact, at }: { readonly exact: string; readonly at: number },
) => ({
  pdfPage: page,
  pageLabel: `${100 + page}`,
  quality: "read",
  blocks: [
    { text, link: `#page=${page}&exact=${exact}&at=${at}&md5=${PAPER_MD5}` },
  ],
});

export const CONTRACT_READS: readonly {
  readonly of: ContractPdf | "annotationPastEnd";
  readonly args: Readonly<Record<string, string>>;
  readonly answer: object;
}[] = [
  {
    of: "paper",
    args: {},
    answer: {
      ok: true,
      pageLabels: { first: "101", last: "104" },
      pageCount: 4,
      pages: [
        passage(1, "Rivers carry sediment from the hills to the sea.", { exact: "Rivers+carry+sediment+from+the+hills", at: 0.3485 }),
        passage(2, "The delta grows with each flood, and the\nmarsh behind it keeps the finest mud.", { exact: "The+delta+grows+with+each+flood%2C", at: 0 }),
        passage(3, "长江流域的泥沙\n观测数据。", { exact: "长江流域的泥沙+观测数据。", at: 0.6053 }),
        {
          pdfPage: 4,
          pageLabel: "104",
          quality: "scanned-no-text",
          blocks: [],
        },
      ],
    },
  },
  {
    of: "paper",
    args: { outline: "all" },
    answer: {
      outlineSource: "native",
      outline: [
        { level: 1, title: "Sediment", pdfPage: 1, pageLabel: "101" },
        { level: 2, title: "泥沙", pdfPage: 3, pageLabel: "103" },
      ],
    },
  },
  {
    of: "annotationPastEnd",
    args: {},
    answer: {
      diagnostic: {
        code: "page-not-found",
        message: "The PDF has 4 pages and no page 5.",
      },
    },
  },
  { of: "scan", args: {}, answer: { diagnostic: { code: "no-text" } } },
  {
    of: "scan",
    args: { outline: "all" },
    answer: {
      outlineSource: "native",
      outline: [{ level: 1, title: "Plates", pdfPage: 2, pageLabel: null }],
    },
  },
];
