import { pageFurniture } from "./furniture.ts";
import type { DocumentLayout, LayoutLine, OutlinePage } from "./layout.ts";
import { documentLayout, increment, plainI } from "./layout.ts";
import { DIGIT, NUMBERED, NUMBER_FAMILIES, SECTION_NAME } from "./patterns.ts";

/** The features of one line. */
export const COLUMNS = 124;

const LINES_PER_STEP = 128;
const LEADERS = /(?:\.\s?){4,}/u;
/** The columns of `lineColumns` that a line also has from the two lines before it and after it. */
const NEIGHBOR_COLUMNS = [0, 2, 3, 6, 8, 9, 11, 12, 16, 22, 24, 36];

interface LineNumber {
  readonly family: number;
  readonly value: string;
}

/** The lines of one font and size in the document. */
interface Style {
  readonly size: number;
  chars: number;
  count: number;
  readonly pages: Set<number>;
  numbered: number;
  capitals: number;
  sectionNames: number;
  short: number;
  /** The different numbers of each family. */
  readonly numbers: readonly Set<string>[];
  /** The characters of the document in a larger size. */
  larger: number;
}

interface StyledLine {
  readonly style: Style;
  readonly number: LineNumber | undefined;
  readonly isSectionName: boolean;
  readonly trimmed: string;
}

export interface FeatureSource {
  readonly document: DocumentLayout;
  readonly fontNames: readonly string[];
  readonly styled: readonly (readonly StyledLine[])[];
  readonly totalChars: number;
  readonly keyCounts: ReadonlyMap<string, number>;
}

function lineNumber(trimmed: string): LineNumber | undefined {
  for (const [family, pattern] of NUMBER_FAMILIES.entries()) {
    const match = pattern.exec(pattern.ignoreCase ? plainI(trimmed) : trimmed);
    if (match)
      return {
        family,
        value:
          match.length > 1
            ? match.slice(1).join(".")
            : Array.from(trimmed).slice(0, 6).join(""),
      };
  }
  return undefined;
}

const newStyle = (size: number): Style => ({
  size,
  chars: 0,
  count: 0,
  pages: new Set(),
  numbered: 0,
  capitals: 0,
  sectionNames: 0,
  short: 0,
  numbers: NUMBER_FAMILIES.map(() => new Set()),
  larger: 0,
});

/** One step reads one page. */
export function* featureSource(
  pages: readonly OutlinePage[],
  fonts: readonly { readonly name: string }[],
): Generator<void, FeatureSource> {
  const document = yield* documentLayout(pages);
  const styles = new Map<string, Style>();
  const keyCounts = new Map<string, number>();
  const styled: StyledLine[][] = [];
  let totalChars = 0;
  for (const [pageIndex, { lines }] of document.pages.entries()) {
    styled.push(
      lines.map((line) => {
        const id = `${line.font}/${line.roundedSize}`;
        const style = styles.get(id) ?? newStyle(line.roundedSize);
        styles.set(id, style);
        const text = line.text.normalize("NFC");
        const trimmed = text.trim();
        const number = lineNumber(trimmed);
        const isSectionName = SECTION_NAME.test(plainI(trimmed));
        if (number) style.numbers[number.family]!.add(number.value);
        style.chars += line.chars;
        style.count++;
        style.pages.add(pageIndex);
        style.numbered += Number(NUMBERED.test(text));
        style.capitals += Number(/^\p{Uppercase}/u.test(line.text));
        style.sectionNames += Number(isSectionName);
        style.short += Number(Array.from(trimmed).length <= 80);
        totalChars += line.chars;
        increment(keyCounts, line.key);
        return { style, number, isSectionName, trimmed };
      }),
    );
    yield;
  }
  for (const style of styles.values())
    for (const other of styles.values())
      if (other.size > style.size + 0.4) style.larger += other.chars;
  return {
    document,
    fontNames: fonts.map(({ name }) => name.toLowerCase()),
    styled,
    totalChars: Math.max(1, totalChars),
    keyCounts,
  };
}

const isBody = (
  { bodyFont, bodySize }: DocumentLayout,
  { font, fontSize }: LayoutLine,
): boolean => font === bodyFont && Math.abs(fontSize - bodySize) < 0.6;

const matches = (text: string, pattern: RegExp): number =>
  text.match(pattern)?.length ?? 0;

/** The features that a line has from its own text and place. The order is that of the training. */
function lineColumns(
  { document, fontNames }: FeatureSource,
  pageIndex: number,
): number[][] {
  const { pages, bodySize, bodyFont, numberShifts } = document;
  const { lines, view, rows } = pages[pageIndex]!;
  const width = Math.max(1, view[2] - view[0]);
  const height = Math.max(1, view[3] - view[1]);
  const furniture = pageFurniture(document, pageIndex);
  return lines.map((line, index) => {
    const { text, chars, box, fontSize, repeats } = line;
    const previous = lines[index - 1];
    const next = lines[index + 1];
    const font = fontNames[line.font]!;
    const around = Math.max(1, repeats.pages);
    return [
      ((box[1] + box[3]) / 2 - view[1]) / height,
      (box[0] - view[0]) / width,
      (box[2] - box[0]) / width,
      line.row,
      rows.length - 1 - line.row,
      line.rowSize,
      fontSize / bodySize,
      fontSize,
      line.font === bodyFont,
      /bold|\.b|black|heavy|semib|medi|cmbx/u.test(font),
      /ital|\.i|obli|cmti/u.test(font),
      chars,
      matches(text, DIGIT) / chars,
      matches(text, /\p{Uppercase}/gu) / chars,
      matches(text, /\p{L}/gu) / chars,
      /[.;:,。]$/u.test(text),
      line.isCaption,
      line.isLegal,
      NUMBERED.test(text),
      matches(text, /[=∑∫√≤≥±×∂∈∞→⟨⟩|^]/gu) / chars,
      /(?:19|20)\p{Nd}\p{Nd}/u.test(text),
      /^\s*(?:\[\p{Nd}+\]|\p{Nd}{1,3}[.)]?\s)/u.test(text),
      0,
      repeats.text / around,
      repeats.position / around,
      line.isPageNumber,
      line.edgeNumbers.some((number) => numberShifts.has(number - pageIndex)),
      pageIndex === 0,
      pageIndex / pages.length,
      line.rotation !== 0,
      line.endsParagraph,
      previous?.endsParagraph ?? true,
      previous ? (previous.box[1] - box[3]) / Math.max(4, fontSize) : 9,
      next ? (box[1] - next.box[3]) / Math.max(4, fontSize) : 9,
      99,
      99,
      0,
      pages.length,
      furniture.has(line),
      matches(text, /\S+/gu),
      line.startsHigh,
    ].map(Number);
  });
}

