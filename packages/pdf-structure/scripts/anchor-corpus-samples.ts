import { regex } from "@zotlit/config/regex";
import { dictionary } from "@zotlit/shared/__fixtures__/opencc";
import type { DurableAnchor, PdfLocator } from "@zotlit/shared/anchor";

import type { CorpusPdf, Sample, Truth } from "./anchor-corpus-truth.ts";
import { acrossPageEnd, cut } from "./anchor-corpus-truth.ts";

export function random(seed: string) {
  let state = 2166136261;
  for (const c of seed) state = Math.imul(state ^ c.codePointAt(0)!, 16777619);
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  const int = (from: number, to: number) =>
    from + Math.floor(next() * (to - from + 1));
  const pick = <T>(values: readonly T[]) => values[int(0, values.length - 1)]!;
  return { int, pick };
}
export type Random = ReturnType<typeof random>;

const present = <T>(values: readonly (T | null)[]): T[] =>
  values.filter((value) => value !== null);

/** Not the key of the resolver, which the suite checks. */
export const withoutGaps = (text: string): string =>
  text
    .normalize("NFKC")
    .replaceAll(/[\s\-\u{ad}\u{2010}\u{2011}\u{2212}]/gu, "");

const isWordStart = (text: string, at: number) =>
  at === 0 ||
  /[\s\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]/u.test(text[at - 1]!);

/** Parts of 8 to 200 units that start between two words. */
export const passages = (
  pdf: CorpusPdf,
  { int }: Random,
  perPage: number,
): Sample[] =>
  present(
    pdf.bodies.flatMap(({ text }, pageIndex) =>
      text.trim().length < 8
        ? []
        : Array.from({ length: perPage }, () => {
            let start = int(0, text.length - 8);
            while (!isWordStart(text, start)) start--;
            let end = start + int(8, 200);
            while (end < text.length && !isWordStart(text, end)) end++;
            return cut(pdf, pageIndex, [start, end]);
          }),
    ),
  );

const FOUR_LETTERS =
  /(?=[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}ー\p{sc=Hangul}]{4})/gu;
export const fourLetters = (pdf: CorpusPdf, { pick }: Random): Sample[] =>
  present(
    pdf.bodies.flatMap(({ text }, pageIndex) => {
      const all = [...text.matchAll(FOUR_LETTERS)];
      return Array.from({ length: Math.min(4, all.length) }, () => {
        const { index } = pick(all);
        return cut(pdf, pageIndex, [index, index + 4, 4]);
      });
    }),
  );

const NUMBER = /(?:[<>≤≥=±]\s?)?[-\u{2212}]?\d+(?:[.,]\d+)?/gu;
/** A number with a sign, a comparison or a decimal mark. */
export const numbers = (pdf: CorpusPdf, { int, pick }: Random): Sample[] =>
  present(
    pdf.bodies.flatMap(({ text }, pageIndex) => {
      const signed = [...text.matchAll(NUMBER)].filter(([number]) =>
        /\D/u.test(number),
      );
      return Array.from({ length: Math.min(4, signed.length) }, () => {
        const { 0: number, index } = pick(signed);
        const end = index + number.length;
        return [
          cut(pdf, pageIndex, [index - int(0, 30), end + int(8, 30)]),
          cut(pdf, pageIndex, [index, end, 1]),
        ];
      }).flat();
    }),
  );

export const lineEndHyphens = (pdf: CorpusPdf, { int }: Random): Sample[] =>
  present(
    pdf.bodies.flatMap(({ page, bodyLines }, pageIndex) =>
      bodyLines.map(({ place, end }, at) => {
        const facts = page!.lines[place]!;
        const next = bodyLines[at + 1];
        return next !== undefined &&
          (facts.hyphenDropped || /[\u{2010}\u{2011}]$/u.test(facts.text))
          ? cut(pdf, pageIndex, [end - int(6, 60), next.start + int(6, 60)])
          : null;
      }),
    ),
  );

