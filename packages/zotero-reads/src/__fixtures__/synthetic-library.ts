import { FakeZoteroApi } from "@zotlit/web-library/fake-zotero-api";
import {
  newApiKey,
  READ_ALL_ACCESS,
} from "@zotlit/web-library/fake-zotero-api/scenario";

import type { MatchRulePaper } from "./match-rules.ts";
import type { SeededApi } from "./web-api.ts";
import { FAKE_API_URL, fakeApiFetch } from "./web-api.ts";

const KEY_ALPHABET = "23456789ABCDEFGHIJKLMNPQRSTUVWXYZ";
const SYLLABLES =
  "ka ri mon tel sa vo lin dra pe qui nor ast ul be fen gro his im jo lum mer nat ox pra ros sti tur ver wal yen zor ech ian ol ber cas dun".split(
    " ",
  );
const KANA_START = 0x3041;
const HAN_START = 0x4e00;
const EPOCH_2005 = 1_104_537_600_000;
const CJK_SHARE = 0.065;
const VENUE_SHARE = 0.92;
const WORDS_PER_ITEM = 6;

const CREATOR_COUNTS = [
  [0, 0.068],
  [1, 0.433],
  [2, 0.156],
  [3, 0.107],
  [4, 0.073],
  [5, 0.05],
  [6, 0.036],
  [7, 0.022],
  [8, 0.015],
  [9, 0.011],
  [10, 0.008],
  [11, 0.005],
  [16, 0.016],
] as const;

function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface SyntheticPaper extends MatchRulePaper {
  readonly modified: string;
}

const syntheticKey = (index: number): string =>
  Array.from(
    { length: 8 },
    (_, place) =>
      KEY_ALPHABET[
        Math.floor(index / KEY_ALPHABET.length ** (7 - place)) %
          KEY_ALPHABET.length
      ]!,
  ).join("");

const spelled = (rank: number): string => {
  let rest = rank + SYLLABLES.length;
  let word = "";
  while (rest > 0) {
    word += SYLLABLES[rest % SYLLABLES.length];
    rest = Math.floor(rest / SYLLABLES.length);
  }
  return word;
};

const capitalized = (word: string) => word[0]!.toUpperCase() + word.slice(1);

export function syntheticLibrary(count: number): SyntheticPaper[] {
  const next = random(413);
  const zipf = (size: number) =>
    Math.min(size - 1, Math.floor(Math.exp(next() * Math.log(size + 1))) - 1);
  const vocabulary = Math.max(1000, Math.round(count * WORDS_PER_ITEM));
  const surnames = Math.max(500, count);
  const between = (low: number, high: number) =>
    low + Math.floor(next() * (high - low + 1));
  const creatorCount = () => {
    let left = next();
    for (const [creators, share] of CREATOR_COUNTS) {
      left -= share;
      if (left < 0) return creators;
    }
    return 1;
  };
  const cjkTitle = (kana: boolean) =>
    Array.from({ length: between(12, 32) }, () =>
      String.fromCodePoint(
        kana && next() < 0.4 ? KANA_START + zipf(86) : HAN_START + zipf(4000),
      ),
    ).join("");
  const keys = new Set<string>();
  const randomKey = () => {
    for (;;) {
      const key = syntheticKey(Math.floor(next() * KEY_ALPHABET.length ** 8));
      if (!keys.has(key)) {
        keys.add(key);
        return key;
      }
    }
  };
  return Array.from({ length: count }, (_, index): SyntheticPaper => {
    const cjk = next() < CJK_SHARE;
    const kana = cjk && next() < 0.5;
    const words = Array.from({ length: between(5, 16) }, () =>
      spelled(zipf(vocabulary)),
    );
    const creators = Array.from(
      { length: creatorCount() },
      () =>
        [
          capitalized(spelled(zipf(3000))),
          capitalized(spelled(zipf(surnames))),
        ] as const,
    );
    const year = String(between(1950, 2025));
    return {
      key: randomKey(),
      modified: Temporal.Instant.fromEpochMilliseconds(
        EPOCH_2005 + Math.floor(next() * 20 * 365 * 86_400) * 1000,
      ).toString(),
      itemType: "journalArticle",
      title: cjk ? cjkTitle(kana) : capitalized(words.join(" ")),
      creators,
      year,
      venue:
        next() < VENUE_SHARE
          ? Array.from({ length: between(1, 4) }, () =>
              capitalized(spelled(zipf(Math.max(200, count / 10)))),
            ).join(" ")
          : null,
      court: null,
      citationKey: `${(creators[0]?.[1] ?? "anon").toLowerCase()}${year}${words[0]}${index}`,
      language: cjk ? (kana ? "ja" : "zh") : "en",
    };
  });
}

const ANNOTATIONS_PER_PAPER = 5;

const PAPERS_PER_NOTE = 2;

