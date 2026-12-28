import type { PdfSpan } from "#anchor/page-run.ts";
import type { Rect } from "#chars.ts";
import { readFile } from "node:fs/promises";
import { parentPort, workerData } from "node:worker_threads";

import type {
  AnchorResolution,
  DurableAnchor,
  PdfLocator,
} from "@zotlit/shared/anchor";
import {
  formatAnchorSubpath,
  parseAnchorSubpath,
} from "@zotlit/shared/anchor-link";

import {
  besideFurniture,
  fourLetters,
  furnitureTexts,
  withoutGaps,
  lineEndHyphens,
  NUMBER_CHANGES,
  numbers,
  onLaterPage,
  pageEnds,
  random,
  passages,
  traditionalConverter,
  VOICING_CHANGES,
  withHint,
  withOneChange,
  withText,
  wrongTexts,
} from "./anchor-corpus-samples.ts";
import type {
  LivePage,
  PdfFile,
  Sample,
  Truth,
} from "./anchor-corpus-truth.ts";
import {
  corpusPdf,
  livePages,
  md5Of,
  paragraphStarts,
} from "./anchor-corpus-truth.ts";
import { readPdf } from "./reader-pdfjs.ts";

import { PdfAnchorResolver } from "#anchor/resolve.ts";
import { positionOfSpan } from "#anchor/zotero-interop.ts";
import { offsetsByRects } from "#text-selection.ts";

export interface CorpusJob {
  readonly pdf: string;
  readonly group: "ZH" | "JA" | "KO" | "EN" | "SCANNED";
  /** Another PDF of the group. One page of it goes before `pdf`, and its text is not in `pdf`. */
  readonly other: string;
  readonly seed: string;
  readonly perf: boolean;
}

export type Outcome =
  | "exact"
  | "relocated"
  /** On the right lines, with another first or last character. */
  | "exact, other ends"
  | "relocated, other ends"
  | "wrong line"
  | "wrong page"
  | "ambiguous"
  | "ambiguous, right place lost"
  | "not found"
  | "scanned-no-text"
  | "broken-cmap"
  | "page-failed"
  | "text-removed";

export type Counts = Partial<Record<Outcome, number>>;

interface Failure {
  readonly row: string;
  readonly outcome: Outcome;
  readonly anchor: DurableAnchor<PdfLocator>;
  readonly right: string;
  readonly found: readonly string[];
}

export interface CorpusResult {
  readonly job: CorpusJob;
  readonly pages: number;
  readonly checks: {
    readonly lines: number;
    readonly linesDiffer: number;
    readonly insertedPagesDiffer: number;
    zoteroPlaces: number;
    zoteroPlacesDiffer: number;
  };
  readonly rows: Record<string, Counts>;
  readonly failures: readonly Failure[];
  /** Milliseconds of each `resolve`, by round. */
  readonly times: Record<string, readonly (readonly number[])[]>;
}

const ANOTHER_MD5 = "0".repeat(32);

const isWithin = (rect: Rect, boxes: readonly Rect[]) =>
  boxes.some(
    (box) =>
      rect[0] >= box[0] - 1 &&
      rect[1] >= box[1] - 1 &&
      rect[2] <= box[2] + 1 &&
      rect[3] <= box[3] + 1,
  );

const isAt = (span: PdfSpan, { first, last }: Truth) =>
  span[0].pageIndex === first.pageIndex &&
  span[0].start === first.offset &&
  span.at(-1)!.pageIndex === last.pageIndex &&
  span.at(-1)!.end === last.offset + 1;

const overlaps = (span: PdfSpan, { first, last }: Truth) =>
  span.some(
    ({ pageIndex, start, end }) =>
      pageIndex === first.pageIndex &&
      start <= last.offset &&
      end > first.offset,
  );

const placesOf = (
  resolution: AnchorResolution<PdfSpan>,
): readonly PdfSpan[] => {
  if (resolution.status === "ambiguous") return resolution.candidates;
  return resolution.status === "unresolvable" ? [] : [resolution.place];
};

