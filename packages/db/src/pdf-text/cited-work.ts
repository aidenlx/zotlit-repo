import type { CitableItem } from "#queries/citable-items.ts";

import { regex } from "@zotlit/config/regex";

const MARKUP = /<\/?(?:i|b|sub|sup|sc|span)[^>]*>/gu;
const NOT_LETTER = /[^\p{L}\p{N}_]/gu;

/** A PDF keeps the letters of a title, but not its spaces, hyphens and quotes. */
export const lettersOf = (text: string): string =>
  text
    .normalize("NFKD")
    .toLowerCase()
    .replaceAll(MARKUP, "")
    .replaceAll(NOT_LETTER, "");

/** Without marks and capitals. */
export const plain = (text: string): string =>
  text.normalize("NFKD").replaceAll(/\p{M}/gu, "").toLowerCase();

export const CJK =
  /[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]/u;

const DOI_IN_EXTRA = regex("^DOI:\\s*(?<doi>10\\.\\S+)", "imu");
const DOI_PREFIX = /^(?:https?:\/\/)?(?:dx\.)?(?:doi\.org\/|doi:\s*)/u;

export const doiOf = ({ fields }: CitableItem): string =>
  (fields.DOI ?? DOI_IN_EXTRA.exec(fields.extra ?? "")?.groups.doi ?? "")
    .trim()
    .toLowerCase()
    .replace(DOI_PREFIX, "")
    .replace(/[.,;)]+$/u, "");

const ARXIV_NUMBER = regex.as<string, { names: { number: string } }>(
  "(?:arxiv\\.org/(?:abs|pdf)/|arxiv[.:]\\s?)(?<number>\\d{4}\\.\\d{4,5})",
  "iu",
);

export const arxivOf = ({ fields }: CitableItem): string =>
  ARXIV_NUMBER.exec(
    [
      fields.DOI,
      fields.url,
      fields.extra,
      fields.archiveID,
      fields.publicationTitle,
    ].join(" "),
  )?.groups.number ?? "";

/** 0: the item has no year. */
export const yearOf = ({ fields }: CitableItem): number =>
  Number(/(?:1[5-9]|20)\d\d/u.exec(fields.date ?? "")?.[0] ?? 0);

/** The DOI of a journal of the APS holds the volume and the article number, and the DOI of Quantum holds the article number. */
const DOI_OF_APS = regex(
  "^10\\.1103/[a-z]+\\.(?<volume>\\d+)\\.(?<page>\\w+)$",
  "u",
);
const DOI_OF_QUANTUM = regex(
  "^10\\.22331/q-\\d{4}-\\d\\d-\\d\\d-(?<page>\\d+)$",
  "u",
);

/** Each is empty when the item does not say it. */
export function placeInJournal(item: CitableItem): {
  readonly volume: string;
  readonly page: string;
} {
  const { volume, pages } = item.fields;
  const doi = doiOf(item);
  const aps = DOI_OF_APS.exec(doi)?.groups;
  const quantum = DOI_OF_QUANTUM.exec(doi)?.groups;
  return {
    volume: (volume ?? aps?.volume ?? "").trim().toLowerCase(),
    page: (
      /^\s*[a-z]?\d+/iu.exec(pages ?? "")?.[0].trim() ??
      aps?.page ??
      quantum?.page ??
      ""
    ).toLowerCase(),
  };
}

export const addTo = <Value>(
  groups: Map<string, Value[]>,
  key: string,
  value: Value,
): void => {
  const group = groups.get(key);
  if (group) group.push(value);
  else groups.set(key, [value]);
};

/** One place in the text that cites a work, as offsets in the whole text. */
export interface Hit {
  readonly itemID: number;
  readonly start: number;
  readonly end: number;
}

const STEP_CHARACTERS = 20_000;

/** Calls `use` for each match, and gives the turn back after each stretch of text. */
export function* eachMatch(
  text: string,
  pattern: RegExp,
  use: (start: number, match: string) => void,
): Generator<void, void> {
  let pause = STEP_CHARACTERS;
  for (const { 0: match, index } of text.matchAll(pattern)) {
    if (index >= pause) {
      yield;
      pause = index + STEP_CHARACTERS;
    }
    use(index, match);
  }
}