// The share of all words in the abstracts, notes and annotations of 100,000 real
// papers. The memory of a search grows with the matches of its words.
const FREQUENT_WORDS = [
  ["the", 0.0413],
  ["of", 0.0283],
  ["and", 0.0232],
  ["in", 0.0154],
  ["to", 0.0126],
  ["a", 0.0125],
  ["for", 0.0059],
  ["with", 0.007],
] as const;
/** Word start, share, and the count of different words with that start. */
const FREQUENT_STARTS = [
  ["comp", 0.004, 1393],
  ["cont", 0.0031, 1208],
  ["inte", 0.0034, 2720],
  ["pres", 0.0019, 721],
  ["tran", 0.0016, 1434],
  ["stud", 0.0033, 267],
  ["diff", 0.0018, 309],
  ["anal", 0.0024, 434],
] as const;

const NOTE_WORDS = { least: 50, most: 500 } as const;

function annotatedItems(papers: readonly SyntheticPaper[]) {
  const next = random(907);
  const nextFrequent = random(1709);
  const textWord = (rank: number) => {
    let left = nextFrequent();
    for (const [word, share] of FREQUENT_WORDS) {
      left -= share;
      if (left < 0) return word;
    }
    for (const [start, share, count] of FREQUENT_STARTS) {
      left -= share;
      if (left < 0)
        return start + spelled(Math.floor(count ** nextFrequent()) - 1);
    }
    return spelled(rank);
  };
  const words = (low: number, high: number) =>
    Array.from({ length: low + Math.floor(next() * (high - low + 1)) }, () =>
      textWord(Math.floor(next() * next() * 20_000)),
    ).join(" ");
  const nextOfNote = random(1201);
  const noteWords = (count: number) =>
    Array.from({ length: count }, () =>
      textWord(Math.floor(nextOfNote() * nextOfNote() * 20_000)),
    ).join(" ");
  const noteHtml = () => {
    const paragraphs: string[] = [];
    for (
      let left = Math.round(
        NOTE_WORDS.least *
          (NOTE_WORDS.most / NOTE_WORDS.least) ** nextOfNote(),
      );
      left > 0;
    ) {
      const length = Math.min(left, 20 + Math.floor(nextOfNote() * 60));
      paragraphs.push(
        `<p>${noteWords(length - 2)} <strong>${noteWords(1)}</strong> <a href="https://example.org/${noteWords(1)}">${noteWords(1)}</a></p>`,
      );
      left -= length;
    }
    return `<div data-schema-version="9"><h1>${capitalized(noteWords(4))}</h1>${paragraphs.join("")}</div>`;
  };
  const taken = new Set(papers.map((paper) => paper.key));
  let serial = 0;
  const freeKey = () => {
    for (;;) {
      const key = syntheticKey(serial++);
      if (!taken.has(key)) return key;
    }
  };
  return papers.map((paper, index) => {
    const dates = { dateAdded: paper.modified, dateModified: paper.modified };
    const attachment = freeKey();
    return {
      abstractNote: capitalized(words(80, 250)),
      children: [
        {
          key: attachment,
          itemType: "attachment",
          parentItem: paper.key,
          linkMode: "imported_file",
          contentType: "application/pdf",
          filename: `${attachment}.pdf`,
          ...dates,
        },
        ...Array.from({ length: ANNOTATIONS_PER_PAPER }, (_, page) => ({
          key: freeKey(),
          itemType: "annotation",
          parentItem: attachment,
          annotationType: "highlight",
          annotationText: words(8, 40),
          annotationComment: page % 2 === 0 ? words(3, 20) : "",
          annotationColor: "#ffd400",
          annotationPageLabel: String(page + 1),
          annotationSortIndex: `${String(page).padStart(5, "0")}|000000|00000`,
          annotationPosition: JSON.stringify({
            pageIndex: page,
            rects: [[72, 600, 520, 640]],
          }),
          ...dates,
        })),
        ...(index % PAPERS_PER_NOTE === 0
          ? [
              {
                key: freeKey(),
                itemType: "note",
                parentItem: paper.key,
                note: noteHtml(),
                ...dates,
              },
            ]
          : []),
      ],
    };
  });
}

export function syntheticApi(
  papers: readonly SyntheticPaper[],
  account: { readonly userID: number; readonly username: string },
  { annotated = false }: { readonly annotated?: boolean } = {},
): SeededApi {
  const api = new FakeZoteroApi({ ...account, baseUrl: FAKE_API_URL });
  const extras = annotated ? annotatedItems(papers) : [];
  for (const [index, paper] of papers.entries()) {
    const extra = extras[index];
    api.user.putItem({
      key: paper.key,
      itemType: paper.itemType,
      dateAdded: paper.modified,
      dateModified: paper.modified,
      title: paper.title,
      date: paper.year,
      publicationTitle: paper.venue ?? "",
      language: paper.language,
      citationKey: paper.citationKey,
      creators: paper.creators.map(([firstName, lastName]) => ({
        creatorType: "author",
        firstName,
        lastName,
      })),
      ...(extra && { abstractNote: extra.abstractNote }),
    });
    for (const child of extra?.children ?? []) api.user.putItem(child);
  }
  const key = newApiKey();
  api.addKey(key, READ_ALL_ACCESS);
  return { api, key, fetch: fakeApiFetch(api) };
}