/** A line beside furniture, and a text that goes over furniture. */
export const besideFurniture = (pdf: CorpusPdf, { int }: Random): Sample[] =>
  present(
    pdf.bodies.flatMap(({ bodyLines, furniture }, pageIndex) =>
      bodyLines.flatMap(({ place, start, end }, at) => {
        const next = bodyLines[at + 1];
        return [
          furniture.some((line) => Math.abs(line - place) === 1)
            ? cut(pdf, pageIndex, [start, Math.max(end, start + 12)])
            : null,
          next !== undefined && next.place !== place + 1
            ? cut(pdf, pageIndex, [end - int(6, 60), next.start + int(6, 60)])
            : null,
        ];
      }),
    ),
  );

export const furnitureTexts = ({ bodies, live, md5 }: CorpusPdf): Sample[] =>
  bodies.flatMap(({ page, printed, furniture }, pageIndex) =>
    furniture.slice(0, 3).flatMap((place): Sample[] => {
      const { text: exact, offsets } = printed[place]!;
      if (exact.length < 8) return [];
      const first = offsets[0]!;
      return [
        {
          anchor: {
            exact,
            prefix: printed[place - 1]?.text.slice(-32) ?? "",
            suffix: printed[place + 1]?.text.slice(0, 32) ?? "",
            hint: {
              kind: "pdf",
              pageIndex,
              at: first / live[pageIndex]!.length,
              md5,
            },
          },
          truth: {
            first: { pageIndex, offset: first },
            last: { pageIndex, offset: offsets.at(-1)! },
            boxes: new Map([[pageIndex, [page!.lines[place]!.box]]]),
          },
        },
      ];
    }),
  );

export const pageEnds = (pdf: CorpusPdf, { int }: Random): Sample[] =>
  present(
    pdf.bodies.map((_, pageIndex) =>
      acrossPageEnd(pdf, pageIndex, { before: int(6, 80), after: int(6, 80) }),
    ),
  );

type Change = readonly [from: RegExp, to: (text: string) => string];