const middle = ({ box }: LayoutLine): number => (box[1] + box[3]) / 2;

function isBesideText(line: LayoutLine, lines: readonly LayoutLine[]): boolean {
  const { box } = line;
  return lines.some(
    (other) =>
      other !== line &&
      box[2] - 4 <= other.box[0] &&
      other.box[0] <= box[2] + 20 &&
      Math.min(box[3], other.box[3]) > Math.max(box[1], other.box[1]),
  );
}

/** `COLUMNS` values for each line of the page. One step reads `LINES_PER_STEP` lines. */
export function* pageFeatures(
  source: FeatureSource,
  pageIndex: number,
): Generator<void, Float32Array<ArrayBuffer>> {
  const { document, styled, totalChars, keyCounts } = source;
  const { bodySize, repeatedEdges } = document;
  const { lines } = document.pages[pageIndex]!;
  const styles = styled[pageIndex]!;
  const columns = lineColumns(source, pageIndex);
  const share = (accepts: (line: LayoutLine) => boolean): number =>
    lines.filter(accepts).length / lines.length;
  const ofContents = share(
    ({ text }) => LEADERS.test(text) || /\s\p{Nd}{1,4}$/u.test(text),
  );
  const ofShort = share(({ chars }) => chars < 25);
  const lefts = lines
    .filter((line) => isBody(document, line))
    .map(({ box }) => box[0])
    .toSorted((a, b) => a - b);
  const bodyLeft = lefts[lefts.length >> 1] ?? 0;
  const features = new Float32Array(lines.length * COLUMNS);
  for (const [index, line] of lines.entries()) {
    const { fontSize, box, key } = line;
    const { style, number, isSectionName, trimmed } = styles[index]!;
    const previous = lines[index - 1];
    const next = lines[index + 1];
    const continues = (gap: number): boolean =>
      -0.6 * fontSize < gap && gap < 1.3 * fontSize;
    const keyCount = keyCounts.get(key) ?? 0;
    const nextHasStyle = styles[index + 1]?.style === style;
    const beside = lines.filter(
      (other) =>
        other !== line &&
        Math.abs(middle(other) - middle(line)) < 0.4 * fontSize,
    );
    const words = trimmed.match(/[A-Za-z]+/gu) ?? [];
    features.set(
      [
        ...columns[index]!,
        ...[-2, -1, 1, 2].flatMap((delta) =>
          NEIGHBOR_COLUMNS.map(
            (column) => columns[index + delta]?.[column] ?? -1,
          ),
        ),
        style.chars / totalChars,
        Math.log1p(style.count),
        style.chars / style.count,
        style.pages.size / document.pages.length,
        style.numbered / style.count,
        style.capitals / style.count,
        style.larger / totalChars,
        keyCount,
        Math.log1p(keyCount),
        ofContents,
        ofShort,
        next !== undefined && isBody(document, next),
        nextHasStyle,
        box[0] - bodyLeft,
        beside.length,
        beside.length > 0
          ? Math.min(...beside.map((other) => Math.abs(other.box[0] - box[2])))
          : 999,
        (box[2] - box[0]) / Math.max(1, line.chars) / Math.max(1, fontSize),
        LEADERS.test(line.text),
        isSectionName,
        Math.log1p(style.sectionNames),
        style.sectionNames / style.count,
        styles[index - 1]?.isSectionName ?? false,
        number !== undefined,
        Math.log1p(number ? style.numbers[number.family]!.size : 0),
        Math.log1p(Math.max(...style.numbers.map(({ size }) => size))),
        styles[index - 1]?.number !== undefined,
        previous !== undefined &&
          styles[index - 1]?.style === style &&
          continues(previous.box[1] - box[3]),
        next !== undefined && nextHasStyle && continues(box[1] - next.box[3]),
        style.short / style.count,
        line.keyLength >= 5 &&
          line.sides === 0 &&
          repeatedEdges.some(
            (edge) => key.includes(edge) || edge.includes(key),
          ),
        /^[A-Z]$/u.test(trimmed) &&
          fontSize > 1.8 * bodySize &&
          isBesideText(line, lines),
        words.filter((word) => /^[A-Z]/.test(word)).length /
          Math.max(1, words.length),
        /[?？]$/u.test(trimmed),
        /[:：]$/u.test(trimmed),
        /@|https?:\/\/|www\.|doi\.org/iu.test(plainI(trimmed)),
      ].map(Number),
      index * COLUMNS,
    );
    if ((index + 1) % LINES_PER_STEP === 0) yield;
  }
  return features;
}
