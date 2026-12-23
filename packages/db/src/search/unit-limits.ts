export const UNIT_TERMS = 16;
export const UNIT_PHRASE_TOKENS = 12;
export const UNIT_PREFIX_LENGTHS: readonly number[] = [5];
export const UNIT_PREFIX_OR_TERMS = 12;
export const UNIT_WINDOW = 2000;

/** The fewest characters of a word that also matches as the start of a longer word: the last word of the search, and each word before it. */
export interface WordStarts {
  readonly last: number;
  readonly earlier: number;
}

export const PAPER_STARTS: WordStarts = { last: 1, earlier: 1 };

/** A short start has the matches of thousands of words to read, and a pasted title has many short words. */
export const UNIT_STARTS: WordStarts = { last: 1, earlier: 3 };
export const PAGE_STARTS: WordStarts = { last: 3, earlier: 3 };
