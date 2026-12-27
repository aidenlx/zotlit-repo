import type { ZoteroChar } from "#chars.ts";
import type { PdfPageSource } from "#session.ts";
import type { PdfPosition } from "#sort-index.ts";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { setLibraryLogSink } from "@zotlit/shared/logging";
import type { LibraryLogRecord } from "@zotlit/shared/logging";

import { PdfTextStructure } from "#session.ts";

let records: LibraryLogRecord[] = [];

beforeAll(() => {
  setLibraryLogSink((record) => void records.push(record));
});

afterAll(() => setLibraryLogSink(undefined));

beforeEach(() => {
  records = [];
});

const glyphs = (pageIndex: number): ZoteroChar[] => [
  {
    c: "7",
    u: "7",
    rect: [72, 695 - pageIndex * 10, 78, 707 - pageIndex * 10],
    fontSize: 10,
    fontName: "ABCDEF+Times",
    rotation: 0,
    baseline: 700 - pageIndex * 10,
    clipped: false,
  },
];

function stubSource(overrides: Partial<PdfPageSource> = {}) {
  const textCalls: number[] = [];
  const source: PdfPageSource = {
    numPages: 3,
    getViewBox: () => Promise.resolve([0, 0, 612, 792]),
    getChars: (pageIndex) => {
      textCalls.push(pageIndex);
      return Promise.resolve(glyphs(pageIndex));
    },
    getCatalogPageLabels: () => Promise.resolve(null),
    ...overrides,
  };
  return { source, textCalls };
}

describe("a Reader Session's Structured Characters", () => {
  it("extract a page once and keep it for the rest of the session", async () => {
    const { source, textCalls } = stubSource();
    const structure = new PdfTextStructure(source);

    const [first, second] = await Promise.all([
      structure.page(1),
      structure.page(1),
    ]);
    await structure.page(1);

    expect(textCalls).toEqual([1]);
    expect(first).toBe(second);
    expect(first.chars.map(({ c }) => c)).toEqual(["7"]);
  });

  it("retry a page read after a failure", async () => {
    const failure = new Error("Page read failed");
    const getChars = vi.fn<PdfPageSource["getChars"]>().mockResolvedValue([]);
    getChars.mockImplementationOnce(() => {
      throw failure;
    });
    const { source } = stubSource({ getChars });
    const structure = new PdfTextStructure(source);

    await expect(structure.page(0)).rejects.toBe(failure);
    await expect(structure.page(0)).resolves.toMatchObject({ chars: [] });
    expect(getChars.mock.calls).toEqual([[0], [0]]);
  });
});

describe("a Reader Session's Page Labels", () => {
  it("run one pass however many callers await it", async () => {
    let passes = 0;
    const { source } = stubSource({
      getCatalogPageLabels: () => {
        passes++;
        return Promise.resolve(["A", "B", "C"]);
      },
    });
    const structure = new PdfTextStructure(source);

    void structure.pageLabels();
    const [labels, again] = await Promise.all([
      structure.pageLabels(),
      structure.pageLabels(),
    ]);

    expect(passes).toBe(1);
    expect(labels).toEqual(["A", "B", "C"]);
    expect(again).toEqual(["A", "B", "C"]);
  });

  it("align a creation to the previous Annotation", async () => {
    const { source } = stubSource({
      getCatalogPageLabels: () => Promise.resolve(["A", "5", "6"]),
    });
    const structure = new PdfTextStructure(source);

    expect(
      await structure.pageLabel(2, [{ pageLabel: "205", pageIndex: 1 }]),
    ).toBe("206");
  });

  it("answer the page's own number once the document closes before the pass ends", async () => {
    const { source } = stubSource({
      getCatalogPageLabels: () => new Promise(() => {}),
    });
    const structure = new PdfTextStructure(source);

    const label = structure.pageLabel(1, []);
    structure.close();

    expect(await label).toBe("2");
  });

  it("keep the pass's labels when it ended before the document closed", async () => {
    const { source } = stubSource({
      getCatalogPageLabels: () => Promise.resolve(["i", "ii", "iii"]),
    });
    const structure = new PdfTextStructure(source);
    await structure.pageLabels();

    structure.close();

    expect(await structure.pageLabel(1, [])).toBe("ii");
  });
});

describe("a Sort Index once the document closes", () => {
  const position: PdfPosition = { pageIndex: 0, rects: [[72, 694, 78, 708]] };

  it("is read from a page structured before the close", async () => {
    const structure = new PdfTextStructure(stubSource().source);
    const before = await structure.sortIndex(position);

    structure.close();

    expect(await structure.sortIndex(position)).toBe(before);
  });

  it("fails for a page the closed document never answered", async () => {
    const { source } = stubSource({
      getChars: () => new Promise(() => {}),
    });
    const structure = new PdfTextStructure(source);

    const sortIndex = structure.sortIndex(position);
    structure.close();

    await expect(sortIndex).rejects.toThrow(
      "The PDF closed before its page was read",
    );
  });
});

describe("a Sort Index on a page with no text layer", () => {
  it("keeps offset zero, reports the geometry, and says so once at debug", async () => {
    const { source } = stubSource({
      getChars: () => Promise.resolve([]),
    });
    const structure = new PdfTextStructure(source);
    const position: PdfPosition = {
      pageIndex: 1,
      rects: [[58, 598, 300, 614]],
    };

    expect(await structure.sortIndex(position)).toBe("00001|000000|00178");
    expect(await structure.sortIndex(position)).toBe("00001|000000|00178");
    expect((await structure.page(1)).chars).toEqual([]);

    const debug = records.filter(({ level }) => level === "debug");
    expect(debug).toHaveLength(1);
    expect(debug[0]).toMatchObject({
      category: ["zotlit", "pdf-structure"],
      properties: { pageIndex: 1 },
    });
  });
});

describe("a Reader Session's range adjustment", () => {
  it("reads the next page only when the point reaches it", async () => {
    const { source, textCalls } = stubSource();
    const structure = new PdfTextStructure(source);
    const seven = { pageIndex: 0, rects: [[72, 694, 78, 708]] as const };

    const onPage = await structure.adjustRange({
      position: seven,
      end: "end",
      point: { pageIndex: 0, x: 80, y: 700 },
    });
    expect(textCalls).toEqual([0]);
    expect(onPage?.text).toBe("7");

    const spilled = await structure.adjustRange({
      position: seven,
      end: "end",
      point: { pageIndex: 1, x: 80, y: 690 },
    });
    expect(textCalls).toEqual([0, 1]);
    expect(spilled).toMatchObject({ pageIndex: 0, text: "7 7" });
    expect(spilled?.nextPageRects).toHaveLength(1);
  });

  it("reads the next page for an end stepped past its page's last character", async () => {
    const { source, textCalls } = stubSource();
    const structure = new PdfTextStructure(source);
    const seven = { pageIndex: 0, rects: [[72, 694, 78, 708]] as const };

    const stepped = await structure.adjustRange({
      position: seven,
      end: "end",
      step: "right",
    });
    expect(textCalls).toEqual([0, 1]);
    expect(stepped).toMatchObject({ pageIndex: 0, text: "7 7" });
  });
});

describe("the text rotation a Reader Session reads synchronously", () => {
  it("is unknown until the page is structured, then read from its characters", async () => {
    const structure = new PdfTextStructure(stubSource().source);
    const rect = [70, 690, 80, 710] as const;

    expect(structure.textRotation(0, rect)).toBeNull();
    await structure.page(0);
    expect(structure.textRotation(0, rect)).toBe(0);
    expect(structure.textRotation(1, rect)).toBeNull();
  });
});
