import type { PdfSpan, StructuredChar } from "@zotlit/pdf-structure";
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
  | { readonly by: "word"; readonly reason: SentenceIssue }
  | { readonly by: "sentence"; readonly span: TextSpan };

export function sentenceUnder(
  pageIndex: number,
  index: number,
  charsOf: (at: number) => readonly StructuredChar[] | null,
): Picked {
  const runs = sentenceAt(pageIndex, index, charsOf);
  if (runs === null) return { by: "none" };
  if (typeof runs === "string")
    return {
      by: "word",
      reason: invisible(charsOf(pageIndex)![index]!) ? "scan" : runs,
    };
  const reason = sentenceIssue(
    runs.flatMap(({ pageIndex, start, end }) =>
      charsOf(pageIndex)!.slice(start, end),
    ),
  );
  return reason
    ? { by: "word", reason }
    : { by: "sentence", span: spanOf(runs) };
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