/** Each gives another number than the one in the file. */
export const NUMBER_CHANGES: readonly Change[] = [
  [/(?<=^|[\s(<>=~≈,;:])[-\u{2212}]\d+(?:\.\d+)?/gu, (n) => n.slice(1)],
  [/(?<=\p{L})\u{2212}\d+/gu, (n) => n.slice(1)],
  [/(?<=\d)\u{2212}\d+/gu, (n) => n.slice(1)],
  [/(?<=\s)\d+(?:\.\d+)?(?=\s)/gu, (n) => `\u{2212}${n}`],
  [/\d+\.\d+/gu, (n) => n.replace(".", "")],
  [/\d\.\d/gu, (n) => `${n[0]}${n[2]}.0`],
  [/<\s?\d+(?:\.\d+)?/gu, (n) => `>${n.slice(1)}`],
  [/>\s?\d+(?:\.\d+)?/gu, (n) => `<${n.slice(1)}`],
  [/(?<!\d)\d+[-\u{2010}\u{2011}]\d+/gu, (n) => n.replace(/\D/u, "")],
  [/(?<!\d)\d+ \d+/gu, (n) => n.replace(" ", "")],
  [/(?<![\d.,])\d{2,}(?:\.\d+)?/gu, (n) => n.slice(1)],
  [/\d{2,}(?![\d.,])/gu, (n) => n.slice(0, -1)],
  [/\d+/gu, (n) => `${n.slice(0, -1)}${(Number(n.at(-1)) + 3) % 10}`],
];

const VOICED = Array.from(
  "がぎぐげござじずぜぞだぢづでどばびぶべぼぱぴぷぺぽガギグゲゴザジズゼゾダヂヅデドバビブベボパピプペポヴ",
);
const unvoiced = (c: string): string => c.normalize("NFD")[0]!;
export const VOICING_CHANGES: readonly Change[] = VOICED.flatMap(
  (c): Change[] => [
    [regex(`${RegExp.escape(c)}`, "gu"), unvoiced],
    [regex(`${RegExp.escape(unvoiced(c))}`, "gu"), () => c],
  ],
);

/** Each wrong text is in its sentence, then alone with its context, then alone. The truth is the place of the right text. */
export function wrongTexts(
  pdf: CorpusPdf,
  { int, pick }: Random,
  { changes, perPage }: { changes: readonly Change[]; perPage: number },
): Sample[] {
  const samples: Sample[] = [];
  for (const [pageIndex, { text }] of pdf.bodies.entries())
    for (const [from, to] of changes) {
      const all = [...text.matchAll(from)];
      for (let n = 0; n < Math.min(perPage, all.length); n++) {
        const { 0: right, index } = pick(all);
        const end = index + right.length;
        const sample = cut(pdf, pageIndex, [index, end, 1]);
        if (sample === null) continue;
        const wrong = to(right);
        const start = Math.max(0, index - int(8, 30));
        const stop = end + int(8, 30);
        for (const [exact, prefix, suffix] of [
          [
            `${text.slice(start, index)}${wrong}${text.slice(end, stop)}`,
            text.slice(Math.max(0, start - 32), start),
            text.slice(stop, stop + 32),
          ],
          [
            wrong,
            text.slice(Math.max(0, index - 32), index),
            text.slice(end, end + 32),
          ],
          [wrong, "", ""],
        ] as const)
          samples.push({
            ...sample,
            anchor: { ...sample.anchor, exact, prefix, suffix },
          });
      }
    }
  return samples;
}

/** One letter that a new scan or a new character map reads as another, leaves out or adds. */
export function withOneChange(
  sample: Sample,
  { int, pick }: Random,
  letters: readonly string[],
): Sample | null {
  const { exact } = sample.anchor;
  const places = [...exact.matchAll(/\p{L}/gu)];
  if (places.length === 0) return null;
  const { 0: letter, index } = pick(places);
  const other = pick(letters);
  const baseOf = (c: string) => unvoiced(c.normalize("NFKC").toLowerCase());
  if (baseOf(other) === baseOf(letter)) return null;
  const changed = [other, "", `${letter}${other}`][int(0, 2)]!;
  return {
    ...sample,
    anchor: {
      ...sample.anchor,
      exact: `${exact.slice(0, index)}${changed}${exact.slice(index + letter.length)}`,
    },
  };
}

export const withHint = (
  { anchor, truth }: Sample,
  hint: Partial<PdfLocator>,
): Sample => ({
  truth,
  anchor: { ...anchor, hint: { ...anchor.hint, ...hint } },
});

export const withText = (
  { anchor, truth }: Sample,
  change: (text: string) => string,
): Sample => ({
  truth,
  anchor: {
    ...anchor,
    exact: change(anchor.exact),
    prefix: change(anchor.prefix),
    suffix: change(anchor.suffix),
  } satisfies DurableAnchor<PdfLocator>,
});

export const onLaterPage = (
  { first, last, boxes }: Truth,
  by: number,
): Truth => ({
  first: { ...first, pageIndex: first.pageIndex + by },
  last: { ...last, pageIndex: last.pageIndex + by },
  boxes: new Map(boxes.entries().map(([page, all]) => [page + by, all])),
});

/** Simplified to Traditional Chinese by the longest phrase, as OpenCC does. `foldVariants` does not read the phrases. */
export async function traditionalConverter(): Promise<
  (text: string) => string
> {
  const forms = new Map([
    ...(await dictionary("STCharacters")),
    ...(await dictionary("STPhrases")),
  ]);
  const longest = Math.max(...forms.keys().map(({ length }) => length));
  return (text) => {
    let converted = "";
    let at = 0;
    while (at < text.length) {
      let { length } = text.slice(at, at + longest);
      while (length > 1 && !forms.has(text.slice(at, at + length))) length--;
      const part = text.slice(at, at + length);
      converted += forms.get(part)?.[0] ?? part;
      at += length;
    }
    return converted;
  };
}
