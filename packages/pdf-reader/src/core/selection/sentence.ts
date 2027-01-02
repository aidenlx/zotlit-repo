import type {
  PdfSpan,
  SentenceCandidate,
  StructuredChar,
} from "@zotlit/pdf-structure";
import {
  displayIssue,
  isLostText,
  isGarbled,
  sentenceAt,
  LONGEST_PASSAGE_CHARACTERS,
} from "@zotlit/pdf-structure";

import type { TextSpan } from "./span.ts";

type Glyph = Pick<
  StructuredChar,
  "c" | "fontName" | "renderingMode" | "spaceAfter" | "lineBreakAfter"
>;

const RUN_TOGETHER =
  /[\p{sc=Latin}\p{sc=Greek}\p{sc=Cyrillic}\p{sc=Arabic}]{24}/u;

const invisible = ({ renderingMode }: Glyph) =>
  renderingMode === 3 || renderingMode === 7;

export function sentenceIssue(chars: readonly Glyph[]) {
  if (chars.every(invisible)) return "scan";
  if (chars.length > LONGEST_PASSAGE_CHARACTERS) return "long";
  const text = chars
    .map(
      ({ c, spaceAfter, lineBreakAfter }) =>
        c + (lineBreakAfter ? "\n" : spaceAfter ? " " : ""),
    )
    .join("");
  const lines = text.split("\n");
  if (chars.some(isLostText) || isGarbled(lines)) return "unreadable";
  if (RUN_TOGETHER.test(text)) return "spacing";
  for (const line of lines) {
    const issue = displayIssue(line);
    if (issue) return issue;
  }
  return null;
}

export type SentenceIssue =
  | NonNullable<ReturnType<typeof sentenceIssue>>
  | "interrupted";

type Picked =
  | { readonly by: "none" }
  | {
      readonly by: "word";
      readonly reason: SentenceIssue;
      readonly doubt: number | null;
    }
  | {
      readonly by: "sentence";
      readonly span: TextSpan;
      readonly doubt: number;
    };

const WORD_AT = 3;
const WEIGHTS = {
  nonBody: 3,
  unfinished: 3,
  initial: 3,
  edge: 2,
  shortStop: 1,
  number: 1,
  face: 1,
} as const;

const INITIAL = /(?:^|[^\p{Lu}\p{Ll}\p{N}])\p{Lu}\.$/u;
const SHORT_STOP = /\b(?![A-Z]{2,}\.$)[A-Za-z]{1,3}\.$/u;

function sentenceDoubt({ parts, edge }: SentenceCandidate): number {
  if (parts[0]!.role === "heading") return 0;
  const stops = parts.flatMap(({ text, preceding }) => [preceding, text]);
  return (
    (parts.some((p) => p.role !== "body") ? WEIGHTS.nonBody : 0) +
    (parts.at(-1)!.closed ? 0 : WEIGHTS.unfinished) +
    (stops.some((text) => INITIAL.test(text)) ? WEIGHTS.initial : 0) +
    (edge ? WEIGHTS.edge : 0) +
    (stops.some((text) => SHORT_STOP.test(text)) ? WEIGHTS.shortStop : 0) +
    (parts.some((p) => /^\d|[%％]/u.test(p.text)) ? WEIGHTS.number : 0) +
    (parts.some((p) => p.mixedFace) ? WEIGHTS.face : 0)
  );
}

export function sentenceUnder(
  pageIndex: number,
  index: number,
  charsOf: (at: number) => readonly StructuredChar[] | null,
): Picked {
  const candidate = sentenceAt(pageIndex, index, charsOf);
  if (candidate === null) return { by: "none" };
  if (typeof candidate === "string")
    return {
      by: "word",
      reason: invisible(charsOf(pageIndex)![index]!) ? "scan" : candidate,
      doubt: null,
    };
  const { runs } = candidate;
  const doubt = sentenceDoubt(candidate);
  const reason = sentenceIssue(
    runs.flatMap(({ pageIndex, start, end }) =>
      charsOf(pageIndex)!.slice(start, end),
    ),
  );
  if (reason || doubt >= WORD_AT)
    return { by: "word", reason: reason ?? "interrupted", doubt };
  return { by: "sentence", span: spanOf(runs), doubt };
}

function spanOf(runs: PdfSpan): TextSpan {
  const first = runs[0];
  const last = runs.at(-1)!;
  return {
    anchor: { pageIndex: first.pageIndex, offset: first.start },
    head: { pageIndex: last.pageIndex, offset: last.end },
    runs,
  };
}