function outcomeOf(
  resolution: AnchorResolution<PdfSpan>,
  truth: Truth,
  live: readonly LivePage[],
): Outcome {
  if (resolution.status === "unresolvable") return resolution.reason;
  if (resolution.status === "ambiguous")
    return resolution.candidates.some((span) => isAt(span, truth))
      ? "ambiguous"
      : "ambiguous, right place lost";
  const { status, place } = resolution;
  if (place.some(({ pageIndex }) => !truth.boxes.has(pageIndex)))
    return "wrong page";
  const isOnLines = place.every(({ pageIndex, start, end }) =>
    live[pageIndex]!.slice(start, end).every(({ rect }) =>
      isWithin(rect, truth.boxes.get(pageIndex)!),
    ),
  );
  if (!isOnLines) return "wrong line";
  return isAt(place, truth) ? status : `${status}, other ends`;
}

const textOf = (span: PdfSpan, live: readonly LivePage[]): string =>
  span
    .map(({ pageIndex, start, end }) => {
      const chars = live[pageIndex]!.slice(start, end);
      const text = chars.map(
        ({ c, spaceAfter }) => `${c}${spaceAfter ? " " : ""}`,
      );
      return `p${pageIndex}:${start} ${text.join("")}`;
    })
    .join(" ");

const isSamePage = (one: LivePage, other: LivePage | undefined): boolean =>
  one.length === other?.length &&
  one.every(
    ({ c, rect }, at) =>
      other[at]!.c === c &&
      rect.every((side, i) => Math.abs(side - other[at]!.rect[i]!) <= 0.01),
  );

/** Opens the PDF that PDF.js writes from the pages of others. */
async function openExtracted(
  pdf: PdfFile,
  parts: Parameters<PdfFile["extractPages"]>[0],
) {
  const task = readPdf(await pdf.extractPages(parts));
  return { task, pdf: await task.promise };
}

/** The pages of `other` that its anchors come from. */
const OTHER_PAGES = 12;
const NO_PAGES: readonly LivePage[] = [[], [], []];

async function read(job: CorpusJob) {
  const task = readPdf(await readFile(job.pdf));
  const otherTask = readPdf(await readFile(job.other));
  const [file, otherFile] = [await task.promise, await otherTask.promise];
  const pdf = await corpusPdf(file, await md5Of(job.pdf));
  const withPage = await openExtracted(file, [
    { document: null },
    {
      document: new Uint8Array(await readFile(job.other)),
      includePages: [0],
      insertAfter: -1,
    },
  ]);
  const start = await openExtracted(otherFile, [
    {
      document: null,
      includePages: Array.from(
        { length: Math.min(OTHER_PAGES, otherFile.numPages) },
        (_, at) => at,
      ),
    },
  ]);
  const inserted = await livePages(withPage.pdf);
  const other = await corpusPdf(start.pdf, ANOTHER_MD5);
  for (const opened of [task, otherTask, withPage.task, start.task])
    await opened.destroy();
  return { pdf, inserted, other };
}

interface OpenFile {
  readonly pages: readonly LivePage[];
  readonly resolver: Pick<PdfAnchorResolver, "resolve">;
}

interface Row {
  readonly name: string;
  readonly file: OpenFile;
  readonly samples: readonly Sample[];
  /** Any other outcome goes to the failures. */
  readonly expected: readonly Outcome[];
  readonly judge?: typeof outcomeOf;
}

const throughLink = (anchor: DurableAnchor<PdfLocator>) =>
  parseAnchorSubpath(formatAnchorSubpath(anchor))!;

function open(
  pages: readonly LivePage[],
  file: {
    readonly md5: string;
    readonly furniture?: readonly (readonly Rect[])[];
  },
): OpenFile {
  const resolver = new PdfAnchorResolver({
    pageCount: pages.length,
    page: async (at) => ({
      chars: pages[at]!,
      furniture: file.furniture?.[at],
    }),
    md5: file.md5,
    readMd5: async () => file.md5,
  });
  return {
    pages,
    resolver: { resolve: (anchor) => resolver.resolve(throughLink(anchor)) },
  };
}

