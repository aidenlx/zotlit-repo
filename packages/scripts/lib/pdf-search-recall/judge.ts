import { searchFold } from "@zotlit/shared/search-fold";

import type { LabelledLine, LabelledPdf } from "./labels.ts";
import type { FoundPage } from "./sides.ts";

export const WRONG_KINDS = [
  "furniture",
  "references",
  "hidden",
  "other",
] as const;

export type WrongKind = (typeof WRONG_KINDS)[number];

const NOT_WORDS = /[^\p{L}\p{N}]+/gu;
const keyOf = (text: string) => searchFold(text).replaceAll(NOT_WORDS, "");
const keyOfLines = (lines: readonly LabelledLine[]) =>
  lines.map(({ facts }) => keyOf(facts.text)).join("");

const PHRASE_END_ON_NEXT_PAGE = 200;

type PageTexts = Readonly<
  Record<Exclude<WrongKind, "other"> | "content", string>
>;

function textsOfPage(
  lines: readonly LabelledLine[],
  next: readonly LabelledLine[] = [],
): PageTexts {
  const isBody = ({ role, hidden }: LabelledLine) =>
    !hidden && (role === "text" || role === "list item");
  const body = keyOfLines(lines.filter(isBody));
  const nextBody = keyOfLines(next.filter(isBody));
  const content = lines.filter(
    ({ role, hidden }) =>
      !hidden && role !== "furniture" && role !== "reference",
  );
  const only = (role: LabelledLine["role"]) =>
    keyOfLines(lines.filter((line) => !line.hidden && line.role === role));
  return {
    content: `${keyOfLines(content)}\n${body}${nextBody.slice(0, PHRASE_END_ON_NEXT_PAGE)}`,
    furniture: only("furniture"),
    references: only("reference"),
    hidden: keyOfLines(lines.filter(({ hidden }) => hidden)),
  };
}

export function resultJudge(pdfs: readonly LabelledPdf[]) {
  const texts = new Map(
    pdfs.map(({ code, pages }) => [
      code,
      pages.map((lines, at) => textsOfPage(lines, pages[at + 1])),
    ]),
  );
  return (
    { code, page }: FoundPage,
    typed: readonly string[],
  ): WrongKind | null => {
    const found = texts.get(code)![page]!;
    const missing = typed
      .map(keyOf)
      .filter((word) => !found.content.includes(word));
    if (missing.length === 0) return null;
    return (
      (["furniture", "references", "hidden"] as const).find((kind) =>
        missing.every((word) => found[kind].includes(word)),
      ) ?? "other"
    );
  };
}