/** For a text that the file does not have. */
const notAt =
  (isWrong: (span: PdfSpan, truth: Truth) => boolean): typeof outcomeOf =>
  (resolution, truth) =>
    placesOf(resolution).some((span) => isWrong(span, truth))
      ? "wrong line"
      : "not found";

async function run(job: CorpusJob): Promise<CorpusResult> {
  const { pdf, inserted, other } = await read(job);
  const { live, furniture, bodies, md5 } = pdf;
  const chance = random(`${md5}${job.seed}`);
  const checks: CorpusResult["checks"] = {
    ...pdf.checks,
    insertedPagesDiffer: live.filter(
      (page, at) => !isSamePage(page, inserted[at + 1]),
    ).length,
    zoteroPlaces: 0,
    zoteroPlacesDiffer: 0,
  };
  const countsOf: Record<string, Counts> = {};
  const failures: Failure[] = [];

  const checkZoteroPlace = (pages: readonly LivePage[], span: PdfSpan) => {
    const [{ pageIndex, start }] = span;
    const { rects } = positionOfSpan(span, (at) => pages[at]!);
    const { end } = span.findLast((part) => part.pageIndex === pageIndex)!;
    const offsets = offsetsByRects(pages[pageIndex]!, rects);
    checks.zoteroPlaces++;
    if (offsets === null || offsets.from > start || offsets.to < end - 1)
      checks.zoteroPlacesDiffer++;
  };

  const check = async ({
    name: row,
    file: { pages, resolver },
    samples,
    expected,
    judge = outcomeOf,
  }: Row) => {
    for (const { anchor, truth } of samples) {
      const resolution = await resolver.resolve(anchor);
      const outcome = judge(resolution, truth, pages);
      const counts = (countsOf[row] ??= {});
      counts[outcome] = (counts[outcome] ?? 0) + 1;
      if (resolution.status === "exact")
        checkZoteroPlace(pages, resolution.place);
      if (expected.includes(outcome)) continue;
      const { first, last } = truth;
      const right: PdfSpan = [
        {
          pageIndex: first.pageIndex,
          start: first.offset,
          end:
            first.pageIndex === last.pageIndex
              ? last.offset + 1
              : pages[first.pageIndex]!.length,
        },
      ];
      failures.push({
        row,
        outcome,
        anchor,
        right: textOf(right, pages),
        found: placesOf(resolution)
          .slice(0, 5)
          .map((span) => textOf(span, pages)),
      });
    }
  };
  const text = withoutGaps(bodies.map((body) => body.text).join(""));
  const textAfterInsert = withoutGaps(other.bodies[0]!.text) + text;
  const isRepeated = ({ anchor }: Sample, pages = text) => {
    const part = withoutGaps(anchor.prefix + anchor.exact + anchor.suffix);
    return pages.indexOf(part) !== pages.lastIndexOf(part);
  };
  const once = (samples: readonly Sample[], pages = text) =>
    samples.filter((sample) => !isRepeated(sample, pages));

  const parts = passages(pdf, chance, 6);
  const short = fourLetters(pdf, chance);
  const ends = pageEnds(pdf, chance);
  const beside = besideFurniture(pdf, chance);
  const letters = bodies.flatMap((body) => body.text.match(/\p{L}/gu) ?? []);
  const changed = once(parts)
    .map((sample) => withOneChange(sample, chance, letters))
    .filter((sample) => sample !== null);
  const hasContext = ({ anchor: { prefix, suffix } }: Sample) =>
    withoutGaps(prefix + suffix).length >= 8;
  const wordsOf = (part: string) =>
    part
      .normalize("NFKC")
      .toLowerCase()
      .replaceAll(/[^\p{L}\p{N}]/gu, "");
  const printed = wordsOf(
    live
      .flat()
      .map(({ c }) => c)
      .join(""),
  );
  const words = wordsOf(text);
  /** The file has no such words, not even in a running head. */
  const isForeign = ({ anchor }: Sample) => {
    const exact = wordsOf(anchor.exact);
    return exact !== "" && !printed.includes(exact) && !words.includes(exact);
  };
  const foreign = [
    ...passages(other, chance, 10),
    ...fourLetters(other, chance),
    ...numbers(other, chance),
  ]
    .filter(isForeign)
    .map((sample) =>
      withHint(sample, { pageIndex: chance.int(0, live.length - 1) }),
    );
  const onNextPage = (samples: readonly Sample[]) =>
    samples.map(({ anchor, truth }) => ({
      anchor,
      truth: onLaterPage(truth, 1),
    }));
  const withWrongPage = (samples: readonly Sample[], by: number) =>
    samples.flatMap((sample, at) => {
      const pageIndex =
        sample.anchor.hint.pageIndex + (at % 2 === 0 ? by : -by);
      return pageIndex in live ? [withHint(sample, { pageIndex })] : [];
    });

  const withoutHeight = (samples: readonly Sample[]) =>
    samples.map((sample) => withHint(sample, { at: undefined }));

  const same = open(live, { md5, furniture });
  const newer = open(live, { md5: ANOTHER_MD5, furniture });
  const noFurniture = open(live, { md5 });
  const longer = open(inserted, {
    md5: ANOTHER_MD5,
    furniture: [[], ...furniture],
  });
  const pagesTwice = [...live, ...NO_PAGES, ...live];
  const furnitureTwice = [
    ...furniture,
    ...NO_PAGES.map(() => []),
    ...furniture,
  ];
  const secondCopy = live.length + NO_PAGES.length;
  const some = once([...parts, ...short]).filter((_, at) => at % 5 === 0);

  const rows: Row[] = [
    { name: "A0 sentence", file: same, samples: parts, expected: ["exact"] },
    {
      name: "A0 four letters",
      file: same,
      samples: short,
      expected: ["exact"],
    },
    {
      name: "A0 number",
      file: same,
      samples: numbers(pdf, chance),
      expected: ["exact"],
    },
    {
      name: "A0 line-end hyphen",
      file: same,
      samples: lineEndHyphens(pdf, chance),
      expected: ["exact"],
    },
    {
      name: "A0 beside furniture",
      file: same,
      samples: beside,
      expected: ["exact"],
    },
    {
      name: "A0 furniture itself",
      file: same,
      samples: furnitureTexts(pdf),
      expected: ["exact"],
    },
    {
      name: "Paragraph of a read answer",
      file: noFurniture,
      samples: paragraphStarts(pdf),
      expected: ["exact"],
    },
    { name: "Over a page end", file: same, samples: ends, expected: ["exact"] },
    {
      name: "Unknown furniture: beside it",
      file: noFurniture,
      samples: beside,
      expected: ["exact"],
    },
    {
      name: "Unknown furniture: page end",
      file: noFurniture,
      samples: ends,
      expected: ["exact"],
    },
    {
      name: "B1 sentence",
      file: longer,
      samples: onNextPage(once(parts, textAfterInsert)),
      expected: ["relocated"],
    },
    {
      name: "B1 over a page end",
      file: longer,
      samples: onNextPage(once(ends, textAfterInsert)),
      expected: ["relocated"],
    },
    {
      name: "B1 four letters",
      file: longer,
      samples: onNextPage(short),
      expected: ["relocated", "ambiguous"],
    },
    {
      name: "A2 one letter changed",
      file: newer,
      samples: changed.filter(hasContext),
      expected: ["relocated"],
    },
    {
      name: "A2 one letter changed, no context",
      file: newer,
      samples: changed.filter((sample) => !hasContext(sample)),
      expected: ["relocated"],
    },
    {
      name: "Page hint with no height",
      file: same,
      samples: withoutHeight([...parts, ...short]),
      expected: ["exact", "ambiguous"],
    },
    ...[1, 2, 3].flatMap((by): Row[] => {
      const samples = withWrongPage([...parts, ...short], by);
      const name = `Page hint wrong by ${by}`;
      const expected = ["relocated", "ambiguous"] as const;
      return [
        { name: `${name}, same file`, file: same, samples, expected },
        {
          name: `${name}, same file, no height`,
          file: same,
          samples: withoutHeight(samples),
          expected,
        },
        { name: `${name}, newer file`, file: newer, samples, expected },
      ];
    }),
    {
      name: "Text two times, newer file",
      file: open(pagesTwice, {
        md5: ANOTHER_MD5,
        furniture: furnitureTwice,
      }),
      samples: some,
      expected: ["ambiguous"],
    },
    {
      name: "Text two times, same file",
      file: open(pagesTwice, { md5, furniture: furnitureTwice }),
      samples: some.flatMap((sample) => [
        sample,
        {
          ...withHint(sample, {
            pageIndex: sample.anchor.hint.pageIndex + secondCopy,
          }),
          truth: onLaterPage(sample.truth, secondCopy),
        },
      ]),
      expected: ["exact"],
    },
    {
      name: "Text two times in the PDF, newer file",
      file: newer,
      samples: parts.filter((sample) => isRepeated(sample)),
      expected: ["ambiguous"],
    },
    {
      name: "Wrong number",
      file: newer,
      samples: wrongTexts(pdf, chance, { changes: NUMBER_CHANGES, perPage: 2 }),
      expected: ["not found"],
      judge: notAt(overlaps),
    },
    {
      name: "Wrong voicing of a kana",
      file: newer,
      samples: wrongTexts(pdf, chance, {
        changes: VOICING_CHANGES,
        perPage: 1,
      }),
      expected: ["not found"],
      judge: notAt(overlaps),
    },
    {
      name: "B4 text of another PDF",
      file: newer,
      samples: foreign,
      expected: ["not found"],
      judge: notAt(() => true),
    },
    {
      name: "Page with no text",
      file: same,
      samples: live.flatMap((page, pageIndex) =>
        page.length === 0
          ? foreign
              .slice(0, 3)
              .map((sample) => withHint(sample, { pageIndex, md5 }))
          : [],
      ),
      expected: ["scanned-no-text"],
    },
  ];
  if (job.group === "ZH") {
    const traditional = await traditionalConverter();
    const simplified = once(parts).filter(
      ({ anchor }) => traditional(anchor.exact) !== anchor.exact,
    );
    const traditionalPages = live.map((page) => {
      const converted = traditional(page.map(({ c }) => c).join("\0"));
      const chars = converted.split("\0");
      return page.map((char, at) => ({ ...char, c: chars[at]! }));
    });
    rows.push(
      {
        name: "B3 Traditional anchor, Simplified PDF",
        file: newer,
        samples: simplified.map((sample) => withText(sample, traditional)),
        expected: ["relocated"],
      },
      {
        name: "B3 Simplified anchor, Traditional PDF",
        file: open(traditionalPages, { md5: ANOTHER_MD5, furniture }),
        samples: simplified,
        expected: ["relocated"],
      },
    );
  }
  for (const row of rows) await check(row);

  const times: Record<string, number[][]> = {};
  if (job.perf)
    for (const [name, { resolver }, samples] of [
      ["found", same, [...parts, ...short]],
      ["not found", newer, [...foreign, ...changed]],
    ] as const)
      times[name] = await timesOf(resolver, samples);
  return {
    job,
    pages: live.length,
    checks,
    rows: countsOf,
    failures,
    times,
  };
}

const ROUNDS = 5;
const TIMED = 200;
async function timesOf(
  resolver: Pick<PdfAnchorResolver, "resolve">,
  samples: readonly Sample[],
): Promise<number[][]> {
  const step = Math.max(1, Math.floor(samples.length / TIMED));
  const timed = samples.filter((_, at) => at % step === 0).slice(0, TIMED);
  // The first resolve of a page makes its key.
  for (const { anchor } of timed) await resolver.resolve(anchor);
  const rounds: number[][] = [];
  for (let round = 0; round < ROUNDS; round++) {
    const own: number[] = [];
    for (const { anchor } of timed) {
      const start = performance.now();
      await resolver.resolve(anchor);
      own.push(performance.now() - start);
    }
    rounds.push(own);
  }
  return rounds;
}

parentPort!.postMessage(await run(workerData as CorpusJob));
